// Measures function length, cyclomatic complexity and cognitive complexity across Rust files in
// crates/, separating shipped crate code from #[cfg(test)] modules and test functions.

import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { listFiles } from "../repository.ts";
import { isRustSourceFile, isRustTestFile, type Segment } from "./segment.ts";
import type { FunctionMeasurement } from "./statistics.ts";

type Token = {
  type: "word" | "symbol" | "literal" | "lifetime";
  value: string;
  line: number;
  endLine: number;
};

const isWordStart = (character: string): boolean => /[A-Za-z_]/u.test(character);
const isWordPart = (character: string): boolean => /[A-Za-z0-9_]/u.test(character);

const TWO_CHAR_SYMBOLS = new Set([
  "&&",
  "||",
  "=>",
  "->",
  "::",
  "..",
  "==",
  "!=",
  "<=",
  ">=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
]);

/** Counts newlines inside a substring to keep 1-based line numbers exact. */
function countNewlines(text: string, start: number, end: number): number {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    if (text[index] === "\n") count += 1;
  }

  return count;
}

/** Scans a Rust raw string (`r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`) starting at the `r`. */
function readRawString(
  source: string,
  start: number,
  line: number,
): { nextIndex: number; endLine: number } | undefined {
  let hashes = 0;
  let index = start + 1;
  while (source[index] === "#") {
    hashes += 1;
    index += 1;
  }

  if (source[index] !== '"') return undefined;

  index += 1;
  const closing = `"${"#".repeat(hashes)}`;
  const closeAt = source.indexOf(closing, index);
  const nextIndex = closeAt === -1 ? source.length : closeAt + closing.length;
  return { nextIndex, endLine: line + countNewlines(source, start, nextIndex) };
}

/** Scans a double-quoted Rust string literal starting at the opening `"`. */
function readQuotedString(
  source: string,
  start: number,
  line: number,
): { nextIndex: number; endLine: number } {
  let index = start + 1;
  let endLine = line;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      if (source[index + 1] === "\n") endLine += 1;

      index += 2;
      continue;
    }

    if (character === '"') return { nextIndex: index + 1, endLine };

    if (character === "\n") endLine += 1;

    index += 1;
  }

  return { nextIndex: source.length, endLine };
}

/** Scans a Rust char literal (`'a'`, `'\n'`, `'\u{1f600}'`), returning undefined for lifetimes. */
function readCharLiteral(source: string, start: number): number | undefined {
  const next = source[start + 1];
  if (next === undefined || next === "\n") return undefined;

  if (next === "\\") {
    let index = start + 2;
    while (index < source.length && source[index] !== "'" && source[index] !== "\n") index += 1;

    return source[index] === "'" ? index + 1 : undefined;
  }

  if (source[start + 2] === "'") return start + 3;

  return undefined;
}

/** Skips a nested Rust block comment starting at `/*`, marking each non-blank comment line. */
function skipBlockComment(
  source: string,
  start: number,
  line: number,
  commentLines: Set<number>,
): { index: number; line: number } {
  let index = start + 2;
  let depth = 1;
  let currentLine = line;
  let hasContentOnLine = true;
  while (index < source.length && depth > 0) {
    const pair = source.slice(index, index + 2);
    if (pair === "/*") {
      depth += 1;
      hasContentOnLine = true;
      index += 2;
      continue;
    }

    if (pair === "*/") {
      depth -= 1;
      hasContentOnLine = true;
      index += 2;
      continue;
    }

    const character = source[index];
    if (character !== "\n") {
      if (character !== " " && character !== "\t" && character !== "\r") hasContentOnLine = true;

      index += 1;
      continue;
    }

    if (hasContentOnLine) commentLines.add(currentLine);

    currentLine += 1;
    hasContentOnLine = false;
    index += 1;
  }

  if (hasContentOnLine) commentLines.add(currentLine);

  return { index, line: currentLine };
}

