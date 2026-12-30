// Offline only. Copy first, then verify the exact bytes that will be handed to the release owner.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");

const [source, approved, version, code, destination] = process.argv.slice(2);
assert.match(approved, /^[a-f0-9]{64}$/);
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert.match(code, /^[1-9]\d*$/);
const cert = "2e22983c09ec37fb96a75a045c334647538992a46eabc3223571b41862e394f1";
const name = "kitty-mobile-v" + version + ".apk";
const target = path.resolve(destination);
const run = (...args) => execFileSync(args[0], args.slice(1), { encoding: "utf8", maxBuffer: 16000000 });
assert(!fs.existsSync(target), "Choose a new staging directory");
const temp = fs.mkdtempSync(path.join(path.dirname(target), ".kitty-check-"));
try {
  const apk = path.join(temp, name);
  fs.copyFileSync(source, apk, fs.constants.COPYFILE_EXCL);
  const digest = crypto.createHash("sha256").update(fs.readFileSync(apk)).digest("hex");
  assert.equal(digest, approved, "Wrong file or unapproved digest");
  const tools = process.env.ANDROID_BUILD_TOOLS;
  assert(tools, "Set ANDROID_BUILD_TOOLS to the Android SDK build-tools version directory");
  const aapt = path.join(tools, "aapt");
  const info = run(aapt, "dump", "badging", apk);
  assert(info.startsWith("package: name='za.kitty.app' versionCode='" + code + "' versionName='" + version + "'"));
  assert(!info.includes("application-debuggable"));
  for (const abi of ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"]) assert(info.includes("'" + abi + "'"));
  const manifest = run(aapt, "dump", "xmltree", apk, "AndroidManifest.xml");
  assert(manifest.includes("za.kitty.push.KittyMessagingService"));
  assert(!manifest.includes("ExpoFirebaseMessagingService"));
  assert(run(aapt, "dump", "resources", apk).includes("string/google_app_id"));
  run(path.join(tools, "zipalign"), "-c", "-P", "16", "4", apk);
  const signature = run("java", "-jar", path.join(tools, "lib", "apksigner.jar"), "verify", "--verbose", "--print-certs", apk);
  assert(/^Number of signers: 1$/m.test(signature));
  assert(signature.split(/\r?\n/).includes("Signer #1 certificate SHA-256 digest: " + cert));
  fs.writeFileSync(apk + ".sha256", digest + "  " + name + "\n", { flag: "wx" });
  fs.renameSync(temp, target);
  console.log("Verified", name, digest);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
