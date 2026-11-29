import { defineRule } from "@oxlint/plugins";

import verbs from "./verbs.json" with { type: "json" };

/**
 * Three or more functions a module exports, or methods of one type, whose names go on from their verb
 * with the same noun are reported (see Repeated nouns point to a module in
 * docs/guidelines/typescript.md): `sanitizeTime`, `parseTime` and `incrementTime` are a `time`
 * module's `sanitize`, `parse` and `increment`. Where the module already is that noun, the functions
 * drop it instead. Two aren't reported yet, as the guidelines wait for about three repeats before
 * pulling something out. Functions a module keeps to itself aren't counted: they're how it works
 * inside, and a module's split shows in what it offers.
 *
 * The noun is the first word after the verb, so `formatClock` and `formatClockRange` share
 * `Clock`. Names that don't start with a verb from verbs.json, such as predicates and handlers,
 * aren't counted.
 *
 * It goes by shape: it compares words, not meaning, so a module of `sanitizeDayIndex`,
 * `sanitizeDayCount` and `sanitizeDayStart` is reported for `Day` although the three are about
 * different things. Where a split by the noun would be wrong, the line disables the rule and says
 * why.
 */

const VERBS: ReadonlySet<string> = new Set(verbs);

/** Words that go on from a verb without naming a thing: `closeForReload`, `waitUntilReady`. */
const PREPOSITIONS: ReadonlySet<string> = new Set([
  "At",
  "By",
  "For",
  "From",
  "In",
  "Into",
  "Of",
  "On",
  "To",
  "Until",
  "With",
]);

/** How many functions with one noun the rule waits for. */
const LIMIT = 3;

type Named = {
  type: string;
  range: [number, number];
  name?: unknown;
} & Record<string, unknown>;

const isNode = (value: unknown): value is Named =>
  typeof value === "object" && value !== null && "type" in value && "range" in value;

const isFunctionValue = (value: unknown): boolean =>
  isNode(value) &&
  (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression");

/** A name's noun after its verb: `Time` of `parseTime`, or undefined when it has no verb or noun. */
function readNoun(name: string): string | undefined {
  const verb = /^[a-z]+/u.exec(name)?.[0];
  if (verb === undefined || !VERBS.has(verb)) return undefined;

  const noun = /^[A-Z][a-z0-9]*/u.exec(name.slice(verb.length))?.[0];
  return noun === undefined || PREPOSITIONS.has(noun) ? undefined : noun;
}

/**
 * The module's own name, from its file's name or, for an index, its folder's: `stamp`. A noun is one
 * word, so only a module named with one word can be it.
 */
function readModuleName(filename: string): string {
  const parts = filename.split(/[\\/]/u);
  const file = (parts.at(-1) ?? "").replace(/\.[jt]sx?$/u, "");
  return file === "index" ? (parts.at(-2) ?? "") : file;
}

/** A declared function's name and the node to report, for a top-level function or a method. */
function readFunction(node: unknown): { name: string; key: Named } | undefined {
  if (!isNode(node)) return undefined;

  if (node.type === "FunctionDeclaration") {
    const id = node["id"];
    return isNode(id) && typeof id.name === "string" ? { name: id.name, key: id } : undefined;
  }

  if (node.type === "VariableDeclarator") {
    const id = node["id"];
    const isNamed = isNode(id) && typeof id.name === "string" && isFunctionValue(node["init"]);
    return isNamed && typeof id.name === "string" ? { name: id.name, key: id } : undefined;
  }

  const key = node["key"];
  if (node["computed"] === true || !isNode(key) || typeof key.name !== "string") return undefined;

  const annotation = node["typeAnnotation"];
  const written = isNode(annotation) ? annotation["typeAnnotation"] : undefined;
  const isMethod =
    node.type === "TSMethodSignature" ||
    node.type === "MethodDefinition" ||
    (isNode(written) && written.type === "TSFunctionType") ||
    isFunctionValue(node["value"]);
  return isMethod ? { name: key.name, key } : undefined;
}

/**
 * The functions a module exports: each exported declaration, an exported `const`'s declarators
 * too. What it keeps to itself is how it works inside, not what it offers.
 */
function listExported(body: unknown): unknown[] {
  if (!Array.isArray(body)) return [];

  return body.flatMap((statement: unknown): unknown[] => {
    if (!isNode(statement) || statement.type !== "ExportNamedDeclaration") return [];

    const declaration = statement["declaration"];
    const declarators: unknown = isNode(declaration) ? declaration["declarations"] : undefined;
    return Array.isArray(declarators) ? Array.from<unknown>(declarators) : [declaration];
  });
}

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Asks for a module for a noun that three or more functions share." },
  },
  create(context) {
    const moduleName = readModuleName(context.filename);

    /** Reports each noun that `LIMIT` or more of the functions share, once. */
    function check(members: unknown[], where: "module" | "type"): void {
      const groups = new Map<string, { name: string; key: Named }[]>();
      for (const member of members) {
        const declared = readFunction(member);
        const noun = declared === undefined ? undefined : readNoun(declared.name);
        if (declared === undefined || noun === undefined) continue;

        groups.set(noun, [...(groups.get(noun) ?? []), declared]);
      }

      for (const [noun, group] of groups) {
        const [first] = group;
        if (first === undefined || group.length < LIMIT) continue;

        const names = group.map((each) => each.name).join(", ");
        const word = noun.charAt(0).toLowerCase() + noun.slice(1);
        const isModuleNoun = where === "module" && word === moduleName;
        context.report({
          node: first.key,
          message: isModuleNoun
            ? `${names} repeat "${noun}", which the module ${moduleName} already says: drop it from their names.`
            : `${names} share the noun "${noun}": give it a module of its own, named "${word}", whose functions drop it.`,
        });
      }
    }

    return {
      Program(raw) {
        const node: unknown = raw;
        if (isNode(node)) check(listExported(node["body"]), "module");
      },
      TSTypeLiteral(raw) {
        const node: unknown = raw;
        const members = isNode(node) ? node["members"] : undefined;
        if (Array.isArray(members)) check(members, "type");
      },
      TSInterfaceBody(raw) {
        const node: unknown = raw;
        const members = isNode(node) ? node["body"] : undefined;
        if (Array.isArray(members)) check(members, "type");
      },
      ClassBody(raw) {
        const node: unknown = raw;
        const members = isNode(node) ? node["body"] : undefined;
        if (Array.isArray(members)) check(members, "type");
      },
    };
  },
});
