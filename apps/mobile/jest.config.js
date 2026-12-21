/** @type {import('jest').Config} */
module.exports = {
  preset: "jest-expo",
  // A linked pnpm install can point at a different checkout. Always exercise this tree's sources.
  moduleNameMapper: {
    "^@kitty/(core|money|api-client)$": "<rootDir>/../../packages/$1/src/index.ts",
    "^@kitty/core/art$": "<rootDir>/../../packages/core/src/art/index.ts",
  },
  // Babel emits runtime helpers from test files. pnpm hoists these under its virtual store.
  modulePaths: ["<rootDir>/../../node_modules/.pnpm/node_modules"],
  roots: ["<rootDir>/test"],
  // *.test.mjs are plain node:test suites: `pnpm test` runs them under `node --test` before Jest.
  testPathIgnorePatterns: ["/node_modules/", "/test/support/", "/test/setup.ts", "\\.test\\.mjs$"],
  setupFilesAfterEnv: ["<rootDir>/test/setup.ts"],
};
