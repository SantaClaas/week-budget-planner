import { defineRule } from "@oxlint/plugins";

/**
 * A name said twice is reported, from both sides of a property:
 *
 * - **Where it's declared:** a property whose name repeats its type's name, as Clippy's
 *   `struct_field_names` reports a Rust field that does: `minutes` in a `Budget`, not
 *   `budgetMinutes`, since the type already says whose minutes they are. A name repeats the type's
 *   when it starts with it as a whole camelCase word (`budget`, `budgetMinutes`, not `budgeted`) or
 *   ends with it (`weeklyBudget`). It checks a type alias of an object type, or of an intersection
 *   or union of them, an interface, and a class.
 * - **Where it's read:** a property read from a variable of the same name, `stream.stream`. Only
 *   the exact name: the platform's own names often start with what they belong to
 *   (`document.documentElement`, `Array.isArray`), and those aren't ours to change. Usually the
 *   variable wants the better name, such as `handle.stream`, or `member.parent` for a node's parent.
 *
 * It goes by shape, so a name that repeats a type only through another alias, or a variable read
 * through another one, passes. A name at an edge that someone else chose, a format's or a
 * library's, disables the rule on its line and says why.
 */

type Named = {
  type: string;
  range: [number, number];
  name?: unknown;
  parent?: unknown;
} & Record<string, unknown>;

const isNode = (value: unknown): value is Named =>
  typeof value === "object" && value !== null && "type" in value && "range" in value;

/** Whether a property's name repeats the type's name, at its start as a whole word or at its end. */
function isRepeating(property: string, typeName: string): boolean {
  const word = typeName.charAt(0).toLowerCase() + typeName.slice(1);
  if (property === word) return true;

  const next = property.charAt(word.length);
  const isStartingWithWord = property.startsWith(word) && /[A-Z0-9]/u.test(next);
  return isStartingWithWord || (property.length > typeName.length && property.endsWith(typeName));
}

/** The object types a type alias names: the literal itself, or each one in an intersection or union. */
function listLiterals(annotation: unknown): Named[] {
  if (!isNode(annotation)) return [];

  if (annotation.type === "TSTypeLiteral") return [annotation];

  const types = annotation["types"];
  const isCombined = annotation.type === "TSIntersectionType" || annotation.type === "TSUnionType";
  return isCombined && Array.isArray(types) ? types.flatMap((each) => listLiterals(each)) : [];
}

/** A member's name, when it's a plain identifier that isn't computed. */
function readName(member: unknown): { name: string; key: Named } | undefined {
  if (!isNode(member) || member["computed"] === true) return undefined;

  const key = member["key"];
  if (!isNode(key) || key.type !== "Identifier" || typeof key.name !== "string") return undefined;

  return { name: key.name, key };
}

const readId = (node: Named): unknown => (isNode(node["id"]) ? node["id"].name : undefined);

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Asks for a property name that doesn't repeat its type's or variable's." },
  },
  create(context) {
    /** Reports each member whose name repeats the type's. */
    function check(typeName: unknown, members: unknown): void {
      if (typeof typeName !== "string" || !Array.isArray(members)) return;

      for (const member of members) {
        const named = readName(member);
        if (named === undefined || !isRepeating(named.name, typeName)) continue;

        context.report({
          node: named.key,
          message: `"${named.name}" repeats its type's name, ${typeName}: name it for what it is within the type, as Clippy's struct_field_names asks of a Rust field.`,
        });
      }
    }

    return {
      TSTypeAliasDeclaration(raw) {
        const node: unknown = raw;
        if (!isNode(node)) return;

        for (const literal of listLiterals(node["typeAnnotation"])) {
          check(readId(node), literal["members"]);
        }
      },
      TSInterfaceDeclaration(raw) {
        const node: unknown = raw;
        if (!isNode(node)) return;

        const body = node["body"];
        check(readId(node), isNode(body) ? body["body"] : undefined);
      },
      MemberExpression(raw) {
        const node: unknown = raw;
        if (!isNode(node) || node["computed"] === true) return;

        const object = node["object"];
        const property = node["property"];
        if (!isNode(object) || object.type !== "Identifier" || !isNode(property)) return;

        const owner = object.name;
        const name = property.name;
        if (typeof owner !== "string" || typeof name !== "string") return;

        if (name !== owner) return;

        context.report({
          node: property,
          message: `"${owner}.${name}" says ${owner} twice: name the property for what it is within ${owner}, or the variable for what it holds.`,
        });
      },
      ClassBody(raw) {
        const node: unknown = raw;
        if (!isNode(node) || !isNode(node.parent)) return;

        check(readId(node.parent), node["body"]);
      },
    };
  },
});
