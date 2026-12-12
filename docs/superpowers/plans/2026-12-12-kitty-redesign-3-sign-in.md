# Kitty sign-in pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Keycloak sign-in page looks like Kitty, with a cat that watches you type and covers its eyes for your password.

**Architecture:** A Keycloak theme in `infra/keycloak-theme/kitty/` that builds on `keycloak.v2`: one stylesheet, one script, a messages file and three copied templates. It is mounted into the stock image in Aspire, Compose and k3s, and switched on by one server setting.

**Tech Stack:** Keycloak 26.6 (FreeMarker, PatternFly 5), plain CSS and JavaScript, Blender 5.2 (cat art), Helm, pytest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-12-kitty-redesign-3-sign-in-design.md`. Look and motion: `docs/design/sign-in/mockup.html`.

## Global Constraints

- No new dependency and no new image. Keycloak stays `quay.io/keycloak/keycloak:26.6`.
- Keycloak's ids stay: `#username`, `#password`, `#kc-login`.
- `KC_SPI_THEME__DEFAULT=kitty` in Compose, Helm and Aspire. `kitty-realm.json` is not changed.
- Each ConfigMap stays under 262,144 bytes as rendered.
- Colours: page `#fed7aa`, paw prints `#fdba74`, links `#c2410c`, buttons `#ea580c`. Dark: page `#0c0a09`, card `#1c1917`, paw prints `#292524`, links `#fb923c`.
- The script never reads a password's value.
- Commits: conventional format, no mention of Claude.
- Nothing is pushed, and no pull request opened or merged, without the owner's yes.

## Review Focus

