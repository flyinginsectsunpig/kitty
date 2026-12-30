/** Keycloak tokens as the app keeps them. `expiresAt` is the access token's expiry in epoch seconds. */
export type Tokens = { accessToken: string; refreshToken: string; expiresAt: number; idToken?: string };

export type TokenStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};

export type TokenDeps = {
  /** The OS secure store in the app (expo-secure-store); a map in tests. Nothing else ever holds tokens. */
  store: TokenStore;
  /** Throws SessionRejected when Keycloak refuses the session; any other error (no signal) is temporary. */
  refresh: (refreshToken: string) => Promise<Tokens>;
  /** Called the moment Keycloak refuses the session, before it's forgotten: the app may be killed in between. */
  rejected?: () => void;
  /** Epoch seconds. */
  now: () => number;
};

/** The viewer has no usable session: sign in again. */
export class SignedOut extends Error {
  constructor() {
    super("Signed out");
    this.name = "SignedOut";
  }
}

/** Keycloak refused the refresh (expired or revoked session): signing in again is the only way back. */
export class SessionRejected extends Error {
  constructor(reason: string) {
    super(`Session rejected: ${reason}`);
    this.name = "SessionRejected";
  }
}

const KEY = "kitty.tokens";
/** Refresh this long before expiry, so a request never leaves with a token about to lapse. */
const REFRESH_MARGIN_S = 60;

/**
 * Hands out a valid access token, refreshing on demand rather than on a timer (timers don't run while the app is
 * in the background, so an app reopened hours later refreshes on its first request). Concurrent callers share one
 * refresh. Only a refresh Keycloak refuses forgets the session; one that fails for lack of signal keeps it, and the
 * next request tries again. A refresh that answers after `save` or `clear` replaced its session changes nothing: whoever
 * asked for it is signed out.
 */
export function createTokenKeeper(deps: TokenDeps) {
  let session = 0; // goes up with each save and clear
  let refreshing: Promise<Tokens> | null = null;

  // Store writes run one at a time, so a refreshed token still being saved can't land on top of the next session's.
  let writes: Promise<unknown> = Promise.resolve();
  const write = (step: () => Promise<void>): Promise<void> => {
    const next = writes.then(step);
    writes = next.catch(() => {});
    return next;
  };
  const put = (t: Tokens) => deps.store.set(KEY, JSON.stringify(t));
  const replace = (step: () => Promise<void>): Promise<void> => {
    session++;
    refreshing = null;
    return write(step);
  };

  const load = async (): Promise<Tokens | null> => {
    await writes;
    const raw = await deps.store.get(KEY);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  };
  const save = (t: Tokens) => replace(() => put(t));
  const clear = () => replace(() => deps.store.remove(KEY));

  const refreshOnce = (refreshToken: string): Promise<Tokens> => {
    const mine = session;
    refreshing ??= (async () => {
      try {
        const next = await deps.refresh(refreshToken);
        await write(async () => {
          if (mine === session) await put(next);
        });
        if (mine !== session) throw new SignedOut();
        return next;
      } catch (e) {
        if (mine !== session) throw new SignedOut();
        if (!(e instanceof SessionRejected)) throw e; // offline or a server hiccup: keep the session
        deps.rejected?.();
        await clear();
        throw new SignedOut();
      } finally {
        if (mine === session) refreshing = null;
      }
    })();
    return refreshing;
  };

  const getAccessToken = async (): Promise<string> => {
    if (refreshing) return (await refreshing).accessToken;
    const mine = session;
    const current = await load();
    if (!current || mine !== session) throw new SignedOut();
    if (current.expiresAt - deps.now() > REFRESH_MARGIN_S) return current.accessToken;
    return (await refreshOnce(current.refreshToken)).accessToken;
  };

  return { load, save, clear, getAccessToken };
}

export type TokenKeeper = ReturnType<typeof createTokenKeeper>;
