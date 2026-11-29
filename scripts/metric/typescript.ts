// Measures function length, cyclomatic complexity and cognitive complexity across TypeScript, TSX
// and JavaScript files using TypeScript 7's own AST and scanner.
//
// Files are opened through the repository's tsconfig references (the same API scripts/check-must-use.ts
// uses), so every app, tooling, worker and test file is parsed with its real syntax settings.

import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  SyntaxKind,
  computeLineStarts,
  getLeadingCommentRanges,
  getTrailingCommentRanges,
  skipTrivia,
  type ArrowFunction,
  type BinaryExpression,
  type ConstructorDeclaration,
  type FunctionDeclaration,
  type FunctionExpression,
  type GetAccessorDeclaration,
  type MethodDeclaration,
  type Node,
  type SetAccessorDeclaration,
  type SourceFile,
} from "typescript/unstable/ast";
import {
  isArrowFunction,
  isBinaryExpression,
  isBlock,
  isBreakStatement,
  isCallExpression,
  isCaseClause,
  isCatchClause,
  isConditionalExpression,
  isConstructorDeclaration,
  isContinueStatement,
  isDoStatement,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isIfStatement,
  isMethodDeclaration,
  isParenthesizedExpression,
  isPropertyAssignment,
  isSetAccessorDeclaration,
  isSwitchStatement,
  isVariableDeclaration,
  isWhileStatement,
} from "typescript/unstable/ast/is";
import { API } from "typescript/unstable/sync";

import { findTypeScriptSegment, type Segment } from "./segment.ts";
import type { FunctionMeasurement } from "./statistics.ts";

type FunctionNode =
  | ArrowFunction
  | ConstructorDeclaration
  | FunctionDeclaration
  | FunctionExpression
  | GetAccessorDeclaration
  | MethodDeclaration
  | SetAccessorDeclaration;

type LogicalOperator =
  | SyntaxKind.AmpersandAmpersandToken
  | SyntaxKind.BarBarToken
  | SyntaxKind.QuestionQuestionToken;

/** Result of measuring all TypeScript and JavaScript files in a repository folder. */
export type TypeScriptMetrics = {
  fileCounts: Map<Segment, number>;
  lineCounts: Map<Segment, number>;
  commentLineCounts: Map<Segment, number>;
  measurements: FunctionMeasurement[];
};

const isLogicalOperator = (operator: SyntaxKind): operator is LogicalOperator =>
  operator === SyntaxKind.AmpersandAmpersandToken ||
  operator === SyntaxKind.BarBarToken ||
  operator === SyntaxKind.QuestionQuestionToken;

const isFunctionNode = (node: Node): node is FunctionNode =>
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isArrowFunction(node) ||
  isMethodDeclaration(node) ||
  isGetAccessorDeclaration(node) ||
  isSetAccessorDeclaration(node) ||
  isConstructorDeclaration(node);

/**
 * Reads the project configs to open from a folder's root tsconfig.json. Returns an empty list on
 * early commits before TypeScript was set up, and falls back to the root tsconfig itself when it
 * has no `references`.
 */
function readConfigs(folder: string): string[] {
  const rootConfig = join(folder, "tsconfig.json");
  if (!existsSync(rootConfig)) return [];

  const parsed: unknown = JSON.parse(readFileSync(rootConfig, "utf8"));
  const references =
    typeof parsed === "object" && parsed !== null && "references" in parsed
      ? parsed.references
      : undefined;
  if (!Array.isArray(references)) return [rootConfig];

  return references.map((reference: unknown) => {
    if (typeof reference !== "object" || reference === null || !("path" in reference)) {
      throw new Error("A reference in tsconfig.json has no path.");
    }

    return join(folder, String(reference.path));
  });
}

/** 1-based line number for a character offset, using precomputed line starts. */
function findLineNumber(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((lineStarts[middle] ?? 0) <= offset) {
      low = middle;
      continue;
    }

    high = middle - 1;
  }

  return low + 1;
}

/**
 * Builds per-line boolean arrays (0-indexed) marking lines that contain non-comment code and lines
 * that contain non-blank comment text. Comment ranges come from the parsed AST's trivia positions,
 * so strings, template literals and regular expressions are never mistaken for comments.
 */
