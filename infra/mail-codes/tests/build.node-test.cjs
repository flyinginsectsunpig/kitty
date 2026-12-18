// Offline tests for build.cjs's reuse, invalidation, failure handling and cleanup. Docker, javac and jar are faked, so
// neither Docker nor a JDK is needed. From the repo root: node --test infra/mail-codes/tests/build.node-test.cjs
// (named *.node-test.cjs, not *.test.cjs, so other test runners' default globs leave it alone)
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { build, parseArgs } = require("../build.cjs");

const IMAGE = "quay.io/keycloak/keycloak:26.6";
const ID = `${"c0ffee".repeat(10)}abcd`;
const quiet = { log: () => {}, warn: () => {} };
let jars = 0;

function write(root, file, text) {
  const full = path.join(root, ...file.split("/"));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kitty-mail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "src/main/java/kitty/Mail.java", "class Mail {}");
  write(root, "src/main/resources/META-INF/services/kitty", "kitty.Mail");
  return root;
}

// Records each command and fakes its effect; the one fail(name, args) picks exits non-zero instead.
function tools(fail = () => false) {
  const calls = [];
  const run = (command, args) => {
    const name = path.basename(command);
    calls.push([name, ...args]);
    if (fail(name, args)) throw new Error(`${name} ${args[0]} failed: exit code 1`);
    if (name === "docker" && args[0] === "create") return ID;
    if (name === "docker" && args[0] === "cp") fs.writeFileSync(args[2], "dependency");
    if (name === "jar") fs.writeFileSync(args[args.indexOf("--file") + 1], `jar ${++jars}`);
    return "";
  };
  return { calls, run };
}

const docker = (calls, verb) => calls.filter(([name, command]) => name === "docker" && command === verb);
const jarOf = (root) => fs.readFileSync(path.join(root, "build", "kitty-mail.jar"), "utf8");
const stampOf = (root) => fs.readFileSync(path.join(root, "build", "kitty-mail.jar.sha256"), "utf8");
const contents = (root) => fs.readdirSync(path.join(root, "build")).sort();

test("builds a missing jar from a temporary container of the image and removes only that container", (t) => {
  const root = project(t);
  const { calls, run } = tools();
  assert.equal(build({ args: { image: IMAGE }, root, run, ...quiet }), true);
  assert.deepEqual(calls[0], ["docker", "create", "--label", "kitty.mail-codes.build", IMAGE]);
  assert.equal(docker(calls, "cp").length, 6);
  assert.ok(docker(calls, "cp").every(([, , from]) => from.startsWith(`${ID}:/opt/keycloak/lib/lib/main/`)));
  assert.deepEqual(calls.find(([name]) => name === "javac").slice(1, 3), ["--release", "17"]);
  assert.deepEqual(docker(calls, "rm"), [["docker", "rm", ID]]);
  assert.deepEqual(calls.at(-1), ["docker", "rm", ID]);
  assert.deepEqual(contents(root), ["kitty-mail.jar", "kitty-mail.jar.sha256"]);
});

test("reuses an up-to-date jar without running anything", (t) => {
  const root = project(t);
  build({ args: { image: IMAGE }, root, run: tools().run, ...quiet });
  const before = jarOf(root);
  const { calls, run } = tools();
  assert.equal(build({ args: { image: IMAGE }, root, run, ...quiet }), false);
  assert.deepEqual(calls, []);
  assert.equal(jarOf(root), before);
});

test("rebuilds when a source, a resource or the image changes, or the jar went missing", (t) => {
  const root = project(t);
  const rebuilds = (image) => {
    const { calls, run } = tools();
    build({ args: { image }, root, run, ...quiet });
    return calls.length > 0;
  };
  assert.equal(rebuilds(IMAGE), true, "first build");
  write(root, "src/main/java/kitty/Mail.java", "class Mail { }");
  assert.equal(rebuilds(IMAGE), true, "Java source changed");
  write(root, "src/main/java/kitty/Codes.java", "class Codes {}");
  assert.equal(rebuilds(IMAGE), true, "Java source added");
  write(root, "src/main/resources/META-INF/services/kitty", "kitty.Codes");
  assert.equal(rebuilds(IMAGE), true, "resource changed");
  assert.equal(rebuilds("quay.io/keycloak/keycloak:26.6.4"), true, "image changed");
  assert.equal(rebuilds("quay.io/keycloak/keycloak:26.6.4"), false, "nothing changed");
  fs.rmSync(path.join(root, "build", "kitty-mail.jar"));
  assert.equal(rebuilds("quay.io/keycloak/keycloak:26.6.4"), true, "jar missing, stamp still matching");
});

