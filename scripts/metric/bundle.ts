// Measures production bundle sizes (uncompressed and gzipped) by running a Vite build into a
// temporary directory and classifying every shipped asset by category and startup tier.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { gzipSync } from "node:zlib";

import type { BundleMetrics, ByteSize } from "./statistics.ts";

const IGNORED_FILES = new Set(["404.html", "_headers"]);
const FONT_EXTENSIONS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const JAVASCRIPT_EXTENSIONS = new Set([".js", ".mjs"]);

const createZeroSize = (): ByteSize => ({ raw: 0, gzip: 0 });

function addBytes(target: ByteSize, delta: ByteSize): void {
  target.raw += delta.raw;
  target.gzip += delta.gzip;
}

function readAttribute(tag: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "iu");
  const match = pattern.exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function normalizeAssetPath(rawUrl: string, base: string): string | undefined {
  const withoutQuery = rawUrl.split(/[?#]/u)[0]?.trim() ?? "";
  if (withoutQuery === "" || /^(?:https?:|data:|blob:)/iu.test(withoutQuery)) return undefined;

  let path = withoutQuery;
  if (base !== "" && path.startsWith(base)) path = path.slice(base.length);

  path = path.replace(/^\.\//u, "").replace(/^\/+/u, "");
  return path === "" ? undefined : path;
}

/**
 * Extracts repository-relative paths of initial startup assets referenced by `index.html`:
 * module scripts, stylesheets, `modulepreload` chunks and `preload` resources (such as fonts).
 */
export function parseInitialAssetPaths(html: string): string[] {
  const htmlTag = /<html\b[^>]*>/iu.exec(html)?.[0] ?? "";
  const base = readAttribute(htmlTag, "data-base") ?? "/";
  const paths = new Set<string>();

  for (const match of html.matchAll(/<script\b[^>]*>/giu)) {
    const tag = match[0];
    const source = readAttribute(tag, "src");
    if (source === undefined) continue;

    const normalized = normalizeAssetPath(source, base);
    if (normalized !== undefined) paths.add(normalized);
  }

  for (const match of html.matchAll(/<link\b[^>]*>/giu)) {
    const tag = match[0];
    const relation = readAttribute(tag, "rel")?.toLowerCase();
    if (relation !== "stylesheet" && relation !== "modulepreload" && relation !== "preload") {
      continue;
    }

    const href = readAttribute(tag, "href");
    if (href === undefined) continue;

    const normalized = normalizeAssetPath(href, base);
    if (normalized !== undefined) paths.add(normalized);
  }

  return [...paths].toSorted();
}

function collectFilesRecursively(folder: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const fullPath = join(folder, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursively(fullPath));
      continue;
    }

    if (entry.isFile()) files.push(fullPath);
  }

  return files;
}

function measureFileBytes(filePath: string): ByteSize {
  const content = readFileSync(filePath);
  const raw = content.byteLength;
  const compressed = gzipSync(content, { level: 9 }).byteLength;
  // Already-compressed formats like WOFF2 can grow by a few header bytes under gzip.
  return { raw, gzip: Math.min(raw, compressed) };
}

function resolveBuiltAssetPath(directory: string, candidate: string): string | undefined {
  let current = candidate;
  while (current !== "") {
    if (existsSync(join(directory, current))) return current;

    const slash = current.indexOf("/");
    if (slash === -1) return undefined;

    current = current.slice(slash + 1);
  }

  return undefined;
}

/** Measures all shipped assets in a built Vite output folder, excluding `404.html` and `_headers`. */
export function measureBundleDirectory(directory: string): BundleMetrics {
  const initial = createZeroSize();
  const app = createZeroSize();
  const javascript = createZeroSize();
  const css = createZeroSize();
  const fonts = createZeroSize();
  const wasm = createZeroSize();
  const total = createZeroSize();

  const indexPath = join(directory, "index.html");
  const initialPaths = new Set<string>(["index.html"]);
  if (existsSync(indexPath)) {
    for (const asset of parseInitialAssetPaths(readFileSync(indexPath, "utf8"))) {
      const resolved = resolveBuiltAssetPath(directory, asset);
      if (resolved !== undefined) initialPaths.add(resolved);
    }
  }

  for (const filePath of collectFilesRecursively(directory)) {
    const relativePath = relative(directory, filePath).replaceAll("\\", "/");
    if (IGNORED_FILES.has(relativePath)) continue;

    const bytes = measureFileBytes(filePath);
    addBytes(total, bytes);
    if (initialPaths.has(relativePath)) addBytes(initial, bytes);

    const extension = extname(relativePath).toLowerCase();
    if (extension === ".wasm") {
      addBytes(wasm, bytes);
      continue;
    }

    addBytes(app, bytes);
    if (JAVASCRIPT_EXTENSIONS.has(extension)) {
      addBytes(javascript, bytes);
      continue;
    }

    if (extension === ".css") {
      addBytes(css, bytes);
      continue;
    }

    if (FONT_EXTENSIONS.has(extension)) addBytes(fonts, bytes);
  }

  return { initial, app, javascript, css, fonts, wasm, total };
}

/** Runs a production Vite build into a temporary folder and measures the resulting bundle sizes. */
export function collectBundleMetrics(
  folder: string,
  viteBinary: string,
): BundleMetrics | undefined {
  const hasViteConfig =
    existsSync(join(folder, "vite.config.ts")) || existsSync(join(folder, "vite.config.js"));
  if (!hasViteConfig || !existsSync(join(folder, "index.html"))) return undefined;

  using cleanup = new DisposableStack();
  const outputDirectory = mkdtempSync(join(tmpdir(), "metrics-bundle-"));
  cleanup.defer(() => {
    rmSync(outputDirectory, { recursive: true, force: true });
  });

  execFileSync(
    process.execPath,
    [viteBinary, "build", "--configLoader", "native", "--outDir", outputDirectory, "--emptyOutDir"],
    { cwd: folder, stdio: ["ignore", "pipe", "pipe"] },
  );

  return measureBundleDirectory(outputDirectory);
}