/** Tokenizes Rust source code, recording non-blank comment lines while preserving token line numbers. */
function scanRust(source: string): { tokens: Token[]; commentLines: Set<number> } {
  const tokens: Token[] = [];
  const commentLines = new Set<number>();
  let index = 0;
  let line = 1;

  while (index < source.length) {
    const character = source[index] ?? "";
    const pair = source.slice(index, index + 2);

    if (character === "\n") {
      line += 1;
      index += 1;
      continue;
    }

    if (character === " " || character === "\t" || character === "\r") {
      index += 1;
      continue;
    }

    if (pair === "//") {
      commentLines.add(line);
      const newline = source.indexOf("\n", index + 2);
      index = newline === -1 ? source.length : newline;
      continue;
    }

    if (pair === "/*") {
      const after = skipBlockComment(source, index, line, commentLines);
      index = after.index;
      line = after.line;
      continue;
    }

    // Raw strings: r"...", r#"..."#, br#"..."#, cr#"..."#.
    if (
      character === "r" ||
      ((character === "b" || character === "c") && source[index + 1] === "r")
    ) {
      const rStart = character === "r" ? index : index + 1;
      const raw = readRawString(source, rStart, line);
      if (raw !== undefined) {
        tokens.push({ type: "literal", value: '""', line, endLine: raw.endLine });
        index = raw.nextIndex;
        line = raw.endLine;
        continue;
      }
    }

    // Byte / C string literals (`b"..."`, `c"..."`) and byte char literals (`b'x'`).
    if ((character === "b" || character === "c") && source[index + 1] === '"') {
      const quoted = readQuotedString(source, index + 1, line);
      tokens.push({ type: "literal", value: '""', line, endLine: quoted.endLine });
      index = quoted.nextIndex;
      line = quoted.endLine;
      continue;
    }

    if (character === "b" && source[index + 1] === "'") {
      const charEnd = readCharLiteral(source, index + 1);
      if (charEnd !== undefined) {
        tokens.push({ type: "literal", value: "''", line, endLine: line });
        index = charEnd;
        continue;
      }
    }

    if (character === '"') {
      const quoted = readQuotedString(source, index, line);
      tokens.push({ type: "literal", value: '""', line, endLine: quoted.endLine });
      index = quoted.nextIndex;
      line = quoted.endLine;
      continue;
    }

    if (character === "'") {
      const charEnd = readCharLiteral(source, index);
      if (charEnd !== undefined) {
        tokens.push({ type: "literal", value: "''", line, endLine: line });
        index = charEnd;
        continue;
      }

      let end = index + 1;
      while (end < source.length && isWordPart(source[end] ?? "")) end += 1;

      tokens.push({ type: "lifetime", value: source.slice(index, end), line, endLine: line });
      index = end;
      continue;
    }

    // Raw identifier (`r#type`).
    if (pair === "r#" && isWordStart(source[index + 2] ?? "")) {
      let end = index + 2;
      while (end < source.length && isWordPart(source[end] ?? "")) end += 1;

      tokens.push({ type: "word", value: source.slice(index, end), line, endLine: line });
      index = end;
      continue;
    }

    if (isWordStart(character)) {
      let end = index + 1;
      while (end < source.length && isWordPart(source[end] ?? "")) end += 1;

      tokens.push({ type: "word", value: source.slice(index, end), line, endLine: line });
      index = end;
      continue;
    }

    if (character >= "0" && character <= "9") {
      let end = index + 1;
      while (end < source.length && /[0-9A-Za-z_]/u.test(source[end] ?? "")) end += 1;

      tokens.push({ type: "literal", value: source.slice(index, end), line, endLine: line });
      index = end;
      continue;
    }

    if (TWO_CHAR_SYMBOLS.has(pair)) {
      tokens.push({ type: "symbol", value: pair, line, endLine: line });
      index += 2;
      continue;
    }

    tokens.push({ type: "symbol", value: character, line, endLine: line });
    index += 1;
  }

  return { tokens, commentLines };
}

