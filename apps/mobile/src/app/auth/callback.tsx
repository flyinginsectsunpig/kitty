import { Redirect } from "expo-router";

/**
 * `kitty://auth/callback` is the app's registered redirect URI; sign-in, sign-up and sign-out are native now (the
 * authorization code and the end-session request are both read and sent in-process, never through a browser that
 * Android could reopen the app from). Nothing should reach this route any more, but if anything ever does: go
 * home, and the auth gate sends a signed-out visitor on to sign-in.
 */
export default function AuthCallback() {
  return <Redirect href="/" />;
}
