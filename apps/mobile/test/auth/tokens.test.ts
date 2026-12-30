import { createTokenKeeper, SessionRejected, SignedOut, type TokenDeps, type Tokens } from "../../src/auth/tokens";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string) => void data.set(k, v),
    remove: async (k: string) => void data.delete(k),
  };
}

const NOW = 1_000_000;
const tokens = (accessToken: string, expiresAt: number): Tokens => ({ accessToken, refreshToken: `r-${accessToken}`, expiresAt, idToken: "id" });

function keeper(overrides: Partial<TokenDeps> = {}) {
  const store = memoryStore();
  const refresh = jest.fn(async (_refreshToken: string) => tokens("fresh", NOW + 300));
  const k = createTokenKeeper({ store, refresh, now: () => NOW, ...overrides });
  return { k, store, refresh };
}

test("getAccessToken returns the stored token while it has more than 60 s left", async () => {
  const { k, refresh } = keeper();
  await k.save(tokens("old", NOW + 61));
  expect(await k.getAccessToken()).toBe("old");
  expect(refresh).not.toHaveBeenCalled();
});

test("getAccessToken refreshes when the token expires within 60 s", async () => {
  const { k, refresh, store } = keeper();
  await k.save(tokens("old", NOW + 60));
  expect(await k.getAccessToken()).toBe("fresh");
  expect(refresh).toHaveBeenCalledWith("r-old");
  expect((await k.load())?.accessToken).toBe("fresh");
  expect([...store.data.values()].join()).toContain("fresh");
});

test("two concurrent calls refresh once", async () => {
  const { k, refresh } = keeper();
  await k.save(tokens("old", NOW - 1));
  const [a, b] = await Promise.all([k.getAccessToken(), k.getAccessToken()]);
  expect([a, b]).toEqual(["fresh", "fresh"]);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("a refresh Keycloak rejects clears the store and throws SignedOut", async () => {
  const { k, store } = keeper({ refresh: async () => Promise.reject(new SessionRejected("invalid_grant")) });
  await k.save(tokens("old", NOW - 1));
  await expect(k.getAccessToken()).rejects.toBeInstanceOf(SignedOut);
  expect(store.data.size).toBe(0);
});

test("a refused session is reported before it's forgotten, so an app killed in between comes back to it", async () => {
  let stored = 0;
  const rejected = jest.fn(() => void (stored = store.data.size));
  const { k, store } = keeper({ refresh: async () => Promise.reject(new SessionRejected("invalid_grant")), rejected });
  await k.save(tokens("old", NOW - 1));
  await expect(k.getAccessToken()).rejects.toBeInstanceOf(SignedOut);
  expect(rejected).toHaveBeenCalledTimes(1);
  expect(stored).toBe(1);
});

test("a refresh that fails for lack of signal keeps the session and can be retried", async () => {
  let offline = true;
  const refresh = jest.fn(async () => {
    if (offline) throw new TypeError("Network request failed");
    return tokens("fresh", NOW + 300);
  });
  const { k, store } = keeper({ refresh });
  await k.save(tokens("old", NOW - 1));
  await expect(k.getAccessToken()).rejects.toThrow("Network request failed");
  await expect(k.getAccessToken()).rejects.not.toBeInstanceOf(SignedOut);
  expect(store.data.size).toBe(1); // still signed in
  offline = false;
  expect(await k.getAccessToken()).toBe("fresh");
});

describe("a refresh that answers after its session was replaced", () => {
  /** A refresh held open: `answers[i]` settles the i-th one. */
  function held(overrides: Partial<TokenDeps> = {}) {
    const answers: { renew: (t: Tokens) => void; refuse: (e: Error) => void }[] = [];
    const refresh = jest.fn((_refreshToken: string) => new Promise<Tokens>((renew, refuse) => answers.push({ renew, refuse })));
    return { ...keeper({ refresh, ...overrides }), refresh, answers };
  }
  const started = async (refresh: jest.Mock, times: number) => {
    while (refresh.mock.calls.length < times) await Promise.resolve();
  };

  test("renewed: the new session's tokens stay", async () => {
    const { k, refresh, answers } = held();
    await k.save(tokens("ann", NOW - 1));
    const late = k.getAccessToken();
    await started(refresh, 1);
    await k.save(tokens("bob", NOW + 300));
    answers[0]!.renew(tokens("ann-2", NOW + 300));
    await expect(late).rejects.toBeInstanceOf(SignedOut);
    expect(await k.getAccessToken()).toBe("bob");
  });

  test("refused: the new session isn't cleared", async () => {
    const rejected = jest.fn();
    const { k, refresh, answers } = held({ rejected });
    await k.save(tokens("ann", NOW - 1));
    const late = k.getAccessToken();
    await started(refresh, 1);
    await k.save(tokens("bob", NOW + 300));
    answers[0]!.refuse(new SessionRejected("invalid_grant"));
    await expect(late).rejects.toBeInstanceOf(SignedOut);
    expect(rejected).not.toHaveBeenCalled(); // Bob's alerts aren't blocked for it
    expect(await k.getAccessToken()).toBe("bob");
  });

  test("renewed after sign-out: nobody is signed back in", async () => {
    const { k, store, refresh, answers } = held();
    await k.save(tokens("ann", NOW - 1));
    const late = k.getAccessToken();
    await started(refresh, 1);
    await k.clear();
    answers[0]!.renew(tokens("ann-2", NOW + 300));
    await expect(late).rejects.toBeInstanceOf(SignedOut);
    expect(store.data.size).toBe(0);
  });

  test("the new session refreshes with its own token, and the old one ending doesn't start a second refresh", async () => {
    const { k, refresh, answers } = held();
    await k.save(tokens("ann", NOW - 1));
    const late = k.getAccessToken().catch((e) => e);
    await started(refresh, 1);
    await k.save(tokens("bob", NOW - 1));
    const bob = k.getAccessToken();
    await started(refresh, 2);
    answers[0]!.renew(tokens("ann-2", NOW + 300));
    expect(await late).toBeInstanceOf(SignedOut);
    const bobAgain = k.getAccessToken();
    answers[1]!.renew(tokens("bob-2", NOW + 300));
    expect(await Promise.all([bob, bobAgain])).toEqual(["bob-2", "bob-2"]);
    expect(refresh.mock.calls).toEqual([["r-ann"], ["r-bob"]]);
  });
});

test("nothing stored throws SignedOut", async () => {
  const { k } = keeper();
  await expect(k.getAccessToken()).rejects.toBeInstanceOf(SignedOut);
});
