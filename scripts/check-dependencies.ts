// Checks that every npm package in package.json has its reason in docs/DEPENDENCIES.md, and that
// every package named there is still a dependency (see Dependencies in
// docs/guidelines/principles.md).
//
//   node scripts/check-dependencies.ts
//
// Its test fails on a package without a row or a row without a package, so a dependency can't come
// in without saying why, and the file can't keep a reason for one that left.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/** A table row whose first cell is a package's name as code: `| \`name\` | why |`. */
const ROW = /^\|\s*`([^`]+)`\s*\|/u;

/** Where the reasons and the packages disagree. */
export type Mismatch = { name: string; problem: "no reason" | "not a dependency" };

/** The packages the reasons are given for, in the order of their rows. */
export const listReasoned = (markdown: string): string[] =>
  markdown
    .split("\n")
    .values()
    .map((line) => ROW.exec(line)?.[1])
    .filter((name) => name !== undefined)
    .toArray();

/** The names of the dependencies and the development dependencies in a package.json. */
export function listDependencies(manifest: unknown): string[] {
  if (typeof manifest !== "object" || manifest === null) return [];

  const lists: unknown[] = [
    "dependencies" in manifest ? manifest.dependencies : undefined,
    "devDependencies" in manifest ? manifest.devDependencies : undefined,
  ];
  return lists.flatMap((list) =>
    typeof list === "object" && list !== null ? Object.keys(list) : [],
  );
}

/** Each package without a reason, and each reason without a package. */
export function findMismatches(
  dependencies: readonly string[],
  reasoned: readonly string[],
): Mismatch[] {
  const given = new Set(reasoned);
  const installed = new Set(dependencies);
  return [
    ...installed
      .difference(given)
      .values()
      .map((name) => ({ name, problem: "no reason" as const })),
    ...given
      .difference(installed)
      .values()
      .map((name) => ({ name, problem: "not a dependency" as const })),
  ];
}

export function checkRepository(): Mismatch[] {
  const manifest: unknown = JSON.parse(readFileSync(`${root}package.json`, "utf8"));
  const markdown = readFileSync(`${root}docs/DEPENDENCIES.md`, "utf8");
  return findMismatches(listDependencies(manifest), listReasoned(markdown));
}

if (import.meta.main) {
  const mismatches = checkRepository();
  for (const { name, problem } of mismatches) console.error(`${name}: ${problem}`);

  console.log(
    mismatches.length === 0
      ? "Every dependency says why it's there."
      : `${mismatches.length.toString()} dependencies without a reason, or reasons without one.`,
  );
  process.exitCode = mismatches.length === 0 ? 0 : 1;
}
