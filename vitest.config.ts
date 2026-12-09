import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

const packageAliases = readdirSync(resolve(root, "packages")).map((name) => ({
  find: `@lumi/${name}`,
  replacement: resolve(root, "packages", name, "src"),
}));

export default defineConfig({
  test: {
    include: [
      "tests/**/*.test.ts",
      "packages/*/tests/**/*.test.ts",
      "modules/**/tests/**/*.test.ts",
      "apps/*/tests/**/*.test.ts",
    ],
    exclude: ["data/repos/**/tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "cobertura"],
      include: ["src/**", "packages/*/src/**", "modules/**/*.ts"],
      exclude: ["data/repos/**", "**/*.d.ts", "**/generated/**"],
      thresholds: {
        statements: 40,
        branches: 31,
        functions: 46,
        lines: 41,
      },
    },
  },
  resolve: {
    alias: [
      { find: "@lumi/admin", replacement: resolve(root, "src/admin") },
      ...packageAliases,
    ],
  },
});
