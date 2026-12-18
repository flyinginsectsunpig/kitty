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

/** Create an account with email and password, native end to end: no browser, tab or WebView opens. */
export default function SignUp() {
  const sky = useSky();
  const router = useRouter();
  const goBack = useGoBack("/sign-in");
  const { register } = useAuth();
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);

  const ready = Boolean(firstName.trim() && lastName.trim() && email.trim() && password && confirm);

  async function submit() {
    if (busy) return;
    if (!EMAIL_RE.test(email.trim())) return setError("Enter a valid email address.");
    if (password !== confirm) return setError("Those passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      const result = await register({ email: email.trim(), password, firstName: firstName.trim(), lastName: lastName.trim() });
      if (result.ok) return router.replace(safeNext(next, "/home"));
      if (result.verifyEmail) {
        setPassword("");
        setConfirm("");
        return setCheckEmail(true);
      }
      setError(result.message);
    } catch {
      setError("Couldn't reach Kitty to create your account. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (checkEmail) {
    return (
      <VerifyEmailCode
        email={email.trim()}
        onBack={goBack}
        onSignIn={() => router.replace({ pathname: "/sign-in-email", params: next ? { next } : {} })}
      />
    );
  }

  return (
    <BandPage
      band={sky.band}
      title="Create an account"
      onBack={goBack}
      footer={<Button title="Create an account" onPress={() => void submit()} busy={busy} disabled={!ready} />}
    >
      <TextField
        label="First name"
        value={firstName}
        onChangeText={(t) => {
          setFirstName(t);
          setError(null);
        }}
        autoComplete="name-given"
        textContentType="givenName"
        returnKeyType="next"
      />
      <TextField
        label="Last name"
        value={lastName}
        onChangeText={(t) => {
          setLastName(t);
          setError(null);
        }}
        autoComplete="name-family"
        textContentType="familyName"
        returnKeyType="next"
      />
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
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="next"
      />
      <PasswordField
        label="Password again"
        value={confirm}
        onChangeText={(t) => {
          setConfirm(t);
          setError(null);
        }}
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
      />
      <ErrorBanner message={error} />
      <TextLink title="Already have a Kitty account? Sign in" grey onPress={() => router.replace({ pathname: "/sign-in-email", params: next ? { next } : {} })} />
    </BandPage>
  );
}
