# Dependabot alerts: 1 January 2027

Fourteen open alerts: twelve npm (#33–44), fixed by overrides, and two for Pillow (#16 and #24), which have no fix yet
and stay open.

## npm: #33–44

Only other packages ask for these, so the fix is in `overrides` in `pnpm-workspace.yaml`.

| Package | Locked before | Override | Asked for by |
|---|---|---|---|
| ws 7 | 7.5.14 | `^7.5.16` | `@microsoft/signalr`, `@react-native/dev-middleware`, `metro`, `react-devtools-core`, `react-native` |
| ws 8 | 8.23.0 | `^8.23.4` | `@expo/cli`, `@expo/ws-tunnel` (peer `^8.0.0`), `jsdom` |
| js-yaml 3 | 3.15.2 | `^3.15.3` | `@istanbuljs/load-nyc-config` |
| js-yaml 4 | 4.3.2 | `^4.3.3` | `@expo/xcpretty`, `@redocly/openapi-core` |
| glob | 13.0.7 | `^15.0.14` | `@jest/reporters`, `jest-config`, `jest-runtime`, `test-exclude` |

- **ws and js-yaml** keep the major version each caller asks for.
- **glob** moves up two major versions, past what its callers ask for. All four are test tools.
  - They're CommonJS. glob 15 still exports a `require` entry and supports Node 20 and 22+; Kitty uses Node 24.
  - The lockfile resolves glob 15.0.20. All 1,505 mobile Jest tests passed both normally and with coverage enabled.
- No source file in this repository imports any of the three directly.

`deploy/tests/test_dependency_alerts.py` fails if `pnpm-lock.yaml` has a release older than these fixes. Newer ones pass.

An override can go once its callers ask for a patched release themselves.

## npm: five pnpm audit findings

`pnpm audit` also reported five moderate findings outside the fourteen GitHub alerts. They're fixed the same way, and the
same test covers them.

| Package | Findings | Locked before | Override | Asked for by |
|---|---|---|---|---|
| minimatch 10 | 2 | 10.2.6 | `^11.0.8` | `@expo/fingerprint`, `test-exclude` |
| css-what 6 | 3 | 6.2.2 | `8.1.0` | `css-select` 5, for `react-native-svg` |

- **minimatch** moves up one major version, for two build and test tools. `glob` already uses 11.0.31.
  `@redocly/openapi-core` stays on 5.1.9, which isn't affected.
- **css-what** moves up two major versions and is pinned exactly, like domutils. `css-select` comes with `react-native-svg`,
  so this one can reach the app's bundle. Kitty's own code draws SVG elements and never passes `react-native-svg` a CSS
  string or an SVG file.

**Compatibility checks**

The lockfile resolves minimatch 11.0.31 and css-what 8.1.0. The full pnpm audit reported zero findings.
Android fingerprint generation, Android export and the web build passed. All 1,506 mobile Jest tests passed
with and without coverage. Repeat these checks after any override change.

Jest needs to transform css-what 8 as an ES module. The SVG test applies a style to one path and checks that a
second path keeps its own colour. This exercises the custom adapter that react-native-svg supplies to css-select.
The default css-select 5 adapter expects isTag, which the existing domutils 4.1.0 override lacks. Direct use of
that default adapter fails. Recheck this before adding any consumer that relies on it.

## Pillow: #16 and #24

[GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) (CVE-2026-137940 in the Dockerfiles) is in
Pillow's native ImageMath extension. Kitty pins 13.0.0, the latest on PyPI, and GitHub lists no patched release.

**Verification**

Both published images selected by the production manifests (tag `sha-748eb33`) were run locally with networking disabled. In both, Python reported Pillow 13.0.0 and could not find `PIL._imagingmath`. This check does not query live containers.

- Neither service's Python source mentions ImageMath (`deploy/tests/test_pillow_runtime.py` checks this).
- **AI image:** the extension is deleted in the build stage, after the last install. The runtime stage copies only the
  resulting environment.
- **Ledger image:** it's deleted in the same `RUN` that installs Pillow, so no layer keeps it.
- Both deletions fail the build if the file isn't there. Both builds then check that the extension can't be found and that
  JPEG, PNG and WebP (and PDF in the ledger) still work.
- Both services name the formats Pillow may open, so an upload can't choose another decoder.

The mitigation holds for images built from these Dockerfiles.

**What's left**

- Development environments and CI's test environment install the whole wheel, extension included.
- The older AI and ledger images tagged `sha-1ed1286` both contain the extension. Avoid rolling back to them.
- It covers this advisory only, not a flaw in the decoders Kitty does use.
- Scanners go by version, so both alerts stay open. Don't dismiss them.

**Check again when**

- Pillow publishes a new release, or the advisory lists a patched version or changes what it affects. Then follow
  "Pillow runtime mitigation" in `services/ai/README.md`.
- Either Dockerfile, its base image's Python version or the way Pillow is installed changes.
- A service starts using ImageMath, accepts another image format, or a new image ships Pillow.