/** Finds the index of the closing delimiter matching the opening delimiter at `openIndex`. */
function findMatchingDelimiter(
  tokens: readonly Token[],
  openIndex: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const value = tokens[index]?.value;
    if (value === open) depth += 1;

    if (value === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }

  return tokens.length - 1;
}

/** Whether the tokens inside `#[...]` mark a test item (`#[test]`, `#[tokio::test]`, `#[cfg(test)]`). */
function isTestAttributeContent(tokens: readonly Token[], start: number, end: number): boolean {
  const content = tokens.slice(start, end);
  if (content.length === 0) return false;

  const first = content[0]?.value;
  if (first !== "cfg") {
    // `#[test]`, `#[tokio::test]`, `#[wasm_bindgen_test]`, and similar test attributes.
    const pathEnd = content.findIndex((token) => token.value === "(");
    const path = pathEnd === -1 ? content : content.slice(0, pathEnd);
    const lastWord = path.at(-1)?.value ?? "";
    return lastWord === "test" || lastWord.endsWith("_test");
  }

  for (let index = 1; index < content.length; index += 1) {
    if (content[index]?.value === "not") {
      const paren = content[index + 1]?.value === "(" ? index + 1 : -1;
      if (paren !== -1) {
        index = findMatchingDelimiter(content, paren, "(", ")");
        continue;
      }
    }

    if (content[index]?.value === "test") return true;
  }

  return false;
}

/** Counts distinct non-comment source lines spanned by tokens from `start` through `end`. */
function countTokenLines(tokens: readonly Token[], start: number, end: number): number {
  const lines = new Set<number>();
  for (let index = start; index <= end; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;

    for (let line = token.line; line <= token.endLine; line += 1) lines.add(line);
  }

  return lines.size;
}

/** Advances past a Rust function header from `fn` to its body `{` or terminating `;`. */
function findFunctionBodyStart(tokens: readonly Token[], fnIndex: number): number | undefined {
  const nameToken = tokens[fnIndex + 1];
  if (nameToken === undefined || nameToken.type !== "word") return undefined;

  let index = fnIndex + 2;
  // Optional generic parameter list `<...>`.
  if (tokens[index]?.value === "<") {
    let depth = 0;
    while (index < tokens.length) {
      const value = tokens[index]?.value;
      if (value === "<") depth += 1;

      if (value === ">") {
        depth -= 1;
        if (depth === 0) {
          index += 1;
          break;
        }
      }

      index += 1;
    }
  }

  if (tokens[index]?.value !== "(") return undefined;

  index = findMatchingDelimiter(tokens, index, "(", ")") + 1;
  while (index < tokens.length) {
    const value = tokens[index]?.value;
    if (value === "{") return index;

    if (value === ";") return undefined;

    if (value === "(") {
      index = findMatchingDelimiter(tokens, index, "(", ")") + 1;
      continue;
    }

    if (value === "[") {
      index = findMatchingDelimiter(tokens, index, "[", "]") + 1;
      continue;
    }

    index += 1;
  }

  return undefined;
}

/** Counts top-level `=>` branches inside a `match { ... }` block. */
function countMatchBranches(
  tokens: readonly Token[],
  openBrace: number,
  closeBrace: number,
): number {
  let branches = 0;
  let index = openBrace + 1;
  while (index < closeBrace) {
    const value = tokens[index]?.value;
    if (value === "{") {
      index = findMatchingDelimiter(tokens, index, "{", "}") + 1;
      continue;
    }

    if (value === "(") {
      index = findMatchingDelimiter(tokens, index, "(", ")") + 1;
      continue;
    }

    if (value === "[") {
      index = findMatchingDelimiter(tokens, index, "[", "]") + 1;
      continue;
    }

    if (value === "=>") branches += 1;

    index += 1;
  }

  return branches;
}

