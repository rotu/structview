# V8 optimization pitfalls found while tuning structview

Measured on Node 22 (V8 12.4), 24 (V8 13.6) and 26 (V8 14). "Turbofan" is V8's top optimizing tier. Most of the wins below depend on it inlining small functions into the caller's loop and then removing short-lived objects ("escape analysis").

## Tools for detecting them

| What you want to know | How |
| --- | --- |
| Where the time goes | `node --prof script.js`, then `node --prof-process isolate*.log`. `KeyedLoadIC_Megamorphic`, `StoreIC_Megamorphic` and friends in the list mean generic, uncached lookups |
| Whether objects are allocated | `node --trace-gc script.js \| grep -c Scavenge`. Compare with a version known to allocate nothing; a few dozen is the baseline |
| What was inlined, and how much budget was used | `--trace-turbo-inlining`: look for `Inlining X into Y` and `Budget used: N/920` |
| How big a function's bytecode is | `--print-bytecode --print-bytecode-filter=name` (`Bytecode length: N`); name anonymous functions so they can be found |
| Whether the inlining budget is the limit | Rerun with `--max-inlined-bytecode-size-cumulative=4000`. If it gets much faster, it is |
| Why optimized code was thrown away | `--trace-deopt` |
| An object's shape and field types | `--allow-natives-syntax` with `%DebugPrint(o)`, `%HasFastProperties(o)` |
| Behaviour below the top tier | `--max-opt=2` (Maglev), `1` (Sparkplug), `0` (interpreter) |

## Pitfalls

### 1. Closures from one factory share what V8 learns

V8 keeps type feedback per function _literal_, not per closure or per class. Getters made by one factory (every `f32(...)`), methods of classes made by one factory, `bind` results, class expressions and even `new Function`/`eval` with identical source all share it. Once a property access in that shared code has seen more than four object shapes, it is "megamorphic": a generic lookup.

- **Detect:** `*IC_Megamorphic` in the profile; a benchmark that gets slower after other struct types have run through the same code.
- **Avoid:** make the keys V8 can see as constants (next item), keep per-class values in closure constants rather than on objects, and give distinct cases distinct function literals (e.g. a fixed-length and a computed-length getter). Benchmark _after_ using several other types.

### 2. Module bindings are not constants

`this[KEY]` where `KEY` is an imported or exported binding is a generic keyed access in shared code. A module-level `var` is treated as mutable too.

- **Detect:** `KeyedStoreIC_Megamorphic`/`KeyedLoadIC_Megamorphic` in a function using a symbol key.
- **Avoid:** use a module-local `const` copy, or better, pass the key in as a parameter of the function that makes the closure.

### 3. `new` of a derived class always allocates

V8 never removes the allocation for `new` of a class that `extends` another, however short-lived.

- **Detect:** GC counts stay high although the object never leaves the loop.
- **Avoid:** create instances with a plain function whose `prototype` is set once (`Maker`), or a base class. Never `extends` for objects you want optimized away.

### 4. Most ways of choosing a prototype are slow

`Object.create(P)` is fast only where `P` is always the same; `Object.setPrototypeOf`, `{ __proto__: P }`, `Object.create(P, descriptors)`, `Reflect.construct`, object spread, `Object.assign`, `Object.defineProperty`, a `Proxy`, and reassigning `F.prototype` before `new` are 10–300x slower and never removed.

- **Avoid:** `new F()` where `F.prototype` was set once; make `F` once per class and cache it.

### 5. A value that is "one of two things" defeats escape analysis

If inlined code produces one of two different objects (two `return { … }` statements), V8 must allocate them. If a value is sometimes `undefined` and sometimes a number, every number is boxed.

- **Detect:** GC counts; in a minimal loop, check whether removing the condition that picks between the two makes the allocations disappear.
- **Avoid:** one `return` of one object literal; keep every field the same kind of value (e.g. an iterator's `value` is a struct, or a zero, even when `done`).

### 6. Objects carried around a loop lose their known shape

V8 knows an object's shape where it was created, but not inside a loop that keeps reading the same object (an iterator's `index`, `end` …). If those objects have many shapes, the reads are generic.

- **Avoid:** give all such objects one shape (one shared iterator class) and pass per-class behaviour in as a function V8 can see (a `next` stored on the instance, read once by `for..of`).

### 7. Things V8 does not inline or optimize away

Generators (each step resumes separately), library `forEach` taking callbacks, closures that capture a `for (let …)` loop variable, `fn.call`/`bind`-ed built-ins (7x slower than a direct method call), wasm function bodies called from JS, `new DataView` (a C++ built-in: 80–110 ns and always allocated), and any `Proxy` access (~200 ns).

- **Avoid:** plain loops and iterator objects; call DataView methods directly on the DataView.

### 8. The inlining budget

Turbofan inlines at most about 920 bytes of bytecode into one optimized function (`--max-inlined-bytecode-size-cumulative`). Functions at or under a "small" size (27 bytes in Node 22/24, 30 in Node 26) seem not to count. Past the budget, calls stay calls and objects are allocated: one loop went from 16 to 250 ns per item.

- **Detect:** `Budget used: …/920` in `--trace-turbo-inlining`; a big speedup with a larger budget.
- **Avoid:** keep hot functions small. Move `throw` and message building into a separate function. Split functions by case instead of branching on a closure constant. Check sizes with `--print-bytecode`.

### 9. Initialization checks on `const` and `let`

Each read of a `const`/`let` from an enclosing function or the module carries a `ThrowReferenceErrorIfHole` check (2+ bytes), which counts against the inlining budget.

- **Detect:** `ThrowReferenceErrorIfHole` in `--print-bytecode` output.
- **Avoid:** pass such values in as parameters of the function that creates the closure. Parameters that are never reassigned have no check and are still constants. Not `var` (see item 2).

### 10. Dictionary-mode objects

Object literals with `get`/`set`, anything from `Object.create(null)`, and objects with accessors whose prototype was set to `null` are hash-table ("dictionary") objects: their property reads are never inlined. Accessors defined per object are also ~1 µs to create.

- **Detect:** `%HasFastProperties(o)` returns `false`.
- **Avoid:** put accessors on a prototype, defined once; if an object must have its own accessors, add them to a `{}` with `Object.defineProperty`, sharing the getter functions.

### 11. Node 22 specifically

V8 12.4 does every symbol-keyed (and private-field) access in shared code the slow way once it has seen several shapes, whatever the key; string-named properties stay fast. Accepted until Node 22's end of life; only string keys or per-class code would fix it.

### 12. Benchmarking pitfalls

- **Shared read sites:** one function reading many classes makes its own read sites megamorphic, which real code rarely does. Give the measured loop its own code.
- **Variants in one process:** they pollute each other's feedback. Run one variant per process.
- **Instrumentation:** a mode switch inside a hot function makes it bigger, which can change inlining and the result.
- **Noise:** single runs vary by 2x. Interleave runs, take medians, and repeat.
- **Tiers:** microbenchmarks measure Turbofan's best case; check `--max-opt=2` and the first iterations too.
- **Module runners:** Vite's module runner turns imported bindings into getters, adding cost.
- **Engines:** all of this is V8. JavaScriptCore and SpiderMonkey are untested.
