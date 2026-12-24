/** @file Strongly typed classes for accessing binary data in a structured way */

import { f16be, f32be, f64be, i16be, i32be, i64be, u16be, u32be, u64be } from "./fields.ts"

export * from "./types.ts"
export * from "./core.ts"
export * from "./define-struct.ts"
export {
  array,
  defineArray,
  type ArrayClass,
  type ArrayFieldLength,
  type ArrayFieldOptions,
  type ArrayItemType,
  type ArrayOf,
  type DefineArrayOptions,
  type ScalarArray,
  type StructArray,
  type StructClass,
} from "./arrays.ts"
export * from "./fields.ts"
export { decode, encode, type Encodable, type Plain } from "./copy.ts"
export { binary, type Binary, type BinaryFactory, type BinaryOptions } from "./binary.ts"
export { alloc, check, layoutOf, measure, update, view, viewPrefix } from "./struct.ts"
export {
  layout,
  type AccessOf,
  type AnyMember,
  type AllocParams,
  type AnyStruct,
  type ArrayInfo,
  type ArrayItem,
  type ArrayLayout,
  type ArrayMember,
  type ArrayOfItem,
  type ArrayOptions,
  type BindParams,
  type BoundStruct,
  type BytesInfo,
  type BytesMember,
  type Calc,
  type CalcInfo,
  type CalcInput,
  type CheckResult,
  type Codec,
  type CodecInfo,
  type DefinedStructClass,
  type Endian,
  type FenceInfo,
  type FixedField,
  type Input,
  type InputValues,
  type LayoutReadable,
  type Member,
  type MemberInfo,
  type MemberParams,
  type MemberRole,
  type MemberTypes,
  type Members,
  type NoParams,
  type ObjDefinition,
  type ObjOf,
  type OptionalInfo,
  type Param,
  type ParamArguments,
  type ParamInfo,
  type ParamsOf,
  type PositionInfo,
  type SpaceInfo,
  type RoleOf,
  type Scalar,
  type ScalarArg,
  type ScalarInfo,
  type ScalarMaker,
  type Scope,
  type ScopeObj,
  type ScopeObjDefinition,
  type ScopeStruct,
  type SizeInfo,
  type Space,
  type Span,
  type StaticField,
  type StructFields,
  type StructInfo,
  type StructInstance,
  type StructOf,
  type StructLayout,
  type StructSource,
  type TypeInfo,
  type TypeInfoBase,
  type Value,
  type ValueOf,
  type View,
  type ViewParams,
  type WritableField,
} from "./layout.ts"

type BigendianNamespace = Readonly<{
  f16be: typeof f16be
  f32be: typeof f32be
  f64be: typeof f64be
  i16be: typeof i16be
  i32be: typeof i32be
  i64be: typeof i64be
  u16be: typeof u16be
  u32be: typeof u32be
  u64be: typeof u64be
  [Symbol.toStringTag]: "Module"
}>

/**
 * The big-endian fields, together in one object.
 *
 * @deprecated Import `u16be`, `f32be`, and the other big-endian fields directly instead
 */
export const bigendian = Object.preventExtensions(
  Object.create(null, {
    f16be: { enumerable: true, value: f16be },
    f32be: { enumerable: true, value: f32be },
    f64be: { enumerable: true, value: f64be },
    i16be: { enumerable: true, value: i16be },
    i32be: { enumerable: true, value: i32be },
    i64be: { enumerable: true, value: i64be },
    u16be: { enumerable: true, value: u16be },
    u32be: { enumerable: true, value: u32be },
    u64be: { enumerable: true, value: u64be },
    [Symbol.toStringTag]: { value: "Module" },
  }),
) as BigendianNamespace
