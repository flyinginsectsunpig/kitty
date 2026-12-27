import { faceLetter, faceTint } from "@kitty/core";
import { art } from "@kitty/core/art";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import ErrorPage from "@/app/error";
import NotFound from "@/app/not-found";
import { accountItems, AccountMenu } from "@/components/frame/AccountMenu";
import { Halves } from "@/components/frame/Halves";
import { Message } from "@/components/frame/Message";
import { Cat } from "@/components/ui/Cat";
import { ConfirmInline } from "@/components/ui/ConfirmInline";
import { Face } from "@/components/ui/Face";
import { Icon } from "@/components/ui/Icon";
import { Menu, menuMove } from "@/components/ui/Menu";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useWide } from "@/hooks/useWide";
import { currentUser } from "@/lib/user";

vi.mock("@/auth/sign-out", () => ({ signOutEverywhere: vi.fn() }));
vi.mock("@/lib/user", () => ({ currentUser: vi.fn() }));

const thandi = { name: "Thandi", email: "thandi@kitty.test" };
const html = (node: ReactElement) => renderToStaticMarkup(node);
/** The text between the tags. React escapes < and > in text and attributes, so in its markup they only ever mark a tag. */
const text = (markup: string) => [...markup.matchAll(/(?:^|>)([^<>]+)/g)].map((m) => m[1]!).join("");
const links = (markup: string) => [...markup.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map((m) => ({ href: /href="([^"]*)"/.exec(m[1]!)?.[1], label: /aria-label="([^"]*)"/.exec(m[1]!)?.[1] ?? text(m[2]!) }));

beforeEach(() => vi.mocked(currentUser).mockResolvedValue(thandi));

test("Kitty comes before everything else, and goes to your groups, or to the front page when signed out", () => {
  const signedIn = html(<Halves colour="teal" user={thandi} title="Flat 4B" back="/groups" left={<p>left</p>}><p>right</p></Halves>);
  expect(links(signedIn)[0]).toEqual({ href: "/groups", label: "Kitty" });
  expect(signedIn.search(/<(a|button|input|h1|p)\b/)).toBe(signedIn.indexOf("<a"));

  const signedOut = html(<Halves colour="sky" user={null} left={null}>right</Halves>);
  expect(links(signedOut)).toEqual([{ href: "/", label: "Kitty" }]);
  expect(signedOut).not.toContain("Your account");
});

test("the halves carry the group's colour, the title, the way back, and the left before the right", () => {
  const markup = html(<Halves colour="teal" user={thandi} title="Flat 4B" back="/groups" left={<p>the table</p>}><p>the list</p></Halves>);
  expect(markup).toContain('data-colour="teal"');
  expect(markup).toMatch(/<h1[^>]*>Flat 4B<\/h1>/);
  expect(links(markup)[1]).toEqual({ href: "/groups", label: "Back" });
  expect(markup.indexOf("Flat 4B")).toBeLessThan(markup.indexOf("the table"));
  expect(markup.indexOf("the table")).toBeLessThan(markup.indexOf("the list"));
  expect(html(<Halves colour="sky" user={thandi} left={null}>x</Halves>)).not.toContain("<h1");
});

test("tabs show once at any width: under the title, or beside the account button where there's room for them all", () => {
  const markup = html(<Halves colour="teal" user={thandi} title="Flat 4B" back="/groups" tabs={<nav aria-label="This group">tabs</nav>} left={null}>x</Halves>);
  const holders = [...markup.matchAll(/<div class="([^"]*)"><nav aria-label="This group">/g)].map((m) => m[1]!.split(" "));
  expect(holders).toHaveLength(2);
  const [beside, under] = holders;
  expect(beside).toEqual(expect.arrayContaining(["hidden", "min-[1100px]:block"]));
  expect(beside).not.toContain("wide:block");
  expect(under).toContain("min-[1100px]:hidden");
  expect(under).not.toContain("wide:hidden");
});

test("the account menu is closed to begin with, and holds Your groups, Your plans, Notifications and Sign out", () => {
  const closed = html(<AccountMenu user={thandi} />);
  expect(closed).toMatch(/<button[^>]*aria-label="Your account"/);
  expect(closed).toContain('aria-haspopup="menu"');
  expect(closed).toContain('aria-expanded="false"');
  expect(closed).not.toContain('role="menu"');

  const signOut = vi.fn();
  const items = accountItems(signOut);
  expect(items.map((i) => i.label)).toEqual(["Your groups", "Your plans", "Notifications", "Sign out"]);
  const open = html(<Menu label="Your account" items={items} onClose={() => {}} />);
  expect(open).toContain('role="menu"');
  expect(open.match(/role="menuitem"/g)).toHaveLength(4);
  expect(links(open)).toEqual([
    { href: "/groups", label: "Your groups" },
    { href: "/plans", label: "Your plans" },
    { href: "/settings/notifications", label: "Notifications" },
  ]);
});

test("the keys in a menu: round and round with the arrows, and to either end", () => {
  expect([menuMove("ArrowDown", 0, 3), menuMove("ArrowDown", 2, 3), menuMove("ArrowUp", 2, 3), menuMove("ArrowUp", 0, 3)]).toEqual([1, 0, 1, 2]);
  expect([menuMove("Home", 2, 3), menuMove("End", 0, 3)]).toEqual([0, 2]);
  expect([menuMove("a", 1, 3), menuMove("ArrowDown", 0, 0)]).toEqual([null, null]);
});

test("a message is heard: good news when there's a pause, trouble at once, and nothing when there's none", () => {
  expect(html(<Message message={{ text: "Expense saved.", tone: "good" }} />)).toMatch(/role="status"[^>]*>.*Expense saved\./);
  expect(html(<Message message={{ text: "No connection.", tone: "bad" }} />)).toMatch(/role="alert"[^>]*>.*No connection\./);
  expect(html(<Message message={null} />)).toMatch(/role="status"[^>]*><\/div>/);
});

test("the cat is drawn from the app's art, can be recoloured, and is hidden from a screen reader", () => {
  const cat = html(<Cat layer="asleep" className="w-40" />);
  expect(cat).toContain('aria-hidden="true"');
  expect(cat).toContain(`viewBox="${art.asleep.viewBox}"`);
  expect(cat.match(/<path/g)).toHaveLength(art.asleep.paths.length);

  // The fur is whatever colour most of the drawing is in, read from the art rather than written down here, and it's orange.
  const inks = art.asleep.paths.map((p) => (p.fill ?? p.stroke)!);
  const count = (c: string) => inks.filter((i) => i === c).length;
  const fur = inks.reduce((a, b) => (count(b) > count(a) ? b : a));
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fur.slice(i, i + 2), 16));
  expect(r! > g! && g! > b!).toBe(true);
  expect(cat.match(new RegExp(`"${fur}"`, "g"))).toHaveLength(count(fur));

  // Tinting the fur changes every part drawn in it and nothing else.
  const tinted = html(<Cat layer="asleep" tint={{ [fur]: "#123456" }} />);
  expect(tinted).not.toContain(fur);
  expect(tinted.match(/"#123456"/g)).toHaveLength(count(fur));
  for (const other of new Set(inks.filter((i) => i !== fur))) expect(tinted.match(new RegExp(`"${other}"`, "g"))).toHaveLength(count(other));
});

