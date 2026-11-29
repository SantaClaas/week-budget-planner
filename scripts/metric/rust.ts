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
      const rawStart = character === "r" ? index : index + 1;
      const raw = readRawString(source, rawStart, line);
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
      const characterEnd = readCharLiteral(source, index + 1);
      if (characterEnd !== undefined) {
        tokens.push({ type: "literal", value: "''", line, endLine: line });
        index = characterEnd;
        continue;
      }
    }

    if (character === '"') {
      const quoted = readQuotedString(source, index, line);
      tokens.push({
        type: "literal",
        value: source.slice(index, quoted.nextIndex),
        line,
        endLine: quoted.endLine,
      });
      index = quoted.nextIndex;
      line = quoted.endLine;
      continue;
    }

    if (character === "'") {
      const characterEnd = readCharLiteral(source, index);
      if (characterEnd !== undefined) {
        tokens.push({ type: "literal", value: "''", line, endLine: line });
        index = characterEnd;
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

/** Extracts the file path from `#[path = "..."]`, or undefined for any other attribute. */
function readPathAttributeContent(
  tokens: readonly Token[],
  start: number,
  end: number,
): string | undefined {
  if (end - start !== 3) return undefined;

  if (tokens[start]?.value !== "path" || tokens[start + 1]?.value !== "=") return undefined;

  const literal = tokens[start + 2];
  if (
    literal?.type !== "literal" ||
    !literal.value.startsWith('"') ||
    !literal.value.endsWith('"')
  ) {
    return undefined;
  }

  return literal.value.slice(1, -1);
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

const NON_EXPRESSION_KEYWORDS = new Set([
  "as",
  "async",
  "break",
  "const",
  "dyn",
  "else",
  "extern",
  "fn",
  "for",
  "if",
  "in",
  "let",
  "loop",
  "match",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "static",
  "type",
  "unsafe",
  "where",
  "while",
  "yield",
]);

/**
 * Whether a `||` token sits in binary logical-OR position rather than opening a zero-argument
 * closure (`move || …`, `.unwrap_or_else(|| …)`, `let f = || …`).
 */
function isLogicalOr(tokens: readonly Token[], index: number): boolean {
  const previous = tokens[index - 1];
  if (previous === undefined) return false;

  if (previous.type === "literal") return true;

  if (previous.type === "symbol") {
    return (
      previous.value === ")" ||
      previous.value === "]" ||
      previous.value === "?" ||
      previous.value === "}"
    );
  }

  return previous.type === "word" && !NON_EXPRESSION_KEYWORDS.has(previous.value);
}

/**
 * Finds the `{` that opens the block of a Rust control-flow header (`if`, `while`, `for`, `match`,
 * `loop`), or the `=>` that ends a match guard (`Some(x) if x > 0 => ...`), skipping nested
 * parentheses and brackets.
 */
function findControlHeaderEnd(
  tokens: readonly Token[],
  start: number,
  limit: number,
  allowGuard: boolean,
): { delimiter: "block" | "guard"; index: number } | undefined {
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

    if (allowGuard && value === "=>") return { delimiter: "guard", index };

    if (value === "{") return { delimiter: "block", index };

    if (value === ";") return undefined;

    index += 1;
  }

  return undefined;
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

      if (
        token.type === "symbol" &&
        (value === "&&" || (value === "||" && isLogicalOr(tokens, index)))
      ) {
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
        const headerEnd = findControlHeaderEnd(tokens, index + 1, end, true);
        if (headerEnd === undefined) {
          cyclomatic += 1;
          cognitive += 1 + nesting;
          index += 1;
          continue;
        }

        // Match guard (`Some(x) if x > 0 => ...`): counts +1 cyclomatic without consuming a block.
        if (headerEnd.delimiter === "guard") {
          cyclomatic += 1;
          walkRange(index + 1, headerEnd.index, nesting);
          index = headerEnd.index + 1;
          lastLogical = undefined;
          continue;
        }

        cyclomatic += 1;
        cognitive += 1 + nesting;
        walkRange(index + 1, headerEnd.index, nesting);
        const blockEnd = findMatchingDelimiter(tokens, headerEnd.index, "{", "}");
        walkRange(headerEnd.index + 1, blockEnd, nesting + 1);
        index = blockEnd + 1;
        lastLogical = undefined;

        // Follow chained `else if` and trailing `else` at the same nesting level.
        while (index < end && tokens[index]?.value === "else") {
          const isElseIf = tokens[index + 1]?.value === "if";
          const headerStart = isElseIf ? index + 2 : index + 1;
          cognitive += 1;
          if (isElseIf) cyclomatic += 1;

          const branchHeader = findControlHeaderEnd(tokens, headerStart, end, false);
          if (branchHeader === undefined) {
            index = headerStart;
            break;
          }

          if (isElseIf) walkRange(headerStart, branchHeader.index, nesting);

          const branchEnd = findMatchingDelimiter(tokens, branchHeader.index, "{", "}");
          walkRange(branchHeader.index + 1, branchEnd, nesting + 1);
          index = branchEnd + 1;
          if (!isElseIf) break;
        }

        continue;
      }

      // `let ... else { ... }` introduces a divergence branch without an `if`.
      if (token.type === "word" && value === "else") {
        cyclomatic += 1;
        cognitive += 1;
        const elseHeader = findControlHeaderEnd(tokens, index + 1, end, false);
        if (elseHeader !== undefined) {
          const elseEnd = findMatchingDelimiter(tokens, elseHeader.index, "{", "}");
          walkRange(elseHeader.index + 1, elseEnd, nesting + 1);
          index = elseEnd + 1;
          lastLogical = undefined;
          continue;
        }
      }

      if (token.type === "word" && (value === "for" || value === "while" || value === "loop")) {
        cyclomatic += 1;
        cognitive += 1 + nesting;
        const headerEnd = findControlHeaderEnd(tokens, index + 1, end, false);
        if (headerEnd === undefined) {
          index += 1;
          continue;
        }

        walkRange(index + 1, headerEnd.index, nesting);
        const blockEnd = findMatchingDelimiter(tokens, headerEnd.index, "{", "}");
        walkRange(headerEnd.index + 1, blockEnd, nesting + 1);
        index = blockEnd + 1;
        lastLogical = undefined;
        continue;
      }

      if (token.type !== "word" || value !== "match") {
        index += 1;
        continue;
      }

      cognitive += 1 + nesting;
      const headerEnd = findControlHeaderEnd(tokens, index + 1, end, false);
      if (headerEnd === undefined) {
        index += 1;
        continue;
      }

      walkRange(index + 1, headerEnd.index, nesting);
      const blockEnd = findMatchingDelimiter(tokens, headerEnd.index, "{", "}");
      const branches = countMatchBranches(tokens, headerEnd.index, blockEnd);
      cyclomatic += Math.max(0, branches - 1);
      walkRange(headerEnd.index + 1, blockEnd, nesting + 1);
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

/** External `mod name;` declaration discovered in a Rust source file. */
export type RustSubmodule = {
  name: string;
  moduleStack: string[];
  explicitPath?: string;
  isTest: boolean;
};

/** Result of measuring all Rust source files in a repository folder. */
export type RustMetrics = {
  fileCounts: Map<Segment, number>;
  lineCounts: Map<Segment, number>;
  commentLineCounts: Map<Segment, number>;
  measurements: FunctionMeasurement[];
  tests: {
    lineRanges: Map<string, LineRange[]>;
    onlyFiles: Set<string>;
  };
};

/** Result of measuring one Rust source file, including external `mod name;` declarations. */
export type RustFileMeasurements = {
  measurements: FunctionMeasurement[];
  submodules: RustSubmodule[];
  shipped: {
    lines: number;
    comments: number;
  };
  tests: {
    lineRanges: LineRange[];
    lines: number;
    comments: number;
  };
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
  const submodules: RustSubmodule[] = [];
  const testLineRanges: LineRange[] = [];

  const scanScope = (
    start: number,
    end: number,
    isInTestScope: boolean,
    moduleStack: readonly string[],
  ): void => {
    let index = start;
    let isNextItemTest = false;
    let nextPathAttribute: string | undefined;

    while (index < end) {
      const token = tokens[index];
      if (token === undefined) break;

      // Outer attribute `#[...]` applies to the next item.
      if (token.value === "#" && tokens[index + 1]?.value === "[") {
        const closeBracket = findMatchingDelimiter(tokens, index + 1, "[", "]");
        if (isTestAttributeContent(tokens, index + 2, closeBracket)) isNextItemTest = true;

        const pathValue = readPathAttributeContent(tokens, index + 2, closeBracket);
        if (pathValue !== undefined) nextPathAttribute = pathValue;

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
        const explicitPath = nextPathAttribute;
        isNextItemTest = false;
        nextPathAttribute = undefined;

        if (afterName === ";" && moduleName !== undefined) {
          const entry: RustSubmodule = {
            name: moduleName,
            moduleStack: [...moduleStack],
            isTest: isModuleTest,
          };
          if (explicitPath !== undefined) entry.explicitPath = explicitPath;

          submodules.push(entry);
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

          const nextStack = moduleName === undefined ? moduleStack : [...moduleStack, moduleName];
          scanScope(index + 3, closeBrace, isModuleTest, nextStack);
          index = closeBrace + 1;
          continue;
        }
      }

      if (token.type === "word" && token.value === "fn") {
        const bodyStart = findFunctionBodyStart(tokens, index);
        const isFunctionTest = isInTestScope || isNextItemTest;
        isNextItemTest = false;
        nextPathAttribute = undefined;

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
          scanScope(bodyStart + 1, bodyEnd, isFunctionTest, moduleStack);
          index = bodyEnd + 1;
          continue;
        }
      }

      // Qualifiers before `fn` or `mod` keep `isNextItemTest` and `nextPathAttribute` alive.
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
        if (token.value === ";") {
          isNextItemTest = false;
          nextPathAttribute = undefined;
        }

        index += 1;
        continue;
      }

      const closeBrace = findMatchingDelimiter(tokens, index, "{", "}");
      const isBlockTest = isInTestScope || isNextItemTest;
      isNextItemTest = false;
      nextPathAttribute = undefined;
      if (isBlockTest && !isInTestScope) {
        testLineRanges.push({
          start: token.line,
          end: tokens[closeBrace]?.endLine ?? token.line,
        });
      }

      scanScope(index + 1, closeBrace, isBlockTest, moduleStack);
      index = closeBrace + 1;
    }
  };

  scanScope(0, tokens.length, isFileTest, []);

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
    submodules,
    shipped: {
      lines: shippedLines,
      comments: shippedCommentLines,
    },
    tests: {
      lineRanges: testLineRanges,
      lines: testLines,
      comments: testCommentLines,
    },
  };
}

