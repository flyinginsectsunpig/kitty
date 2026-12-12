// The cat on the card watches you type, covers its eyes for your password, and peeks when you show it. Decoration only:
// the pages work without this file. It poses through body[data-cat] and --look, which kitty.css turns into movement.
// It must never read what's in a password box: of those it only looks at `type`.

const body = document.body;
const passwords = new Map(); // each show button and each password box, to its box
for (const button of document.querySelectorAll("[data-password-toggle]")) {
  const box = document.getElementById(button.getAttribute("aria-controls"));
  if (!box) continue;
  passwords.set(button, box).set(box, box);
  new MutationObserver(() => pose(document.activeElement)).observe(box, { attributeFilter: ["type"] });
}

const isText = (el) => el instanceof HTMLInputElement && ["text", "email"].includes(el.type) && !passwords.has(el);

// Something went wrong, so the cat looks worried until you type or reach a password box. Focus alone doesn't count:
// Keycloak puts the cursor in a box by itself.
let worried = body.dataset.pageId === "login-error" || document.querySelector('[aria-invalid="true"], .pf-m-danger') !== null;

/** Poses the cat for the element you're on. */
function pose(el) {
  const password = passwords.get(el);
  if (password) worried = false;
  if (password) body.dataset.cat = password.type === "text" ? "peek" : "cover";
  else if (worried) body.dataset.cat = "worried";
  else delete body.dataset.cat;

  // Its eyes follow the end of the text: from -11 (far left) to 11, at 24 characters.
  if (isText(el)) body.style.setProperty("--look", String((Math.min(el.value.length, 24) / 24) * 22 - 11));
  else body.style.removeProperty("--look");
}

document.addEventListener("focusin", (e) => pose(e.target));
document.addEventListener("focusout", (e) => pose(e.relatedTarget));
document.addEventListener("input", (e) => {
  worried = false;
  pose(e.target);
});
pose(document.activeElement);
