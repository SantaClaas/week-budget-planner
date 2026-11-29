import { defineRule } from "@oxlint/plugins";

/**
 * Two or more properties of one object type, interface or class whose names start with the same
 * camelCase word are reported: `budgetMinutes` and `budgetCreatedAt` belong together under one
 * `budget`, as `budget.minutes` and `budget.createdAt`. A property named the word alone counts too,
 * so `placed` beside `placedMinutes` is reported.
 *
 * Some words start many names without making them one thing, so they pass:
 *
 * - **Methods and properties whose type is a function**, since a function starts with a verb, and
 *   `createActivityId` beside `createBlockId` says what each does, not that they're one thing.
 * - **Booleans and handlers**, which start with the auxiliary verbs `is`, `has` and `can`, or with
 *   the preposition `on`: only a noun groups.
 *
 * It goes by shape: it sees the declared names, not what they mean. It doesn't check object
 * literals, which fill a type declared elsewhere, where the rule already looked. A key written as a
 * string (`"approved-by"`) belongs to a format at the edge and passes, and a name someone else
 * chose there, such as Drizzle's keys for a table's columns, disables the rule on its line and says
 * why.
 */

type Named = {
  type: string;
  range: [number, number];
  name?: unknown;
} & Record<string, unknown>;

const isNode = (value: unknown): value is Named =>
  typeof value === "object" && value !== null && "type" in value && "range" in value;

/** The words that start a boolean or an event handler, not a group. */
const SKIPPED_WORDS: ReadonlySet<string> = new Set(["is", "has", "can", "on"]);

/** A camelCase name's first word: up to the first capital, `budget` of `budgetMinutes`. */
const readFirstWord = (name: string): string => /^[^A-Z]+/u.exec(name)?.[0] ?? name;

/** Whether a member is a method, or a property whose type or value is a function. */
function isFunction(member: Named): boolean {
  if (member.type === "TSMethodSignature" || member.type === "MethodDefinition") return true;

  const annotation = member["typeAnnotation"];
  const written = isNode(annotation) ? annotation["typeAnnotation"] : undefined;
  if (isNode(written) && written.type === "TSFunctionType") return true;

  const value = member["value"];
  return (
    isNode(value) &&
    (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression")
  );
}

/** A member's name and key, when it's a property with a plain identifier as its name. */
function readName(member: unknown): { name: string; key: Named } | undefined {
  if (!isNode(member) || member["computed"] === true || isFunction(member)) return undefined;

  const key = member["key"];
  if (!isNode(key) || key.type !== "Identifier" || typeof key.name !== "string") return undefined;

  return { name: key.name, key };
}

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Asks to group properties that start with the same word under one property.",
    },
  },
  create(context) {
    /** Reports each group of two or more members that start with the same word, once. */
    function check(members: unknown): void {
      if (!Array.isArray(members)) return;

      const groups = new Map<string, { name: string; key: Named }[]>();
      for (const member of members) {
        const named = readName(member);
        if (named === undefined) continue;

        const word = readFirstWord(named.name);
        if (SKIPPED_WORDS.has(word)) continue;

        groups.set(word, [...(groups.get(word) ?? []), named]);
      }

      for (const [word, group] of groups) {
        const [first, ...rest] = group;
        if (first === undefined || rest.length === 0) continue;

        const names = group.map((each) => each.name).join(", ");
        context.report({
          node: first.key,
          message: `${names} all start with "${word}": group them under one property named "${word}", or name each for what it is.`,
        });
      }
    }

    return {
      TSTypeLiteral(raw) {
        const node: unknown = raw;
        if (isNode(node)) check(node["members"]);
      },
      TSInterfaceBody(raw) {
        const node: unknown = raw;
        if (isNode(node)) check(node["body"]);
      },
      ClassBody(raw) {
        const node: unknown = raw;
        if (isNode(node)) check(node["body"]);
      },
    };
  },
});