/** Resolves the repository-relative path of a Rust submodule declared inside `parentPath`. */
export function resolveSubmodulePath(
  parentPath: string,
  submodule: RustSubmodule,
  knownFiles?: ReadonlySet<string>,
): string {
  const parentDirectory = dirname(parentPath);
  const fileName = parentPath.slice(parentDirectory.length + 1);
  const isModuleRoot = fileName === "lib.rs" || fileName === "main.rs" || fileName === "mod.rs";
  const baseDirectory = isModuleRoot
    ? parentDirectory
    : `${parentDirectory}/${fileName.replace(/\.rs$/u, "")}`;
  const scopedDirectory =
    submodule.moduleStack.length === 0
      ? baseDirectory
      : `${baseDirectory}/${submodule.moduleStack.join("/")}`;

  if (submodule.explicitPath !== undefined) {
    return join(scopedDirectory, submodule.explicitPath).replaceAll("\\", "/");
  }

  const directFile = `${scopedDirectory}/${submodule.name}.rs`;
  if (knownFiles !== undefined && !knownFiles.has(directFile)) {
    const directoryModule = `${scopedDirectory}/${submodule.name}/mod.rs`;
    if (knownFiles.has(directoryModule)) return directoryModule;
  }

  return directFile;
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
  const knownFiles = new Set<string>(rustFiles);
  for (const filePath of rustFiles) {
    sources.set(filePath, readFileSync(join(folder, filePath), "utf8"));
  }

  // First pass: discover external `#[cfg(test)] mod name;` declarations (including inside inline
  // modules, with `#[path = "..."]`, and transitively inside resolved test-only modules).
  const submodulesByFile = new Map<string, RustSubmodule[]>();
  const testOnlyFiles = new Set<string>();
  for (const [filePath, source] of sources) {
    const isTestByName = isRustTestFile(filePath);
    if (isTestByName) testOnlyFiles.add(filePath);

    const initial = measureRustSource(source, filePath, isTestByName);
    submodulesByFile.set(filePath, initial.submodules);
  }

  let hasNewTestFile = true;
  while (hasNewTestFile) {
    hasNewTestFile = false;
    for (const [filePath, submodules] of submodulesByFile) {
      const isParentTest = testOnlyFiles.has(filePath);
      for (const submodule of submodules) {
        if (!isParentTest && !submodule.isTest) continue;

        const target = resolveSubmodulePath(filePath, submodule, knownFiles);
        if (!testOnlyFiles.has(target)) {
          testOnlyFiles.add(target);
          hasNewTestFile = true;
        }
      }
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
    if (result.tests.lineRanges.length > 0) testLineRanges.set(filePath, result.tests.lineRanges);

    if (result.shipped.lines > 0) {
      lineCounts.set("rust-crates", (lineCounts.get("rust-crates") ?? 0) + result.shipped.lines);
    }

    if (result.tests.lines > 0) {
      lineCounts.set("rust-tests", (lineCounts.get("rust-tests") ?? 0) + result.tests.lines);
    }

    if (result.shipped.comments > 0) {
      commentLineCounts.set(
        "rust-crates",
        (commentLineCounts.get("rust-crates") ?? 0) + result.shipped.comments,
      );
    }

    if (result.tests.comments > 0) {
      commentLineCounts.set(
        "rust-tests",
        (commentLineCounts.get("rust-tests") ?? 0) + result.tests.comments,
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

  return {
    fileCounts,
    lineCounts,
    commentLineCounts,
    measurements,
    tests: {
      lineRanges: testLineRanges,
      onlyFiles: testOnlyFiles,
    },
  };
}
