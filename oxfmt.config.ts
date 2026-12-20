import configuration from "@claas.dev/configuration/oxfmt";
import { defineConfig } from "oxfmt";

// The shared settings from @claas.dev/configuration, plus the files that aren't ours to format:
// generated migrations and shapes, the prototype, and the installed agent skill.
export default defineConfig({
  ...configuration,
  ignorePatterns: [
    ...configuration.ignorePatterns,
    "drizzle/**",
    "docs/design/m3-shapes.css",
    "prototype/**",
    ".agents/**",
    "skills-lock.json",
  ],
});