1. **A password manager fills the form without selecting a box:** both boxes are filled and sign-in works, whatever the cat does. (Task 4)
2. **A long title or error text** (the error page shows Keycloak's own message): it wraps and never runs under the cat's tail. (Task 3)
3. **A 320 px wide screen or 200% zoom:** no sideways scrolling. (Task 3)
4. **Scripts blocked:** the form still signs in and the error still shows. (Task 4)
5. **Showing the password, then leaving the box:** the cat uncovers its eyes and doesn't get stuck. (Task 4)

## Files

| File | Responsibility |
|---|---|
| `docs/design/mascot/kitty_poses.py`, `export_svg.py` | the new pose and its export |
| `infra/keycloak-theme/kitty/{account,admin,email,welcome}/theme.properties` | fallbacks to Keycloak's own themes |
| `infra/keycloak-theme/kitty/login/theme.properties` | parent, stylesheet and script links with fingerprints |
| `…/login/template.ftl`, `login-reset-password.ftl`, `login-update-password.ftl` | copied templates |
| `…/login/cat.ftl` | generated cat SVG |
| `…/login/messages/messages_en.properties` | words |
| `…/login/resources/{css/kitty.css,js/kitty.js,fonts/*.woff2,img/favicon.ico}` | look, cat behaviour, font, icon |
| `infra/keycloak-theme/README.md` | how to rebuild the fonts and cat, and what to check on an upgrade |
| `deploy/charts/keycloak/files/theme/kitty/**` | the chart's copy |
| `deploy/charts/keycloak/templates/theme-configmap.yaml` | the two ConfigMaps |
| `deploy/tests/test_keycloak_theme.py`, `e2e/tests/sign-in-look.spec.ts` | tests |

Deploy tests run with: `uv run --no-project --with pytest --with pyyaml pytest deploy/tests -q`

---

### Task 1: The cat

First, because the owner must approve the art.

**Files:**
- Modify: `docs/design/mascot/kitty_poses.py`, `docs/design/mascot/export_svg.py`
- Create: `docs/design/mascot/cat_sign_in_{calm,cover,peek,worried}.png`, `infra/keycloak-theme/kitty/login/cat.ftl`
- Test: `deploy/tests/test_keycloak_theme.py`

**Interfaces:**
- Produces: `cat.ftl`, one `<svg id="kitty-cat" aria-hidden="true" focusable="false">` with groups in this order: `kitty-tail`, `kitty-body`, `kitty-head`, `kitty-eyes`, `kitty-mouth`, `kitty-worried`, `kitty-paw-left`, `kitty-paw-right`. The feet rest on the viewBox's bottom edge; the tail hangs below it.

- [ ] **Step 1: Write the failing test**

```python
import re
from helpers import REPO

THEME = REPO / "infra" / "keycloak-theme" / "kitty"
LOGIN = THEME / "login"
CAT_PARTS = ["tail", "body", "head", "eyes", "mouth", "worried", "paw-left", "paw-right"]


def test_the_cat_has_every_part_and_is_hidden_from_screen_readers():
    svg = (LOGIN / "cat.ftl").read_text(encoding="utf-8")
    assert re.findall(r'<g id="kitty-([a-z-]+)"', svg) == CAT_PARTS
    assert 'id="kitty-cat"' in svg and 'aria-hidden="true"' in svg
    assert "${" not in svg and "<#" not in svg  # FreeMarker would run it
```

- [ ] **Step 2: Run it.** Expected: FAIL, `cat.ftl` not found.
- [ ] **Step 3: Add the pose `sign_in(mood="calm")` to `kitty_poses.py`.**
  - `sitting()` gets a `tail="up"` parameter; `"down"` hangs the tail over the right edge, as in the mockup. `"up"` must draw exactly what it does today.
  - The head is the locked one (`K.head(s, (0, 3.75))`). The covering paws are `K.line` arms from the shoulders to the eyes, in groups `PawLeft` and `PawRight`. `Worried` holds two raised brows and a down-turned mouth.
  - `mood` picks what is visible: calm, cover, peek (right paw lowered), worried. Add the four renders to `POSES`.
- [ ] **Step 4: Extend `export_svg.py`** with `write_cat(path)`: the parts above, from the one pose. `export()` must accept a scene with no coin. Check the app's art didn't change:

Run: `"/c/Program Files/Blender Foundation/Blender 5.2/blender.exe" --background --python docs/design/mascot/export_svg.py && git diff --stat apps/mobile/src/mascot`
Expected: `wrote …`, and no diff in `apps/mobile`.

- [ ] **Step 5: Run the test.** Expected: PASS.
- [ ] **Step 6: Render the four poses and show them to the owner. STOP until they approve.** Rework until they do.
- [ ] **Step 7: Commit** `feat(mascot): the sitting cat for the sign-in page, with paws that cover its eyes`

---

### Task 2: The theme switched on everywhere, still with Keycloak's look

**Files:**
- Create: `login/theme.properties`, the four fallback `theme.properties`, `deploy/charts/keycloak/files/theme/kitty/**`, `deploy/charts/keycloak/templates/theme-configmap.yaml`, `e2e/tests/sign-in-look.spec.ts`
- Modify: `deploy/charts/keycloak/templates/deployment.yaml`, `deploy/compose/docker-compose.yml`, `aspire/Kitty.AppHost/AppHost.cs`, `.github/workflows/deploy.yml`, `.github/workflows/e2e.yml`, `.gitattributes` (`*.woff2 binary`), `deploy/tests/test_e2e_stack.py`
- Test: `deploy/tests/test_keycloak_theme.py`

**Interfaces:**
- Produces: the theme mounted read-only at `/opt/keycloak/themes/kitty`; ConfigMaps `keycloak-theme` (text, `data`) and `keycloak-theme-fonts` (`.woff2` and `.ico`, `binaryData`), whose keys are the file's path with `/` written as `__`; the e2e helper `openSignIn(page: Page): Promise<void>`.

- [ ] **Step 1: Write the failing tests** (`deployment()` as in `test_keycloak_chart.py`; the rest from `helpers`)

```python
PARENTS = {"login": "keycloak.v2", "account": "keycloak.v3", "admin": "keycloak.v2", "email": "keycloak", "welcome": "keycloak"}


@pytest.mark.parametrize("kind,parent", PARENTS.items())
def test_every_kind_of_page_has_a_theme(kind, parent):
    """The default theme covers every kind: without these, the account page and admin console return 500."""
    assert f"parent={parent}" in (THEME / kind / "theme.properties").read_text(encoding="utf-8").splitlines()


def test_the_chart_carries_the_same_files():
    def files(root):
        return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert files(CHARTS / "keycloak" / "files" / "theme" / "kitty") == files(THEME)


def test_the_theme_is_on_in_the_chart_and_compose():
    assert env(container(deployment(), "keycloak"))["KC_SPI_THEME__DEFAULT"]["value"] == "kitty"
    kc = compose()["services"]["keycloak"]
    assert kc["environment"]["KC_SPI_THEME__DEFAULT"] == "kitty"
    assert "../../infra/keycloak-theme/kitty:/opt/keycloak/themes/kitty:ro" in kc["volumes"]


def test_the_pod_mounts_every_file_at_its_own_path():
    mount = next(m for m in container(deployment(), "keycloak")["volumeMounts"] if m["mountPath"] == "/opt/keycloak/themes/kitty")
    assert mount["readOnly"] is True
    volume = next(v for v in pod_spec(deployment())["volumes"] if v["name"] == mount["name"])
    items = [(s["configMap"]["name"], i) for s in volume["projected"]["sources"] for i in s["configMap"]["items"]]
    assert {i["path"] for _, i in items} == {p.relative_to(THEME).as_posix() for p in THEME.rglob("*") if p.is_file()}
    for name, i in items:
        cm = one(render("keycloak"), "ConfigMap", name)
        assert i["key"] in {**cm.get("data", {}), **cm.get("binaryData", {})}


@pytest.mark.parametrize("name", ["keycloak-theme", "keycloak-theme-fonts"])
def test_configmaps_fit_argo_cds_client_side_apply(name):
    assert len(json.dumps(one(render("keycloak"), "ConfigMap", name))) < 262_144


def test_a_theme_change_restarts_keycloak():
    assert "checksum/theme" in deployment()["spec"]["template"]["metadata"]["annotations"]
```

  Also add `"infra/keycloak-theme/**"` to the paths `test_e2e_stack.py` expects, and the same check for `deploy.yml` in `test_keycloak_theme.py`.

- [ ] **Step 2: Run them.** Expected: FAIL, missing files and `KC_SPI_THEME__DEFAULT`.
- [ ] **Step 3: Create the five `theme.properties`** (`login` also has `import=common/keycloak`) and the chart's copy.
- [ ] **Step 4: Write the ConfigMaps and the mount.**
  - Both ConfigMaps range over `.Files.Glob "files/theme/kitty/**"`, splitting on the extension. Text uses `.Files.Get | quote`, fonts and icon `.Files.Get | b64enc`. `keycloak-theme-fonts` renders even while it is empty.
  - The volume is `projected`, with `items` from the same two loops.
  - `checksum/theme` hashes the rendered `theme-configmap.yaml`, not `.Files.AsConfig`, whose keys are bare file names and collide on `theme.properties`.
- [ ] **Step 5: Compose and Aspire.** Aspire uses `.WithBindMount("../../infra/keycloak-theme/kitty", "/opt/keycloak/themes/kitty", isReadOnly: true)` and `.WithEnvironment("KC_SPI_THEME__DEFAULT", "kitty")`. Add both workflow paths.
- [ ] **Step 6: Run all deploy tests, `dotnet build aspire/Kitty.AppHost`, and `helm template … | kubeconform -strict`** as `deploy.yml` does. Expected: all pass.
- [ ] **Step 7: Write the e2e spec and run it.** `openSignIn` goes straight to Keycloak's `/protocol/openid-connect/auth` for `kitty-web`, with its real redirect URI and a fixed `S256` code challenge (the realm requires PKCE for it).

```ts
test("signing in uses the Kitty theme", async ({ page }) => {
  await openSignIn(page);
  expect(await page.content()).toContain("/login/kitty/");
});

test("the account page and the admin console still open", async ({ request }) => {
  expect((await request.get("/auth/realms/kitty/account/")).status()).toBe(200);
  expect((await request.get(`${process.env.E2E_KEYCLOAK_ADMIN_URL}/admin/master/console/`)).status()).toBe(200);
});
```

Run: `deploy/compose/e2e-up.sh`, then `corepack pnpm --filter e2e e2e`
Expected: all pass, the existing journeys included.

- [ ] **Step 8: Commit** `feat(deploy): load a Kitty theme into Keycloak`

---

### Task 3: The look and the words

**Files:**
- Create: `login/template.ftl`, `login/login-reset-password.ftl`, `login/login-update-password.ftl`, `login/messages/messages_en.properties`, `login/resources/css/kitty.css`, `login/resources/fonts/*.woff2`, `login/resources/img/favicon.ico`, `infra/keycloak-theme/README.md`
- Modify: `login/theme.properties`, the chart's copy, `deploy/k3s/RUNBOOK.md`
- Test: `deploy/tests/test_keycloak_theme.py`, `e2e/tests/sign-in-look.spec.ts`

**Interfaces:**
- Consumes: `cat.ftl`, `openSignIn(page)`.
- Produces: `<body data-page-id="login-…">` as in stock; the poses as `body[data-cat="cover" | "peek" | "worried"]` (no attribute means calm); the CSS variable `--look` (px) on `#kitty-eyes`; `kittyScript` in `theme.properties`, which the layout loads as a module when it is set.

- [ ] **Step 1: Write the failing pytest checks**

```python
def test_wrong_password_and_locked_account_read_the_same():
    m = messages()  # parses messages_en.properties into a dict
    assert m["invalidUserMessage"] == "That email and password don''t match. Try again."
    assert m["accountTemporarilyDisabledMessage"] == m["accountPermanentlyDisabledMessage"] == m["invalidUserMessage"]


def test_links_carry_a_fingerprint_of_the_file():
    """Browsers keep theme files until Keycloak's version changes, so an edit must change the link."""
    props = (LOGIN / "theme.properties").read_text(encoding="utf-8")
    found = re.findall(r"((?:css|js)/kitty\.(?:css|js))\?v=([0-9a-f]{8})", props)
    assert {f for f, _ in found} == {p.relative_to(LOGIN / "resources").as_posix() for p in LOGIN.glob("resources/*/kitty.*")}
    for file, v in found:
        assert v == hashlib.sha256((LOGIN / "resources" / file).read_bytes()).hexdigest()[:8], file


def test_nothing_loads_from_another_site():
    for p in [*LOGIN.rglob("*.css"), *LOGIN.rglob("*.js"), *LOGIN.rglob("*.ftl")]:
        assert not re.search(r"(?:src|href|url)\s*[=(]\s*[\"']?(?:https?:)?//", p.read_text(encoding="utf-8")), p
```

- [ ] **Step 2: Write the failing e2e checks**

```ts
const titleIsClearOfTheTail = async (page: Page) => {
  const range = await page.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.querySelector("#kc-page-title")!);
    return [...r.getClientRects()].map((b) => b.right);
  });
  const tail = (await page.locator("#kitty-tail").boundingBox())!;
  expect(Math.max(...range)).toBeLessThanOrEqual(tail.x);
};

for (const [name, open, title, button] of [
  ["sign in", null, "Welcome back", "Sign in"],
  ["create account", "Create an account", "Join Kitty", "Create an account"],
  ["forgot password", "Forgot password?", "Forgot it?", "Email me a link"],
] as const) {
  test(`${name} has Kitty's words and fits a 320px screen`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openSignIn(page);
    if (open) await page.getByRole("link", { name: open }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByRole("button", { name: button, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await titleIsClearOfTheTail(page);
  });
}

test("a long error title stays clear of the tail", async ({ page }) => {
  await page.goto("/auth/realms/kitty/protocol/openid-connect/auth?client_id=nobody");
  await page.locator("#kc-page-title").evaluate((h) => (h.textContent = "We are sorry, something unexpected went wrong here"));
  await titleIsClearOfTheTail(page);
});
```

- [ ] **Step 3: Run both.** Expected: FAIL on missing files and Keycloak's own titles.
- [ ] **Step 4: Make the fonts** from `apps/mobile/assets/fonts`, and record the command in the README with the font's licence (OFL):

```bash
for w in Regular SemiBold Bold; do uv run --no-project --with fonttools --with brotli pyftsubset \
  "apps/mobile/assets/fonts/PlusJakartaSans-$w.ttf" --unicodes="U+0000-024F,U+2000-206F,U+20A0-20BF,U+2122" \
  --layout-features='*' --flavor=woff2 --output-file="infra/keycloak-theme/kitty/login/resources/fonts/PlusJakartaSans-$w.woff2"; done
```

  The favicon is the one `apps/web` serves.

- [ ] **Step 5: Copy the three templates** from the jar in the running image (`/opt/keycloak/lib/lib/main/org.keycloak.keycloak-themes-26.6.4.jar`, `theme/keycloak.v2/login/`), each with a first-line comment naming that version.
  - `template.ftl`: the header shows "Kitty"; `<#include "cat.ftl">` sits inside the card, before the title; the line under the title comes from a map of `pageId` to message key (`login`, `register`, `login-reset-password`, `login-update-password`), and other pages have none; the "* Required fields" note goes. Keep every script, the message area, `show-username`, "try another way" and the language menu.
  - `login-reset-password.ftl`: button label `kittyEmailLink`; no second instruction, because the line under the title says it.
  - `login-update-password.ftl`: button label `kittySavePassword`.
- [ ] **Step 6: Write the messages.** Apostrophes are doubled, as Keycloak's message format needs.

```properties
loginAccountTitle=Welcome back
kittyLineLogin=Who owes what? Let''s see.
doLogIn=Sign in
doForgotPassword=Forgot password?
webauthn-doAuthenticate=Use a passkey
noAccount=New to Kitty?
doRegister=Create an account
registerTitle=Join Kitty
kittyLineRegister=Then invite your people.
passwordConfirm=Password again
backToLogin=Back to sign in
emailForgotTitle=Forgot it?
kittyLineForgot=We''ll email you a link.
kittyEmailLink=Email me a link
emailSentMessage=If that email has a Kitty account, a link is on its way.
emailVerifyTitle=Check your email
updatePasswordTitle=New password
kittyLineNewPassword=Pick one you''ll remember.
kittySavePassword=Save password
pageExpiredTitle=That page expired
invalidUserMessage=That email and password don''t match. Try again.
accountTemporarilyDisabledMessage=That email and password don''t match. Try again.
accountPermanentlyDisabledMessage=That email and password don''t match. Try again.
```

  `doRegister` is both the link on sign-in and the button on create account, so both read "Create an account".

- [ ] **Step 7: Write `kitty.css`** from the mockup's values, on top of Keycloak's stylesheets (`styles=css/styles.css css/kitty.css?v=…`).
  - Dark mode keys off Keycloak's own `.pf-v5-theme-dark` class.
  - The title keeps a right margin as wide as the tail.
  - Poses: `#kitty-paw-*` slide up over `.32s`; `@media (prefers-reduced-motion: reduce)` turns off every transition. `#kitty-cat` has `pointer-events: none`.
  - Hide the required stars (they are already hidden from screen readers).
- [ ] **Step 8: Copy to the chart, set the fingerprints, run the deploy tests and the e2e suite.** Expected: PASS.
- [ ] **Step 9: README and runbook note:** after a Keycloak upgrade, compare the three templates with the new stock versions; how to turn the theme off.
- [ ] **Step 10: Commit** `feat(auth): sign-in pages that look like Kitty`

---

### Task 4: The cat reacts

**Files:**
- Create: `login/resources/js/kitty.js`
- Modify: `login/theme.properties`, the chart's copy
- Test: `e2e/tests/sign-in-look.spec.ts`

**Interfaces:**
- Consumes: `body[data-cat]`, `--look`, `kittyScript`.

- [ ] **Step 1: Write the failing e2e checks**

```ts
const cat = (page: Page) => page.locator("body");

test("the cat follows the email, hides for the password and peeks when it is shown", async ({ page }) => {
  await openSignIn(page);
  const look = () => page.locator("#kitty-eyes").evaluate((e) => parseFloat(getComputedStyle(e).getPropertyValue("--look")));
  await page.locator("#username").pressSequentially("a");
  const start = await look();
  await page.locator("#username").pressSequentially("bcdefgh@kitty.test");
  expect(await look()).toBeGreaterThan(start);
  await page.locator("#password").click();
  await expect(cat(page)).toHaveAttribute("data-cat", "cover");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(cat(page)).toHaveAttribute("data-cat", "peek");
  await page.locator("#username").click();
  await expect(cat(page)).not.toHaveAttribute("data-cat", /./);
});

test("a wrong password worries the cat until you type", async ({ page }) => {
  await openSignIn(page);
  await page.locator("#username").fill("nobody@kitty.test");
  await page.locator("#password").fill("wrong");
  await page.locator("#kc-login").click();
  await expect(page.getByText("That email and password don't match. Try again.")).toBeVisible();
  await expect(cat(page)).toHaveAttribute("data-cat", "worried");
  await page.locator("#username").press("End");
  await page.locator("#username").pressSequentially("x");
  await expect(cat(page)).not.toHaveAttribute("data-cat", /./);
});

test("a password manager can fill and submit without selecting a box", async ({ page }) => {
  const person = await createUser();
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in or create an account" }).click();
  await page.waitForURL(/\/auth\/realms\/kitty\//);
  await page.evaluate(([email, password]) => {
    for (const [id, v] of [["username", email], ["password", password]] as const) {
      const box = document.getElementById(id) as HTMLInputElement;
      box.value = v!;
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, [person.email, person.password]);
  await page.locator("#kc-login").click();
  await expect(page.getByRole("heading", { name: "Your groups" })).toBeVisible();
});

test("the form still works with scripts blocked", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await openSignIn(page);
  await page.locator("#username").fill("nobody@kitty.test");
  await page.locator("#password").fill("wrong");
  await page.locator("#kc-login").click();
  await expect(page.getByText("That email and password don't match. Try again.")).toBeVisible();
  await context.close();
});
```

- [ ] **Step 2: Run them.** Expected: the two cat tests FAIL; the password-manager and no-script tests PASS already (they guard Task 3).
- [ ] **Step 3: Write `kitty.js`** (an ES module, about 40 lines).
  - Password boxes are the ones a `[data-password-toggle]` button controls (`aria-controls`). Being on that button counts as being in its box. The pose is `peek` when the box's `type` is `text`, otherwise `cover`.
  - Recompute on `focusin`, `focusout` and, with a `MutationObserver`, when `type` changes.
  - Other text boxes set `--look` from −11 to 11 by text length, capped at 24 characters.
  - It starts `worried` when the page has an `[aria-invalid="true"]` box, a `.pf-m-danger` alert, or is the error page. Typing, or going to a password box, ends it for good.
  - The only property read from a password box is `type`.
- [ ] **Step 4: Set `kittyScript` and the fingerprint, copy to the chart, run the deploy tests and the whole e2e suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): the sign-in cat watches you type and covers its eyes for your password`

---

### Task 5: Check it by eye and hand it over

**Files:** fixes to earlier files only.

- [ ] **Step 1: Screenshot every page** on the e2e stack at 390 px and 1280 px, light and dark: sign in, wrong password, create account (empty and with errors), forgot password, link sent, verify email, new password, link expired, error, sign-out. Compare with the mockup. For the pages email leads to, add the required action (`VERIFY_EMAIL`, `UPDATE_PASSWORD`) to a test user through the admin API.
- [ ] **Step 2: Check** keyboard only, 200% zoom, reduce motion, a 360×640 phone, the passkey button, and contrast (4.5:1 for text, except white on the orange button).
- [ ] **Step 3: On the emulator,** open sign-in from the app against the local Aspire stack. The owner types any real password.
- [ ] **Step 4: Run everything once more:** deploy tests, the e2e suite, `dotnet build aspire/Kitty.AppHost`. Then stop the stack with `deploy/compose/e2e-down.sh`.
- [ ] **Step 5: Show the owner the screenshots** and ask before pushing and opening the pull request. Its description says that merging restarts Keycloak, so sign-in is down for about a minute.
- [ ] **Step 6: After the owner merges:** once Argo CD has synced, run `bash deploy/compose/smoke.sh kitty-split.duckdns.org`, check the live sign-in page contains `/login/kitty/`, and ask the owner to sign in once.