function buildLineMasks(sourceFile: SourceFile): {
  codeLines: boolean[];
  commentLines: boolean[];
} {
  const text = sourceFile.text;
  const codeCharacters = text.split("");
  const commentCharacters: string[] = [];
  for (const character of codeCharacters) {
    commentCharacters.push(character === "\n" ? "\n" : " ");
  }

  const markCommentRange = (start: number, end: number): void => {
    for (let index = start; index < end; index += 1) {
      if (codeCharacters[index] !== "\n") {
        codeCharacters[index] = " ";
        commentCharacters[index] = text[index] ?? " ";
      }
    }
  };
  const checkedPositions = new Set<number>();
  const scanTriviaAt = (position: number): void => {
    if (position < 0 || position > text.length || checkedPositions.has(position)) return;

    checkedPositions.add(position);
    for (const comment of getLeadingCommentRanges(text, position) ?? []) {
      markCommentRange(comment.pos, comment.end);
    }

    for (const comment of getTrailingCommentRanges(text, position) ?? []) {
      markCommentRange(comment.pos, comment.end);
    }
  };

  const visit = (node: Node): void => {
    scanTriviaAt(node.pos);
    scanTriviaAt(node.end);
    if (isBlock(node)) {
      const openBrace = text.indexOf("{", skipTrivia(text, node.pos));
      if (openBrace !== -1 && openBrace < node.end) scanTriviaAt(openBrace + 1);
    }

    node.forEachChild(visit);
  };
  visit(sourceFile);

  return {
    codeLines: codeCharacters
      .join("")
      .split("\n")
      .map((line) => line.trim() !== ""),
    commentLines: commentCharacters
      .join("")
      .split("\n")
      .map((line) => line.trim() !== ""),
  };
}

/** Counts marked lines in an inclusive 1-based line range. */
function countLinesInRange(mask: readonly boolean[], firstLine: number, lastLine: number): number {
  let count = 0;
  for (let line = firstLine; line <= lastLine; line += 1) {
    if (mask[line - 1] === true) count += 1;
  }

  return count;
}

/** Whether a call expression is a test suite grouping call (`describe` or `test.describe`). */
function isTestSuiteCall(parent: Node): boolean {
  if (!isCallExpression(parent)) return false;

  const callee = parent.expression;
  if (isIdentifier(callee)) return callee.text === "describe";

  const text = callee.getText();
  return text === "test.describe" || text.endsWith(".describe");
}

/**
 * Whether a function AST node should be measured as a standalone function.
 *
 * Named declarations, methods, accessors, constructors, functions bound to a variable or property,
 * and block-bodied callbacks are measured. Test-suite `describe(...)` wrappers and anonymous
 * single-expression callbacks (such as `.map((item) => item.id)`) are not counted as standalone
 * functions; inline expression callbacks roll their branches into their enclosing function.
 */
function isMeasuredFunction(node: FunctionNode, parent: Node | undefined): boolean {
  if (node.body === undefined) return false;

  if (!isArrowFunction(node) && !isFunctionExpression(node)) return true;

  if (parent !== undefined && isTestSuiteCall(parent)) return false;

  if (parent !== undefined && (isVariableDeclaration(parent) || isPropertyAssignment(parent))) {
    return true;
  }

  return isBlock(node.body);
}

/** Derives a human-readable name for a measured function node. */
function readFunctionName(node: FunctionNode, parent: Node | undefined): string {
  if (isConstructorDeclaration(node)) return "constructor";

  if (!isArrowFunction(node) && node.name !== undefined) return node.name.getText();

  if (parent !== undefined && isVariableDeclaration(parent) && isIdentifier(parent.name)) {
    return parent.name.text;
  }

  if (parent !== undefined && isPropertyAssignment(parent)) return parent.name.getText();

  return "<anonymous>";
}

/** Unwraps parentheses around an expression so chained logical operators stay grouped. */
function unwrapParentheses(node: Node): Node {
  if (isParenthesizedExpression(node)) return unwrapParentheses(node.expression);

  return node;
}

/**
 * Counts cognitive-complexity increments for a binary logical expression chain (`&&`, `||`, `??`).
 * Each uninterrupted sequence of the same operator counts +1; switching operators adds another +1.
 */
function countLogicalSequence(node: BinaryExpression): number {
  const operators: LogicalOperator[] = [];
  const collect = (current: Node): void => {
    const unwrapped = unwrapParentheses(current);
    if (isBinaryExpression(unwrapped) && isLogicalOperator(unwrapped.operatorToken.kind)) {
      collect(unwrapped.left);
      operators.push(unwrapped.operatorToken.kind);
      collect(unwrapped.right);
    }
  };
  collect(node);

  let transitions = 0;
  let previous: LogicalOperator | undefined;
  for (const operator of operators) {
    if (operator !== previous) {
      transitions += 1;
      previous = operator;
    }
  }

  return transitions;
}

