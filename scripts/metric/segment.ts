// Classifies repository files into segments and defines the combined rollups across TypeScript and
// Rust. Shipped code is separated from tooling and tests, while every segment stays tracked.

/** The individual codebase segments measured on each commit. */
export const SEGMENTS = [
  "app",
  "rust-crates",
  "tooling",
  "typescript-tests",
  "rust-tests",
] as const;

export type Segment = (typeof SEGMENTS)[number];

/** Combined views across languages and shipped vs. supporting code. */
export const ROLLUPS = ["all", "shipped", "typescript", "rust"] as const;

export type Rollup = (typeof ROLLUPS)[number];

/** Which segments feed each combined rollup. */
export const ROLLUP_MEMBERS: Readonly<Record<Rollup, readonly Segment[]>> = {
  all: ["app", "rust-crates", "tooling", "typescript-tests", "rust-tests"],
  shipped: ["app", "rust-crates"],
  typescript: ["app", "tooling", "typescript-tests"],
  rust: ["rust-crates", "rust-tests"],
};

/** Segments whose files are executed by tests and therefore carry coverage numbers. */
export const COVERED_SEGMENTS: ReadonlySet<Segment> = new Set(["app", "rust-crates", "tooling"]);

const SKIPPED_PREFIXES = [
  "prototype/",
  "drizzle/",
  "dist/",
  "node_modules/",
  ".agents/",
  ".claude/",
  "reports/",
];

const TOOLING_FOLDERS = ["scripts/", "oxlint-plugins/", "vite-plugins/"];

const TEST_FILE = /\.test\.tsx?$/u;
const TYPESCRIPT_OR_JAVASCRIPT = /\.(?:ts|tsx|js|mjs)$/u;
const DECLARATION_FILE = /\.d\.ts$/u;
const ROOT_CONFIG = /^[^/]+\.config\.(?:ts|mjs)$/u;

const normalizePath = (path: string): string => path.replaceAll("\\", "/").replace(/^\.\//u, "");

/**
 * Finds the segment a TypeScript or JavaScript file belongs to, or undefined when the file is
 * outside the measured codebase (such as generated code or the archived prototype).
 *
 * @param path - Path relative to the repository root.
 */
export function findTypeScriptSegment(path: string): Segment | undefined {
  const normalized = normalizePath(path);
  if (SKIPPED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return undefined;

  if (DECLARATION_FILE.test(normalized) || !TYPESCRIPT_OR_JAVASCRIPT.test(normalized)) {
    return undefined;
  }

  if (normalized === "public/service-worker.js") return "app";

  if (normalized.startsWith("src/")) {
    return TEST_FILE.test(normalized) ? "typescript-tests" : "app";
  }

  if (normalized.startsWith("e2e/")) return "typescript-tests";

  if (TOOLING_FOLDERS.some((folder) => normalized.startsWith(folder))) {
    return TEST_FILE.test(normalized) ? "typescript-tests" : "tooling";
  }

  if (ROOT_CONFIG.test(normalized) || normalized === "vitest.setup.ts") return "tooling";

  return undefined;
}

/**
 * Whether a repository-relative path is a Rust source file in the Cargo workspace.
 *
 * @param path - Path relative to the repository root.
 */
export function isRustSourceFile(path: string): boolean {
  const normalized = normalizePath(path);
  return normalized.startsWith("crates/") && normalized.endsWith(".rs");
}

/**
 * Whether a Rust file consists purely of tests by its path (integration tests or `*_test.rs`).
 * Inline `#[cfg(test)]` modules inside other files are separated during parsing.
 *
 * @param path - Path relative to the repository root.
 */
export function isRustTestFile(path: string): boolean {
  const normalized = normalizePath(path);
  if (!isRustSourceFile(normalized)) return false;

  return /^crates\/[^/]+\/tests\//u.test(normalized) || normalized.endsWith("_test.rs");
}
