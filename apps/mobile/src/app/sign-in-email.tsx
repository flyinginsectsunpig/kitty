import { safeNext } from "@kitty/core";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { VerifyEmailCode } from "../auth/VerifyEmailCode";
import { BandPage } from "../components/BandPage";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { PasswordField } from "../components/PasswordField";
import { TextField } from "../components/TextField";
import { TextLink } from "../components/TextLink";
import { useSky } from "../groups/colour";
import { useGoBack } from "../hooks/useGoBack";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Sign in with email and password, native end to end: no browser, tab or WebView opens. */
export default function SignInEmail() {
  const sky = useSky();
  const router = useRouter();
  const goBack = useGoBack("/sign-in");
  const { login } = useAuth();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifyEmail, setVerifyEmail] = useState(false);

  async function submit() {
    if (busy) return;
    if (!EMAIL_RE.test(email.trim())) return setError("Enter a valid email address.");
    if (!password) return setError("Enter your password.");
    setBusy(true);
    setError(null);
    try {
      const result = await login({ email: email.trim(), password });
      if (result.ok) return router.replace(safeNext(next, "/home"));
      if (result.verifyEmail) {
        setPassword("");
        return setVerifyEmail(true);
      }
      setError(result.message);
    } catch {
      setError("Couldn't reach Kitty to sign in. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (verifyEmail) return <VerifyEmailCode email={email.trim()} onBack={() => setVerifyEmail(false)} onSignIn={() => setVerifyEmail(false)} />;

  return (
    <BandPage band={sky.band} title="Sign in" onBack={goBack} footer={<Button title="Sign in" onPress={() => void submit()} busy={busy} disabled={!email || !password} />}>
      <TextField
        label="Email"
        value={email}
        onChangeText={(t) => {
          setEmail(t);
          setError(null);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
        returnKeyType="next"
      />
      <PasswordField
        label="Password"
        value={password}
        onChangeText={(t) => {
          setPassword(t);
          setError(null);
        }}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
      />
      <ErrorBanner message={error} />
      <TextLink title="Forgot password?" onPress={() => router.push({ pathname: "/forgot-password", params: email ? { email } : {} })} />
      <TextLink title="New to Kitty? Create an account" grey onPress={() => router.replace({ pathname: "/sign-up", params: next ? { next } : {} })} />
    </BandPage>
  );
}
