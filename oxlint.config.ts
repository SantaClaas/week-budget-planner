import configuration from "@claas.dev/configuration/oxlint";
import { defineConfig } from "oxlint";

// The shared settings from @claas.dev/configuration: strict on purpose, with the `claas.dev/`
// rules (see Formatting and linting in docs/guidelines/typescript.md). Where a rule doesn't apply
// to one line, disable it there with a reason after "--"; `claas.dev/require-reason` checks that.
// This file adds what's particular to the planner, and anything set here wins.
export default defineConfig({
  extends: [configuration],
  rules: {
    // It's about window.postMessage. Every postMessage here is a BroadcastChannel's, which has no
    // target origin: a channel only ever reaches the same origin.
    "unicorn/require-post-message-target-origin": "off",
  },
  env: {
    browser: true,
  },
  ignorePatterns: ["dist/**", "drizzle/**", "prototype/**", ".agents/**"],
  overrides: [
    {
      files: ["scripts/**", "*.config.ts", "vite-plugins/**", "e2e/**"],
      env: { node: true },
      rules: {
        // The build scripts work through files one at a time on purpose: downloads stay polite,
        // and the output is the same on every run.
        "no-await-in-loop": "off",
      },
    },
    {
      files: ["public/service-worker.js"],
      env: { serviceworker: true },
    },
  ],
});
