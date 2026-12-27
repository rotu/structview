/** @file Lint rules of this project's own, which .oxlintrc.json loads */

interface Node {
  readonly type: string
  readonly name?: string
  readonly parent?: Node
  readonly kind?: string
  readonly generator?: boolean
}
interface Context {
  report(problem: { readonly node: Node; readonly message: string }): void
}

/** A function in an object is an arrow function, unless it cannot be one */
const arrowMembers = {
  create: (context: Context): Record<string, (node: Node) => void> => {
    /** For each function around the code, but arrows: whether it uses what an arrow has not */
    const stack: boolean[] = []
    const enter = () => void stack.push(false)
    const leave = () => void stack.pop()
    const use = () => void (stack[stack.length - 1] = true)
    return {
      FunctionDeclaration: enter,
      "FunctionDeclaration:exit": leave,
      FunctionExpression: enter,
      "FunctionExpression:exit": (node) => {
        const needsOwn = stack.pop()
        const { parent } = node
        if (needsOwn || node.generator || parent?.type !== "Property" || parent.kind !== "init") {
          return
        }
        context.report({ node: parent, message: "Write this as an arrow function: `key: () => …`" })
      },
      // What initializes a field of a class, or its static blocks, has a `this` of its own
      PropertyDefinition: enter,
      "PropertyDefinition:exit": leave,
      StaticBlock: enter,
      "StaticBlock:exit": leave,
      ThisExpression: use,
      Super: use,
      Identifier: ({ name }) => {
        if (name === "arguments") use()
      },
    }
  },
}

export default { meta: { name: "structview" }, rules: { "arrow-members": arrowMembers } }
