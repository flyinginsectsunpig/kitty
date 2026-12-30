import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { blockPush } from "../notifications/privacy";
import type { AuthClient, AuthOutcome, Credentials, Registration } from "./client";
import { createTokenKeeper, SignedOut, type TokenStore, type Tokens } from "./tokens";

export type AuthStatus = "loading" | "signedOut" | "signedIn";

/** `ok: true` means signed in. Otherwise `message` is ready to show, and `verifyEmail` says whether it's an error or just "check your email". */
export type AuthResult = { ok: true } | { ok: false; verifyEmail: boolean; message: string };

type SignOutHook = (usable: AbortSignal) => Promise<void>;

/** One sign-in on this phone, until it ends. */
type Session = {
  /** Aborts when the session ends: nothing more may be sent for it. */
  over: AbortController;
  /** The sign-out hooks have been started: they run once, however the session ends. */
  cleanedUp: boolean;
  /** A sign-out under way: resolves once the phone is signed out, to the refresh token it dropped. */
  leaving: Promise<string | undefined> | null;
};
const newSession = (): Session => ({ over: new AbortController(), cleanedUp: false, leaving: null });

type AuthValue = {
  status: AuthStatus;
  /** Shown on the sign-in screen after the app had to sign someone out. */
  notice: string | null;
  login(credentials: Credentials): Promise<AuthResult>;
  /** Direct registration, then signs the new account in (unless it still needs email verification). */
  register(input: Registration): Promise<AuthResult>;
  signOut(): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  /**
   * A valid access token for the session this was read in, never a later one's: a new sign-in gets a new function.
   * Throws SignedOut (and flips status) when that session is gone.
   */
  getAccessToken(): Promise<string>;
  /**
   * Runs `hook` once when a session ends (to forget this phone's push token). On a sign-out the session still works until
   * `usable` aborts; when the server refused the session, or someone signed in over it, it has already. A failed or slow
   * hook can't stop the sign-out. Returns the unsubscribe.
   */
  beforeSignOut(hook: SignOutHook): () => void;
  /** Who's signed in, as the token's `sub`: read from the stored token, so it works with no network (offline data). */
  userKey: string | null;
};

const WRONG_CREDENTIALS_MESSAGE = "That email and password don't match. Try again.";
const REGISTRATION_FAILED_MESSAGE = "Couldn't create your account. Check your details and try again.";
const VERIFY_EMAIL_MESSAGE = "Check your email to verify your account, then sign in.";

