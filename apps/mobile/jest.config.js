/** @type {import('jest').Config} */
module.exports = {
  preset: "jest-expo",
  roots: ["<rootDir>/test"],
  // *.test.mjs are plain node:test suites: `pnpm test` runs them under `node --test` before Jest.
  testPathIgnorePatterns: ["/node_modules/", "/test/support/", "/test/setup.ts", "\\.test\\.mjs$"],
  setupFilesAfterEnv: ["<rootDir>/test/setup.ts"],
};