/**
 * Finds the `{` that opens the block of a Rust control-flow header (`if`, `while`, `for`, `match`,
 * `loop`), skipping `{` that belong to struct literals or nested expressions inside parentheses.
 */
function findControlBlockStart(tokens: readonly Token[], start: number, limit: number): number {
  let index = start;
  while (index < limit) {
    const value = tokens[index]?.value;
    if (value === "(") {
      index = findMatchingDelimiter(tokens, index, "(", ")") + 1;
      continue;
    }

    if (value === "[") {
      index = findMatchingDelimiter(tokens, index, "[", "]") + 1;
      continue;
    }

    if (value === "{") return index;

    if (value === ";") return -1;

    index += 1;
  }

  return -1;
}

/** Measures cyclomatic and cognitive complexity inside a Rust function body `{ ... }`. */
function measureBodyComplexity(
  tokens: readonly Token[],
  openBrace: number,
  closeBrace: number,
): { cyclomatic: number; cognitive: number } {
  let cyclomatic = 1;
  let cognitive = 0;

  const walkRange = (start: number, end: number, nesting: number): void => {
    let index = start;
    let lastLogical: "&&" | "||" | undefined;

    while (index < end) {
      const token = tokens[index];
      if (token === undefined) break;

      const value = token.value;

      // Nested `fn` items are measured independently; skip their bodies here.
      if (token.type === "word" && value === "fn") {
        const nestedBody = findFunctionBodyStart(tokens, index);
        if (nestedBody !== undefined && nestedBody < end) {
          index = findMatchingDelimiter(tokens, nestedBody, "{", "}") + 1;
          lastLogical = undefined;
          continue;
        }
      }

      if (token.type === "symbol" && (value === "&&" || value === "||")) {
        cyclomatic += 1;
        if (lastLogical !== value) {
          cognitive += 1;
          lastLogical = value;
        }

        index += 1;
        continue;
      }

      if (token.type === "symbol" && value === "?") {
        cyclomatic += 1;
        index += 1;
        continue;
      }

      if (value === ";" || value === "," || value === "{" || value === "}" || value === "=>") {
        lastLogical = undefined;
      }

      if (
        token.type === "word" &&
        (value === "break" || value === "continue") &&
        tokens[index + 1]?.type === "lifetime"
      ) {
        cognitive += 1;
        index += 2;
        continue;
      }

      if (token.type === "word" && value === "if") {
        cyclomatic += 1;
        cognitive += 1 + nesting;
        const blockStart = findControlBlockStart(tokens, index + 1, end);
        if (blockStart === -1) {
          index += 1;
          continue;
        }

        walkRange(index + 1, blockStart, nesting);
        const blockEnd = findMatchingDelimiter(tokens, blockStart, "{", "}");
        walkRange(blockStart + 1, blockEnd, nesting + 1);
        index = blockEnd + 1;
        lastLogical = undefined;

        // Follow chained `else if` and trailing `else` at the same nesting level.
        while (index < end && tokens[index]?.value === "else") {
          const isElseIf = tokens[index + 1]?.value === "if";
          const headerStart = isElseIf ? index + 2 : index + 1;
          cognitive += 1;
          if (isElseIf) cyclomatic += 1;

          const branchBlock = findControlBlockStart(tokens, headerStart, end);
          if (branchBlock === -1) {
            index = headerStart;
            break;
          }

          if (isElseIf) walkRange(headerStart, branchBlock, nesting);

          const branchEnd = findMatchingDelimiter(tokens, branchBlock, "{", "}");
          walkRange(branchBlock + 1, branchEnd, nesting + 1);
          index = branchEnd + 1;
          if (!isElseIf) break;
        }

        continue;
      }

      // `let ... else { ... }` introduces a divergence branch without an `if`.
      if (token.type === "word" && value === "else") {
        cyclomatic += 1;
        cognitive += 1;
        const elseBlock = findControlBlockStart(tokens, index + 1, end);
        if (elseBlock !== -1) {
          const elseEnd = findMatchingDelimiter(tokens, elseBlock, "{", "}");
          walkRange(elseBlock + 1, elseEnd, nesting + 1);
          index = elseEnd + 1;
          lastLogical = undefined;
          continue;
        }
      }

      if (token.type === "word" && (value === "for" || value === "while" || value === "loop")) {
        cyclomatic += 1;
        cognitive += 1 + nesting;
        const blockStart = findControlBlockStart(tokens, index + 1, end);
        if (blockStart === -1) {
          index += 1;
          continue;
        }

        walkRange(index + 1, blockStart, nesting);
        const blockEnd = findMatchingDelimiter(tokens, blockStart, "{", "}");
        walkRange(blockStart + 1, blockEnd, nesting + 1);
        index = blockEnd + 1;
        lastLogical = undefined;
        continue;
      }

      if (token.type !== "word" || value !== "match") {
        index += 1;
        continue;
      }

      cognitive += 1 + nesting;
      const blockStart = findControlBlockStart(tokens, index + 1, end);
      if (blockStart === -1) {
        index += 1;
        continue;
      }

      walkRange(index + 1, blockStart, nesting);
      const blockEnd = findMatchingDelimiter(tokens, blockStart, "{", "}");
      const branches = countMatchBranches(tokens, blockStart, blockEnd);
      cyclomatic += Math.max(0, branches - 1);
      walkRange(blockStart + 1, blockEnd, nesting + 1);
      index = blockEnd + 1;
      lastLogical = undefined;
    }
  };

  walkRange(openBrace + 1, closeBrace, 0);
  return { cyclomatic, cognitive };
}

