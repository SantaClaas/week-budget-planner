import { defineRule } from "@oxlint/plugins";

/**
 * A property read from a variable of the same name is reported, as in `stream.stream`: the code
 * says one name twice, whatever the type is called. Usually the variable wants the better name,
 * for what it holds, such as `handle.stream`, or `member.parent` for a node's parent.
 *
 * Only the exact name: the platform's own names often start with what they belong to
 * (`document.documentElement`, `Array.isArray`), and those aren't ours to change. It goes by shape,
 * so a property read through another variable passes. A name at an edge that someone else chose
 * disables the rule on its line and says why.
 */

type Named = {
  type: string;
  range: [number, number];
  name?: unknown;
} & Record<string, unknown>;

const isNode = (value: unknown): value is Named =>
  typeof value === "object" && value !== null && "type" in value && "range" in value;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Asks for a property name that doesn't repeat its variable's." },
  },
  create(context) {
    return {
      MemberExpression(raw) {
        const node: unknown = raw;
        if (!isNode(node) || node["computed"] === true) return;

        const object = node["object"];
        const property = node["property"];
        if (!isNode(object) || object.type !== "Identifier" || !isNode(property)) return;

        const owner = object.name;
        const name = property.name;
        if (typeof owner !== "string" || name !== owner) return;

        context.report({
          node: property,
          message: `"${owner}.${name}" says ${owner} twice: name the property for what it is within ${owner}, or the variable for what it holds.`,
        });
      },
    };
  },
});
