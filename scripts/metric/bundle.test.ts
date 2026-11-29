import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { measureBundleDirectory, parseInitialAssetPaths } from "./bundle.ts";

const folder = mkdtempSync(join(tmpdir(), "metric-bundle-test-"));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("bundle size metrics", () => {
  it("extracts initial startup assets from built index.html", () => {
    const html = `<!doctype html>
<html lang="en" data-base="/week-budget-planner/">
  <head>
    <link rel="preload" href="/week-budget-planner/assets/font-abc.woff2" as="font" />
    <link rel="icon" href="/week-budget-planner/favicon.ico" />
    <script type="module" src="/week-budget-planner/assets/index-123.js"></script>
    <link rel="modulepreload" href="/week-budget-planner/assets/shared-456.js" />
    <link rel="stylesheet" href="/week-budget-planner/assets/index-789.css" />
  </head>
</html>`;

    expect(parseInitialAssetPaths(html)).toEqual([
      "assets/font-abc.woff2",
      "assets/index-123.js",
      "assets/index-789.css",
      "assets/shared-456.js",
    ]);
  });

  it("measures uncompressed and gzipped sizes by category, excluding 404.html and _headers", () => {
    mkdirSync(join(folder, "assets"), { recursive: true });
    const html = `<!doctype html>
<html lang="en">
  <head>
    <script type="module" src="/week-budget-planner/assets/index.js"></script>
    <link rel="stylesheet" href="/week-budget-planner/assets/index.css" />
  </head>
</html>`;
    const entryJs = "export const hello = () => 'hello world '.repeat(20);\n".repeat(10);
    const lazyJs = "export const lazy = () => 42;\n".repeat(20);
    const stylesheet = "body { color: black; background: white; }\n".repeat(15);
    // Tiny incompressible font payload to verify compressed size never exceeds raw bytes.
    const fontBytes = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x01, 0x02, 0x03, 0x04]);
    const wasmBytes = Buffer.alloc(4096, 0x41);

    writeFileSync(join(folder, "index.html"), html);
    writeFileSync(join(folder, "404.html"), html);
    writeFileSync(join(folder, "_headers"), "/*\n  X-Content-Type-Options: nosniff\n");
    writeFileSync(join(folder, "assets/index.js"), entryJs);
    writeFileSync(join(folder, "assets/lazy.js"), lazyJs);
    writeFileSync(join(folder, "assets/index.css"), stylesheet);
    writeFileSync(join(folder, "assets/font.woff2"), fontBytes);
    writeFileSync(join(folder, "assets/engine.wasm"), wasmBytes);

    const measured = measureBundleDirectory(folder);
    expect(measured.javascript.raw).toBe(Buffer.byteLength(entryJs) + Buffer.byteLength(lazyJs));
    expect(measured.css.raw).toBe(Buffer.byteLength(stylesheet));
    expect(measured.fonts.raw).toBe(fontBytes.byteLength);
    expect(measured.fonts.gzip).toBe(fontBytes.byteLength);
    expect(measured.wasm.raw).toBe(wasmBytes.byteLength);
    expect(measured.wasm.gzip).toBeLessThan(wasmBytes.byteLength);
    expect(measured.initial.raw).toBe(
      Buffer.byteLength(html) + Buffer.byteLength(entryJs) + Buffer.byteLength(stylesheet),
    );
    expect(measured.app.raw).toBe(
      Buffer.byteLength(html) + measured.javascript.raw + measured.css.raw + measured.fonts.raw,
    );
    expect(measured.total.raw).toBe(measured.app.raw + measured.wasm.raw);
    expect(measured.total.gzip).toBe(measured.app.gzip + measured.wasm.gzip);
  });
});
