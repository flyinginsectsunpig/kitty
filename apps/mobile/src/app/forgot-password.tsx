import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Text } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { normalizeCode, openPasswordReset, submitNewPassword, type PasswordForm } from "../auth/mail-code";
import { BandPage } from "../components/BandPage";
import { Button } from "../components/Button";
import { ErrorBanner } from "../components/ErrorBanner";
import { PasswordField } from "../components/PasswordField";
import { TextField } from "../components/TextField";
import { TextLink } from "../components/TextLink";
import { config } from "../config";
import { useSky } from "../groups/colour";
import { useGoBack } from "../hooks/useGoBack";
import { font, makeStyles } from "../theme";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Resets a password natively: Keycloak's own reset-password form emails a one-time code (never a link), and the new
 * password goes straight to Keycloak's own update-password form. The same message follows whether or not the email has
 * an account, and nothing here signs in by itself.
 */
export default function ForgotPassword() {
  const styles = useStyles();
  const sky = useSky();
  const router = useRouter();
  const goBack = useGoBack("/sign-in-email");
  const { requestPasswordReset } = useAuth();
  const { email: prefill } = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(prefill ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"email" | "code" | "done">("email");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  /** Keycloak's update-password form once a code has been traded for it: only ever in memory, for this one reset. */
  const [form, setForm] = useState<PasswordForm | null>(null);

  async function submit() {
    if (busy) return;
    if (!EMAIL_RE.test(email.trim())) return setError("Enter a valid email address.");
    setBusy(true);
    setError(null);
    try {
      await requestPasswordReset(email.trim());
      setStep("code");
    } catch {
      setError("Couldn't reach Kitty. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    if (busy) return;
    setStep("email");
    setForm(null);
    setCode("");
    setPassword("");
    setConfirm("");
    setError(null);
  }

  /** Trades the emailed code, once, for Keycloak's own update-password form; a wrong or spent code just says so. */
  async function openForm(valid: string): Promise<PasswordForm | null> {
    const opened = await openPasswordReset({ issuer: config.authIssuer, email: email.trim(), code: valid });
    if (opened.kind === "badCode") {
      setError("That code didn't work. Check it and try again, or request a new one.");
      return null;
    }
    setCode("");
    if (opened.kind === "failed") {
      setError("That code couldn't reset your password. Request a new code and try again.");
      return null;
    }
    setForm(opened.form);
    return opened.form;
  }

  async function reset() {
    if (busy) return;
    const valid = form ? null : normalizeCode(code);
    if (!form && !valid) return setError("Enter the 16-character code from the email.");
    if (!password) return setError("Enter a new password.");
    if (password !== confirm) return setError("Those passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      const current = form ?? (valid ? await openForm(valid) : null);
      if (!current) return;
      const result = await submitNewPassword({ form: current, password, confirm });
      setPassword("");
      setConfirm("");
      if (result.kind === "updated") {
        setForm(null);
        return setStep("done");
      }
      if (result.kind === "retry") {
        setForm(result.form);
        return setError(result.message ?? "Kitty didn't accept that password. Try a different one.");
      }
      setForm(null);
      setError("Couldn't confirm your new password. Try signing in with it, or request a new code and try again.");
    } catch {
      setError("Couldn't reach Kitty. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (step === "done") {
    return (
      <BandPage band={sky.band} title="Password changed" onBack={goBack} footer={<Button title="Back to sign in" onPress={() => router.replace("/sign-in-email")} />}>
        <Text style={styles.body}>Your password has been changed. Sign in with your new password.</Text>
      </BandPage>
    );
  }

  if (step === "code") {
    return (
      <BandPage
        band={sky.band}
        title="Check your email"
        onBack={goBack}
        footer={<Button title="Reset password" onPress={() => void reset()} busy={busy} disabled={!password || !confirm || (!form && !code.trim())} />}
      >
        <Text style={styles.body}>
          {form ? "Code accepted. Choose a new password." : "If that email has a Kitty account, a code is on its way. Enter it below with your new password."}
        </Text>
        {form ? null : (
          <TextField
            label="Code"
            value={code}
            onChangeText={(t) => {
              setCode(t);
              setError(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={24}
            returnKeyType="next"
          />
        )}
        <PasswordField
          label="New password"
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
          label="New password again"
          value={confirm}
          onChangeText={(t) => {
            setConfirm(t);
            setError(null);
          }}
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="done"
          onSubmitEditing={() => void reset()}
        />
        <ErrorBanner message={error} />
        <TextLink title="Send a new code" grey onPress={startOver} />
      </BandPage>
    );
  }

  return (
    <BandPage band={sky.band} title="Forgot password?" onBack={goBack} footer={<Button title="Email me a code" onPress={() => void submit()} busy={busy} disabled={!email} />}>
      <Text style={styles.body}>We'll email you a code to reset your password.</Text>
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
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
      />
      <ErrorBanner message={error} />
    </BandPage>
  );
}

const useStyles = makeStyles((c) => ({
  body: { fontSize: font.base, color: c.muted },
}));