/** An inclusive 1-based line range belonging to Rust test code. */
export type LineRange = {
  start: number;
  end: number;
};

/** Result of measuring all Rust source files in a repository folder. */
export type RustMetrics = {
  fileCounts: Map<Segment, number>;
  lineCounts: Map<Segment, number>;
  commentLineCounts: Map<Segment, number>;
  measurements: FunctionMeasurement[];
  testLineRanges: Map<string, LineRange[]>;
  testOnlyFiles: Set<string>;
};

/** Result of measuring one Rust source file, including any external `#[cfg(test)] mod name;`. */
export type RustFileMeasurements = {
  measurements: FunctionMeasurement[];
  testSubmodules: string[];
  testLineRanges: LineRange[];
  shippedLines: number;
  testLines: number;
  shippedCommentLines: number;
  testCommentLines: number;
};

const isInRanges = (line: number, ranges: readonly LineRange[]): boolean =>
  ranges.some((range) => line >= range.start && line <= range.end);

/**
 * Measures every function and counts non-blank code and comment lines in one Rust source file,
 * splitting shipped code from `#[cfg(test)]` modules and `#[test]` functions.
 */
export function measureRustSource(
  source: string,
  filePath: string,
  isFileTest: boolean,
): RustFileMeasurements {
  const { tokens, commentLines } = scanRust(source);
  const measurements: FunctionMeasurement[] = [];
  const testSubmodules: string[] = [];
  const testLineRanges: LineRange[] = [];

  const scanScope = (start: number, end: number, isInTestScope: boolean): void => {
    let index = start;
    let isNextItemTest = false;

    while (index < end) {
      const token = tokens[index];
      if (token === undefined) break;

      // Outer attribute `#[...]` applies to the next item.
      if (token.value === "#" && tokens[index + 1]?.value === "[") {
        const closeBracket = findMatchingDelimiter(tokens, index + 1, "[", "]");
        if (isTestAttributeContent(tokens, index + 2, closeBracket)) isNextItemTest = true;

        index = closeBracket + 1;
        continue;
      }

      // Inner attribute `#![...]`: skip without resetting outer attribute state.
      if (
        token.value === "#" &&
        tokens[index + 1]?.value === "!" &&
        tokens[index + 2]?.value === "["
      ) {
        index = findMatchingDelimiter(tokens, index + 2, "[", "]") + 1;
        continue;
      }

      if (token.type === "word" && token.value === "mod") {
        const moduleName = tokens[index + 1]?.value;
        const afterName = tokens[index + 2]?.value;
        const isModuleTest = isInTestScope || isNextItemTest;
        isNextItemTest = false;

        if (afterName === ";" && moduleName !== undefined && isModuleTest) {
          testSubmodules.push(moduleName);
          index += 3;
          continue;
        }

        if (afterName === "{") {
          const closeBrace = findMatchingDelimiter(tokens, index + 2, "{", "}");
          if (isModuleTest && !isInTestScope) {
            testLineRanges.push({
              start: token.line,
              end: tokens[closeBrace]?.endLine ?? token.line,
            });
          }

          scanScope(index + 3, closeBrace, isModuleTest);
          index = closeBrace + 1;
          continue;
        }
      }

      if (token.type === "word" && token.value === "fn") {
        const bodyStart = findFunctionBodyStart(tokens, index);
        const isFunctionTest = isInTestScope || isNextItemTest;
        isNextItemTest = false;

        if (bodyStart !== undefined && bodyStart < end) {
          const bodyEnd = findMatchingDelimiter(tokens, bodyStart, "{", "}");
          if (isFunctionTest && !isInTestScope) {
            testLineRanges.push({
              start: token.line,
              end: tokens[bodyEnd]?.endLine ?? token.line,
            });
          }

          const segment: Segment = isFunctionTest ? "rust-tests" : "rust-crates";
          const complexity = measureBodyComplexity(tokens, bodyStart, bodyEnd);
          measurements.push({
            name: tokens[index + 1]?.value ?? "<anonymous>",
            file: filePath,
            line: token.line,
            segment,
            lines: countTokenLines(tokens, index, bodyEnd),
            cyclomatic: complexity.cyclomatic,
            cognitive: complexity.cognitive,
          });
          // Also scan inside the function body for any nested `fn` declarations.
          scanScope(bodyStart + 1, bodyEnd, isFunctionTest);
          index = bodyEnd + 1;
          continue;
        }
      }

      // Qualifiers before `fn` or `mod` keep `isNextItemTest` alive.
      if (
        token.type === "word" &&
        (token.value === "pub" ||
          token.value === "async" ||
          token.value === "const" ||
          token.value === "unsafe" ||
          token.value === "extern")
      ) {
        if (token.value === "pub" && tokens[index + 1]?.value === "(") {
          index = findMatchingDelimiter(tokens, index + 1, "(", ")") + 1;
          continue;
        }

        index += 1;
        continue;
      }

      if (token.value !== "{") {
        if (token.value === ";") isNextItemTest = false;

        index += 1;
        continue;
      }

      const closeBrace = findMatchingDelimiter(tokens, index, "{", "}");
      const isBlockTest = isInTestScope || isNextItemTest;
      isNextItemTest = false;
      if (isBlockTest && !isInTestScope) {
        testLineRanges.push({
          start: token.line,
          end: tokens[closeBrace]?.endLine ?? token.line,
        });
      }

      scanScope(index + 1, closeBrace, isBlockTest);
      index = closeBrace + 1;
    }
  };

  scanScope(0, tokens.length, isFileTest);

  const distinctLines = new Set<number>();
  for (const token of tokens) {
    for (let line = token.line; line <= token.endLine; line += 1) distinctLines.add(line);
  }

  let shippedLines = 0;
  let testLines = 0;
  for (const line of distinctLines) {
    if (isFileTest || isInRanges(line, testLineRanges)) {
      testLines += 1;
      continue;
    }

    shippedLines += 1;
  }

  let shippedCommentLines = 0;
  let testCommentLines = 0;
  for (const line of commentLines) {
    if (isFileTest || isInRanges(line, testLineRanges)) {
      testCommentLines += 1;
      continue;
    }

    shippedCommentLines += 1;
  }

  return {
    measurements,
    testSubmodules,
    testLineRanges,
    shippedLines,
    testLines,
    shippedCommentLines,
    testCommentLines,
  };
}