test("a failed build keeps the last good jar and stamp, cleans up after itself and is retried next time", (t) => {
  const root = project(t);
  build({ args: { image: IMAGE }, root, run: tools().run, ...quiet });
  const good = jarOf(root);
  const stamp = stampOf(root);
  write(root, "src/main/java/kitty/Mail.java", "class Mail {");
  const { calls, run } = tools((name) => name === "javac");
  assert.throws(() => build({ args: { image: IMAGE }, root, run, ...quiet }), /javac/);
  assert.equal(jarOf(root), good);
  assert.equal(stampOf(root), stamp);
  assert.deepEqual(calls.at(-1), ["docker", "rm", ID]);
  assert.deepEqual(contents(root), ["kitty-mail.jar", "kitty-mail.jar.sha256"]);
  assert.equal(build({ args: { image: IMAGE }, root, run: tools().run, ...quiet }), true);
  assert.notEqual(jarOf(root), good);
});

test("a failed first build leaves no jar, points at the pinned Keycloak version and removes its container", (t) => {
  const root = project(t);
  const { calls, run } = tools((name, args) => name === "docker" && args[0] === "cp");
  assert.throws(() => build({ args: { image: IMAGE }, root, run, ...quiet }), /Keycloak 26.6.4/);
  assert.deepEqual(docker(calls, "rm"), [["docker", "rm", ID]]);
  assert.deepEqual(contents(root), []);
});

test("removes nothing when docker create fails", (t) => {
  const root = project(t);
  const { calls, run } = tools((name, args) => name === "docker" && args[0] === "create");
  assert.throws(() => build({ args: { image: IMAGE }, root, run, ...quiet }), /docker create/);
  assert.deepEqual(calls, [["docker", "create", "--label", "kitty.mail-codes.build", IMAGE]]);
  assert.deepEqual(contents(root), []);
});

test("a container that can't be removed is reported without failing a good build", (t) => {
  const root = project(t);
  const warnings = [];
  const { run } = tools((name, args) => name === "docker" && args[0] === "rm");
  assert.equal(build({ args: { image: IMAGE }, root, run, log: () => {}, warn: (message) => warnings.push(message) }), true);
  assert.ok(warnings.some((message) => message.includes(ID)));
  assert.deepEqual(contents(root), ["kitty-mail.jar", "kitty-mail.jar.sha256"]);
});

test("the manual container argument copies from that container, creates nothing and always rebuilds", (t) => {
  const root = project(t);
  for (let i = 0; i < 2; i++) {
    const { calls, run } = tools();
    assert.equal(build({ args: { container: "keycloak-abc" }, root, run, ...quiet }), true);
    assert.ok(calls.every(([name, verb]) => name !== "docker" || verb === "cp"));
    assert.ok(docker(calls, "cp").every(([, , from]) => from.startsWith("keycloak-abc:")));
  }
  assert.equal(build({ args: { image: IMAGE }, root, run: tools().run, ...quiet }), true, "image build ignores its stamp");
});

test("parseArgs keeps the manual container argument and rejects option-like or shell-like values", () => {
  assert.deepEqual(parseArgs(["keycloak-abc"], {}), { container: "keycloak-abc" });
  assert.deepEqual(parseArgs([], { KITTY_KEYCLOAK_CONTAINER: "kc" }), { container: "kc" });
  assert.deepEqual(parseArgs(["--image", IMAGE], {}), { image: IMAGE });
  const pinned = `quay.io/keycloak/keycloak@sha256:${"a".repeat(64)}`;
  assert.deepEqual(parseArgs(["--image", pinned], {}), { image: pinned });
  const rejected = [[], ["-v"], ["kc;rm -rf"], ["--image"], ["--image", "--pull=always"], ["--image", "a b"], ["--image", "$(id)"], ["--image", IMAGE, "extra"]];
  for (const argv of rejected) assert.equal(parseArgs(argv, {}), null, JSON.stringify(argv));
});
