const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");

test("release staging refuses incorrect or invalid files and preserves existing directories", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kitty-stage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "old.apk");
  const output = path.join(dir, "candidate");
  fs.writeFileSync(source, "old");
  const digest = crypto.createHash("sha256").update("old").digest("hex");
  function reject(hash, version, reason) {
    const result = spawnSync(process.execPath,
      [path.join(__dirname, "stage-release.cjs"), source, hash, version, "2", output],
      { encoding: "utf8", env: { ...process.env, ANDROID_BUILD_TOOLS: "" } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(".kitty-check-")), []);
  }
  reject("0".repeat(64), "0.1.1", /Wrong file/);
  reject(digest, "../0.1.1", /did not match/);
  reject(digest, "0.1.1", /Set ANDROID_BUILD_TOOLS/);
  assert(!fs.existsSync(output));
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, "approved"), "original");
  reject(digest, "0.1.1", /new staging directory/);
  assert.equal(fs.readFileSync(path.join(output, "approved"), "utf8"), "original");
});