/** Resolves the repository-relative path of a Rust submodule declared inside `parentPath`. */
function resolveSubmodulePath(parentPath: string, moduleName: string): string {
  const parentDirectory = dirname(parentPath);
  const fileName = parentPath.slice(parentDirectory.length + 1);
  if (fileName === "lib.rs" || fileName === "main.rs" || fileName === "mod.rs") {
    return `${parentDirectory}/${moduleName}.rs`;
  }

  const stem = fileName.replace(/\.rs$/u, "");
  return `${parentDirectory}/${stem}/${moduleName}.rs`;
}

/** Measures all Rust source files in `crates/` under `folder`. */
export function measureRust(folder: string): RustMetrics {
  const rustFiles = listFiles(folder)
    .values()
    .map((absolute) => relative(folder, absolute).replaceAll("\\", "/"))
    .filter((filePath) => isRustSourceFile(filePath))
    .toArray()
    .toSorted();

  const sources = new Map<string, string>();
  for (const filePath of rustFiles) {
    sources.set(filePath, readFileSync(join(folder, filePath), "utf8"));
  }

  // First pass: discover external `#[cfg(test)] mod name;` declarations so those files classify as
  // rust-tests even if their filename does not end in `_test.rs`.
  const testOnlyFiles = new Set<string>();
  for (const [filePath, source] of sources) {
    if (isRustTestFile(filePath)) testOnlyFiles.add(filePath);

    const initial = measureRustSource(source, filePath, isRustTestFile(filePath));
    for (const submodule of initial.testSubmodules) {
      testOnlyFiles.add(resolveSubmodulePath(filePath, submodule));
    }
  }

  const fileCounts = new Map<Segment, number>();
  const lineCounts = new Map<Segment, number>();
  const commentLineCounts = new Map<Segment, number>();
  const measurements: FunctionMeasurement[] = [];
  const testLineRanges = new Map<string, LineRange[]>();

  for (const [filePath, source] of sources) {
    const isTestOnly = testOnlyFiles.has(filePath);
    const result = measureRustSource(source, filePath, isTestOnly);
    measurements.push(...result.measurements);
    if (result.testLineRanges.length > 0) testLineRanges.set(filePath, result.testLineRanges);

    if (result.shippedLines > 0) {
      lineCounts.set("rust-crates", (lineCounts.get("rust-crates") ?? 0) + result.shippedLines);
    }

    if (result.testLines > 0) {
      lineCounts.set("rust-tests", (lineCounts.get("rust-tests") ?? 0) + result.testLines);
    }

    if (result.shippedCommentLines > 0) {
      commentLineCounts.set(
        "rust-crates",
        (commentLineCounts.get("rust-crates") ?? 0) + result.shippedCommentLines,
      );
    }

    if (result.testCommentLines > 0) {
      commentLineCounts.set(
        "rust-tests",
        (commentLineCounts.get("rust-tests") ?? 0) + result.testCommentLines,
      );
    }

    const hasShipped = result.measurements.some((item) => item.segment === "rust-crates");
    const hasTests = result.measurements.some((item) => item.segment === "rust-tests");
    if (hasShipped || !isTestOnly) {
      fileCounts.set("rust-crates", (fileCounts.get("rust-crates") ?? 0) + 1);
    }

    if (hasTests || isTestOnly) {
      fileCounts.set("rust-tests", (fileCounts.get("rust-tests") ?? 0) + 1);
    }
  }

  return { fileCounts, lineCounts, commentLineCounts, measurements, testLineRanges, testOnlyFiles };
}