test("a face has the app's letter and colours for that name, and is hidden from a screen reader", () => {
  const face = html(<Face name="sipho" size={40} />);
  const tint = faceTint("sipho");
  expect(face).toContain(`>${faceLetter("sipho")}<`);
  for (const colour of [tint.light.bg, tint.light.fg, tint.dark.fg]) expect(face).toContain(colour);
  expect(face).toContain('aria-hidden="true"');
});

test("an icon is hidden from a screen reader; the paw is filled, the others are lines", () => {
  expect(html(<Icon name="bell" size={20} />)).toMatch(/aria-hidden="true".*stroke="currentColor"/);
  expect(html(<Icon name="paw" size={20} />)).toMatch(/fill="currentColor"/);
});

test("asking first: only the button to begin with", () => {
  const markup = html(<ConfirmInline ask="Delete this expense?" yes="Delete" onYes={() => {}}><button type="button">Delete expense</button></ConfirmInline>);
  expect(markup).toContain("Delete expense");
  expect(markup).not.toContain("Delete this expense?");
});

test("a page that isn't there has a way back, signed in or not", async () => {
  const signedIn = html(await NotFound());
  expect(signedIn).toMatch(/<h1/);
  expect(links(signedIn).at(-1)).toEqual({ href: "/groups", label: "Your groups" });

  vi.mocked(currentUser).mockResolvedValue(null);
  expect(links(html(await NotFound())).at(-1)).toEqual({ href: "/", label: "Go to the front page" });
});

test("when something goes wrong you can try again, or go to your groups", () => {
  const markup = html(<ErrorPage error={new Error("Ledger request failed (500): unexpected")} retry={() => {}} />);
  expect(markup).toContain("Try again");
  expect(links(markup).at(-1)).toEqual({ href: "/groups", label: "Your groups" });
  expect(markup).not.toContain("Ledger request failed");
});

test("the server draws the narrow page, and moves things unless the browser says not to", () => {
  const Screen = () => <>{JSON.stringify([useWide(), useReducedMotion()])}</>;
  expect(html(<Screen />)).toBe("[false,false]");
});
