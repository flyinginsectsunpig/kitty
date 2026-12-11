import { inviteToken } from "../src/lib/invite-link";

const web = "https://kitty.example";

test("reads the token from the site's invite link and the app's own", () => {
  expect(inviteToken("https://kitty.example/invite/abc123", web)).toBe("abc123");
  expect(inviteToken("kitty://invite/abc123", web)).toBe("abc123");
});

test("tolerates spaces, a trailing slash, a query string and a hash", () => {
  expect(inviteToken("  https://kitty.example/invite/abc_1/?x=1#y ", web)).toBe("abc_1");
  expect(inviteToken("kitty://invite/A-b_9/", web)).toBe("A-b_9");
});

test("rejects other sites, other pages and plain text", () => {
  expect(inviteToken("https://evil.example/invite/abc", web)).toBeNull();
  expect(inviteToken("https://kitty.example/groups/abc", web)).toBeNull();
  expect(inviteToken("https://kitty.example/invite/", web)).toBeNull();
  expect(inviteToken("hello", web)).toBeNull();
  expect(inviteToken("", web)).toBeNull();
});

test("works with React Native's own URL class, which only knows http and https", () => {
  const nodeUrl = globalThis.URL;
  globalThis.URL = require("react-native/Libraries/Blob/URL").URL;
  try {
    expect(inviteToken("kitty://invite/abc123", web)).toBe("abc123");
    expect(inviteToken("https://kitty.example/invite/abc_1/?x=1#y", web)).toBe("abc_1");
    expect(inviteToken("https://evil.example/invite/abc", web)).toBeNull();
    expect(inviteToken("hello", web)).toBeNull();
  } finally {
    globalThis.URL = nodeUrl;
  }
});

test("finds the link inside the message Kitty shares", () => {
  expect(inviteToken("Join me on Kitty to split costs: https://kitty.example/invite/abc123", web)).toBe("abc123");
  expect(inviteToken("Join me: kitty://invite/abc123. See you there", web)).toBe("abc123");
  expect(inviteToken("Join me on Kitty: https://evil.example/invite/abc123", web)).toBeNull();
});
