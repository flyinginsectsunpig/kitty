// Builds infra/mail-codes/build/kitty-mail.jar offline with JDK 17+, compiling against the exact Keycloak 26.6.4 jars
// (DEPENDENCIES) of a Keycloak image or container. From the repo root, either:
//   node infra/mail-codes/build.cjs --image quay.io/keycloak/keycloak:26.6
//     What the AppHost's WithKittyMailCodes() runs before startup. Reuses the jar while build/kitty-mail.jar.sha256
//     still matches src/main, this script and the image; otherwise copies the jars out of a temporary, never-started
//     container of that image (docker create pulls it only if it isn't local yet) and removes that container after.
//   node infra/mail-codes/build.cjs <keycloak-container-name>
//     By hand, as before: always rebuilds from that container, running or not (docker ps -a shows it).
// Either way it compiles in a scratch directory under build/ and swaps the new jar in only once everything succeeded,
// so a failure exits non-zero and leaves the last good jar where it was.
// Verify locally:
//   node --test infra/mail-codes/tests/build.node-test.cjs   offline: Docker, javac and jar are faked
//   node infra/mail-codes/build.cjs --image quay.io/keycloak/keycloak:26.6   twice: the second run is up to date
//   docker ps -a --filter label=kitty.mail-codes.build   empty afterwards (a killed build may leave one to docker rm)
"use strict";
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const KEYCLOAK_LIB = "/opt/keycloak/lib/lib/main";
const DEPENDENCIES = [
  "org.keycloak.keycloak-server-spi-26.6.4.jar",
  "org.keycloak.keycloak-server-spi-private-26.6.4.jar",
  "org.keycloak.keycloak-core-26.6.4.jar",
  "org.keycloak.keycloak-services-26.6.4.jar",
  "jakarta.ws.rs.jakarta.ws.rs-api-3.1.0.jar",
  "jakarta.annotation.jakarta.annotation-api-3.0.0.jar",
];
// A leading alphanumeric keeps either from being read as a docker option; there's no shell to interpolate into.
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9_./:@-]*$/;
const LABEL = "kitty.mail-codes.build";

const javaHome = process.env.JAVA_HOME;
const tool = (name) => (javaHome ? path.join(javaHome, "bin", name) : name);

function exec(command, args, { capture = false } = {}) {
  try {
    return execFileSync(command, args, capture ? { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] } : { stdio: "inherit" });
  } catch (error) {
    const step = command === "docker" ? `docker ${args[0]}` : path.basename(command);
    const why =
      error.code === "ENOENT"
        ? "not found, install it or put it on PATH (or set JAVA_HOME for javac and jar)"
        : `exit code ${error.status ?? error.signal}`;
    throw new Error(`${step} failed: ${why}`, { cause: error });
  }
}

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full) : [full];
  });
}

// Hashes everything that decides the jar's contents, independent of timestamps, OS path separators and listing order.
function fingerprint(root, source) {
  const hash = crypto.createHash("sha256");
  const add = (data) => hash.update(`${Buffer.byteLength(data)}:`).update(data);
  add(source);
  add(fs.readFileSync(__filename));
  const main = path.join(root, "src", "main");
  const inputs = files(main).map((file) => [path.relative(main, file).split(path.sep).join("/"), file]);
  inputs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, file] of inputs) {
    add(name);
    add(fs.readFileSync(file));
  }
  return hash.digest("hex");
}

function parseArgs(argv, env) {
  if (argv[0] === "--image") {
    return argv.length === 2 && argv[1].length <= 255 && IMAGE.test(argv[1]) ? { image: argv[1] } : null;
  }
  const container = argv[0] ?? env.KITTY_KEYCLOAK_CONTAINER;
  return container && CONTAINER.test(container) ? { container } : null;
}

function readStamp(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

// Returns false when an up-to-date jar was reused, true once a new one is in place; otherwise throws, changing nothing.
function build({ args, root = __dirname, run = exec, log = console.log, warn = console.error }) {
  const out = path.join(root, "build");
  const jarFile = path.join(out, "kitty-mail.jar");
  const stampFile = path.join(out, "kitty-mail.jar.sha256");
  const stamp = fingerprint(root, args.image ? `image ${args.image}` : `container ${args.container}`);
  if (args.image && fs.statSync(jarFile, { throwIfNoEntry: false })?.isFile() && readStamp(stampFile) === stamp) {
    log(`${path.relative(process.cwd(), jarFile)} is up to date.`);
    return false;
  }

  fs.mkdirSync(out, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(out, ".scratch-"));
  const lib = path.join(scratch, "lib");
  const classes = path.join(scratch, "classes");
  const newJar = path.join(scratch, "kitty-mail.jar");
  const newStamp = path.join(scratch, "kitty-mail.jar.sha256");
  let created;
  try {
    fs.mkdirSync(lib);
    fs.mkdirSync(classes);
    if (args.image) {
      const id = run("docker", ["create", "--label", LABEL, args.image], { capture: true }).trim();
      if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error(`docker create printed ${JSON.stringify(id)}, not a container id`);
      created = id;
    }
    const from = created ?? args.container;
    for (const jar of DEPENDENCIES) {
      try {
        run("docker", ["cp", `${from}:${KEYCLOAK_LIB}/${jar}`, path.join(lib, jar)]);
      } catch (error) {
        throw new Error(`${error.message} copying ${jar}: does ${args.image ?? args.container} ship Keycloak 26.6.4?`, { cause: error });
      }
    }
    run(tool("javac"), [
      "--release",
      "17",
      "-encoding",
      "UTF-8",
      "-d",
      classes,
      "-cp",
      DEPENDENCIES.map((jar) => path.join(lib, jar)).join(path.delimiter),
      ...files(path.join(root, "src", "main", "java")).filter((file) => file.endsWith(".java")),
    ]);
    fs.cpSync(path.join(root, "src", "main", "resources"), classes, { recursive: true });
    run(tool("jar"), ["--create", "--file", newJar, "-C", classes, "."]);
    // Drop the old stamp before the swap so it can never vouch for a jar it doesn't describe, even if the swap fails.
    fs.writeFileSync(newStamp, stamp);
    fs.rmSync(stampFile, { force: true });
    fs.renameSync(newJar, jarFile);
    fs.renameSync(newStamp, stampFile);
  } finally {
    if (created) {
      try {
        run("docker", ["rm", created], { capture: true });
      } catch (error) {
        warn(`Couldn't remove the temporary container ${created} (docker rm ${created}): ${error.message}`);
      }
    }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const built = path.relative(process.cwd(), jarFile);
  log(args.container ? `Built ${built}. Restart the AppHost (or Keycloak) to load it.` : `Built ${built}.`);
  return true;
}

function main() {
  const args = parseArgs(process.argv.slice(2), process.env);
  if (!args) {
    console.error(
      "Usage: node infra/mail-codes/build.cjs <keycloak container name> (docker ps -a shows it) | --image <keycloak image>",
    );
    process.exitCode = 1;
    return;
  }
  try {
    build({ args });
  } catch (error) {
    console.error(`Building kitty-mail.jar failed, the last good one (if any) is untouched: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();
module.exports = { build, fingerprint, parseArgs };