/** Measures cyclomatic and cognitive complexity of one function's body. */
function measureComplexity(body: Node): { cyclomatic: number; cognitive: number } {
  let cyclomatic = 1;
  let cognitive = 0;

  const visit = (
    node: Node,
    parent: Node | undefined,
    nesting: number,
    isInsideLogical: boolean,
    isElseIf = false,
  ): void => {
    if (isFunctionNode(node)) {
      if (isMeasuredFunction(node, parent)) return;

      node.forEachChild((child) => {
        visit(child, node, nesting + 1, false);
      });
      return;
    }

    if (isIfStatement(node)) {
      cyclomatic += 1;
      cognitive += isElseIf ? 1 : 1 + nesting;
      visit(node.expression, node, nesting, false);
      visit(node.thenStatement, node, nesting + 1, false);
      if (node.elseStatement === undefined) return;

      if (isIfStatement(node.elseStatement)) {
        visit(node.elseStatement, node, nesting, false, true);
        return;
      }

      cognitive += 1;
      visit(node.elseStatement, node, nesting + 1, false);
      return;
    }

    if (isSwitchStatement(node)) {
      cognitive += 1 + nesting;
      visit(node.expression, node, nesting, false);
      visit(node.caseBlock, node, nesting + 1, false);
      return;
    }

    if (isCaseClause(node)) {
      cyclomatic += 1;
      node.forEachChild((child) => {
        visit(child, node, nesting, false);
      });
      return;
    }

    if (
      isForStatement(node) ||
      isForInStatement(node) ||
      isForOfStatement(node) ||
      isWhileStatement(node) ||
      isDoStatement(node) ||
      isCatchClause(node)
    ) {
      cyclomatic += 1;
      cognitive += 1 + nesting;
      node.forEachChild((child) => {
        visit(child, node, nesting + 1, false);
      });
      return;
    }

    if (isConditionalExpression(node)) {
      cyclomatic += 1;
      cognitive += 1 + nesting;
      visit(node.condition, node, nesting, false);
      visit(node.whenTrue, node, nesting + 1, false);
      visit(node.whenFalse, node, nesting + 1, false);
      return;
    }

    if (isBinaryExpression(node) && isLogicalOperator(node.operatorToken.kind)) {
      cyclomatic += 1;
      if (!isInsideLogical) cognitive += countLogicalSequence(node);

      visit(node.left, node, nesting, true);
      visit(node.right, node, nesting, true);
      return;
    }

    if ((isBreakStatement(node) || isContinueStatement(node)) && node.label !== undefined) {
      cognitive += 1;
      return;
    }

    node.forEachChild((child) => {
      visit(child, node, nesting, false);
    });
  };

  visit(body, undefined, 0, false);
  return { cyclomatic, cognitive };
}

/** Measures every qualifying function and counts code/comment lines inside one TS/TSX/JS file. */
function measureSourceFile(
  sourceFile: SourceFile,
  filePath: string,
  segment: Segment,
): { lines: number; comments: number; measurements: FunctionMeasurement[] } {
  const text = sourceFile.text;
  const lineStarts = computeLineStarts(text);
  const { codeLines, commentLines } = buildLineMasks(sourceFile);
  const fileLines = countLinesInRange(codeLines, 1, codeLines.length);
  const fileComments = countLinesInRange(commentLines, 1, commentLines.length);
  const measurements: FunctionMeasurement[] = [];

  const visit = (node: Node, parent?: Node): void => {
    if (isFunctionNode(node) && node.body !== undefined && isMeasuredFunction(node, parent)) {
      const start = skipTrivia(text, node.pos);
      const line = findLineNumber(lineStarts, start);
      const lastLine = findLineNumber(lineStarts, Math.max(start, node.end - 1));
      const lines = countLinesInRange(codeLines, line, lastLine);
      const complexity = measureComplexity(node.body);
      measurements.push({
        name: readFunctionName(node, parent),
        file: filePath,
        line,
        segment,
        lines,
        cyclomatic: complexity.cyclomatic,
        cognitive: complexity.cognitive,
      });
    }

    node.forEachChild((child) => {
      visit(child, node);
    });
  };

  visit(sourceFile);
  return { lines: fileLines, comments: fileComments, measurements };
}

/** Measures all TypeScript, TSX and JavaScript files in the repository folder's tsconfig projects. */
export function measureTypeScript(folder: string): TypeScriptMetrics {
  const fileCounts = new Map<Segment, number>();
  const lineCounts = new Map<Segment, number>();
  const commentLineCounts = new Map<Segment, number>();
  const measurements: FunctionMeasurement[] = [];
  const configs = readConfigs(folder);
  if (configs.length === 0) return { fileCounts, lineCounts, commentLineCounts, measurements };

  using resources = new DisposableStack();
  const api = resources.adopt(new API({ cwd: folder }), (opened) => {
    opened.close();
  });
  const snapshot = api.updateSnapshot({ openProjects: configs });
  const seen = new Set<string>();

  for (const config of configs) {
    const project = snapshot.getProject(config);
    if (!project) throw new Error(`TypeScript couldn't open ${relative(folder, config)}.`);

    for (const name of project.program.getSourceFileNames()) {
      if (name.includes("/node_modules/") || seen.has(name)) continue;

      seen.add(name);
      const relativePath = relative(folder, name).replaceAll("\\", "/");
      const segment = findTypeScriptSegment(relativePath);
      if (segment === undefined) continue;

      const sourceFile = project.program.getSourceFile(name);
      if (sourceFile === undefined) continue;

      const measured = measureSourceFile(sourceFile, relativePath, segment);
      fileCounts.set(segment, (fileCounts.get(segment) ?? 0) + 1);
      lineCounts.set(segment, (lineCounts.get(segment) ?? 0) + measured.lines);
      commentLineCounts.set(segment, (commentLineCounts.get(segment) ?? 0) + measured.comments);
      measurements.push(...measured.measurements);
    }
  }

  return { fileCounts, lineCounts, commentLineCounts, measurements };
}