/** The `sub` claim of a JWT, without checking it (only used to key this user's data on the phone). */
export function subjectOf(token: string | undefined): string | null {
  try {
    const part = token?.split(".")[1];
    if (!part) return null;
    // base64url without padding: put the "=" back, because a strict atob (Hermes) refuses it otherwise.
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const sub = JSON.parse(atob(b64 + "===".slice((b64.length + 3) % 4)))?.sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}

const SIGN_OUT_HOOK_WAIT_MS = 5000;

export const SIGNED_OUT_NOTICE = "You've been signed out. Sign in again.";

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ client, store, children }: { client: AuthClient; store: TokenStore; children: ReactNode }) {
  const keeper = useMemo(
    () => createTokenKeeper({ store, refresh: (rt) => client.refresh(rt), rejected: blockPush, now: () => Math.floor(Date.now() / 1000) }),
    [client, store],
  );
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [notice, setNotice] = useState<string | null>(null);
  const [userKey, setUserKey] = useState<string | null>(null);
  const [session, setSession] = useState(newSession);
  const latest = useRef(session); // for a sign-in, which replaces whichever session there is when it's answered

  const signOutHooks = useRef(new Set<SignOutHook>());
  const beforeSignOut = useCallback((hook: SignOutHook) => {
    signOutHooks.current.add(hook);
    return () => void signOutHooks.current.delete(hook);
  }, []);
  /** Blocks a session's push alerts on this phone at once, then runs the sign-out hooks for it. Once. Never rejects. */
  const cleanUp = useCallback(async (ending: Session) => {
    if (ending.cleanedUp) return;
    ending.cleanedUp = true;
    blockPush(); // first and without waiting: the hooks may need a network that isn't there
    await Promise.allSettled([...signOutHooks.current].map(async (hook) => hook(ending.over.signal)));
  }, []);

  useEffect(() => {
    let live = true;
    const { signal } = latest.current.over;
    const show = (t: Tokens | null) => {
      if (!live || signal.aborted) return; // refused, or replaced by a sign-in, meanwhile
      if (!t) blockPush(); // in case the app was killed as the last session ended
      setUserKey(subjectOf(t?.accessToken));
      setStatus(t ? "signedIn" : "signedOut");
    };
    keeper.load().then(show, () => show(null));
    return () => {
      live = false;
    };
  }, [keeper]);

  const getAccessToken = useCallback(async () => {
    const { signal } = session.over;
    if (signal.aborted) throw new SignedOut();
    try {
      const token = await keeper.getAccessToken();
      if (signal.aborted) throw new SignedOut(); // it may be the next session's
      return token;
    } catch (e) {
      if (e instanceof SignedOut && !signal.aborted) {
        session.over.abort(); // first, so the hooks don't ask for a token again
        void cleanUp(session);
        // A sign-out under way finishes on its own.
        if (!session.leaving) {
          setUserKey(null);
          setNotice(SIGNED_OUT_NOTICE);
          setStatus("signedOut");
        }
      }
      throw e;
    }
  }, [keeper, session, cleanUp]);

  const settle = useCallback(
    async (outcome: AuthOutcome, fallbackMessage: string): Promise<AuthResult> => {
      if (outcome.kind === "signedIn") {
        await latest.current.leaving?.catch(() => {}); // or the end of that sign-out would clear this session
        const last = latest.current;
        if (!last.over.signal.aborted) {
          last.over.abort();
          void cleanUp(last); // signed in over another account
        }
        await keeper.save(outcome.tokens);
        latest.current = newSession();
        setSession(latest.current);
        setUserKey(subjectOf(outcome.tokens.accessToken));
        setNotice(null);
        setStatus("signedIn");
        return { ok: true };
      }
      if (outcome.kind === "verifyEmail") return { ok: false, verifyEmail: true, message: VERIFY_EMAIL_MESSAGE };
      return { ok: false, verifyEmail: false, message: outcome.message ?? fallbackMessage };
    },
    [keeper, cleanUp],
  );
  const login = useCallback((credentials: Credentials) => client.login(credentials).then((o) => settle(o, WRONG_CREDENTIALS_MESSAGE)), [client, settle]);
  const register = useCallback((input: Registration) => client.register(input).then((o) => settle(o, REGISTRATION_FAILED_MESSAGE)), [client, settle]);
  const requestPasswordReset = useCallback((email: string) => client.requestPasswordReset(email), [client]);

  const signOut = useCallback(async () => {
    if (session.leaving) return void (await session.leaving);
    if (session.over.signal.aborted) return; // it ended already; someone else may have signed in since
    session.leaving = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<void>((resolve) => (timer = setTimeout(resolve, SIGN_OUT_HOOK_WAIT_MS)));
      await Promise.race([cleanUp(session), giveUp]).finally(() => clearTimeout(timer));
      session.over.abort(); // a hook still running can't use the session any more
      try {
        const tokens = await keeper.load().catch(() => null);
        await keeper.clear();
        return tokens?.refreshToken;
      } finally {
        setUserKey(null);
        setStatus("signedOut");
      }
    })();
    const refreshToken = await session.leaving;
    // Local sign-out first, so a failed network call can't leave the app signed in.
    await client.signOut(refreshToken).catch(() => {});
  }, [client, keeper, session, cleanUp]);

  const value = useMemo(
    () => ({ status, notice, login, register, signOut, requestPasswordReset, getAccessToken, beforeSignOut, userKey }),
    [status, notice, login, register, signOut, requestPasswordReset, getAccessToken, beforeSignOut, userKey],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider.");
  return value;
}
