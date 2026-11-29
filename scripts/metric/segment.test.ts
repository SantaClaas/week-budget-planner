import { describe, expect, it } from "vitest";

import { findTypeScriptSegment, isRustSourceFile, isRustTestFile } from "./segment.ts";

describe("segment classification", () => {
  it("classifies shipped app code separately from tests and tooling", () => {
    expect(findTypeScriptSegment("src/plan/week.ts")).toBe("app");
    expect(findTypeScriptSegment("src/App.tsx")).toBe("app");
    expect(findTypeScriptSegment("public/service-worker.js")).toBe("app");

    expect(findTypeScriptSegment("scripts/build-metrics.ts")).toBe("tooling");
    expect(findTypeScriptSegment("oxlint-plugins/no-else.ts")).toBe("tooling");
    expect(findTypeScriptSegment("vite-plugins/app-version.ts")).toBe("tooling");
    expect(findTypeScriptSegment("vite.config.ts")).toBe("tooling");
    expect(findTypeScriptSegment("stryker.config.mjs")).toBe("tooling");
    expect(findTypeScriptSegment("vitest.setup.ts")).toBe("tooling");

    expect(findTypeScriptSegment("src/plan/week.test.ts")).toBe("typescript-tests");
    expect(findTypeScriptSegment("src/App.test.tsx")).toBe("typescript-tests");
    expect(findTypeScriptSegment("scripts/check-links.test.ts")).toBe("typescript-tests");
    expect(findTypeScriptSegment("oxlint-plugins/no-else.test.ts")).toBe("typescript-tests");
    expect(findTypeScriptSegment("vite-plugins/app-version.test.ts")).toBe("typescript-tests");
    expect(findTypeScriptSegment("e2e/week.spec.ts")).toBe("typescript-tests");
  });

  it("ignores declaration files, generated output and archived prototype code", () => {
    expect(findTypeScriptSegment("src/vite-env.d.ts")).toBeUndefined();
    expect(findTypeScriptSegment("prototype/week-budget-planner.html")).toBeUndefined();
    expect(findTypeScriptSegment("dist/index.js")).toBeUndefined();
    expect(findTypeScriptSegment("docs/METRICS.md")).toBeUndefined();
    expect(findTypeScriptSegment("scripts/material-shapes/Main.kt")).toBeUndefined();
  });

  it("identifies Rust workspace files and test-only Rust paths", () => {
    expect(isRustSourceFile("crates/server/src/main.rs")).toBe(true);
    expect(isRustSourceFile("crates/transport/src/lib.rs")).toBe(true);
    expect(isRustSourceFile("src/main.rs")).toBe(false);

    expect(isRustTestFile("crates/server/src/relay/transport_test.rs")).toBe(true);
    expect(isRustTestFile("crates/server/tests/integration.rs")).toBe(true);
    expect(isRustTestFile("crates/server/src/relay.rs")).toBe(false);
  });
});
