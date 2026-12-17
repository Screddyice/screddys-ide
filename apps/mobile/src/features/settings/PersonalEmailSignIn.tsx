import { useSignIn } from "@clerk/expo";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AppText, AppTextInput } from "../../components/ui/AppText";

const prompts = {
  email: "Use the personal T3 email you used on your Mac and SRC.",
  email_code: "Enter the code sent to your email.",
  totp: "Enter the code from your authenticator app.",
  backup_code: "Enter one of your T3 backup codes.",
};
type Step = keyof typeof prompts;

// Personal iOS bundles have their own callback scheme. Use Clerk's existing
// account challenges directly so signing in never requires an OAuth redirect.
export function PersonalEmailSignIn({ onClose }: { readonly onClose: () => void }) {
  const { signIn } = useSignIn();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const sentAt = useRef(0);
  const first = step === "email";
  const value = first ? email : code;
  const disabled = busy || !value.trim();
  const canUse = (strategy: "totp" | "backup_code") =>
    signIn.supportedSecondFactors.some((factor) => factor.strategy === strategy);

  function changeStep(next: Step) {
    setCode("");
    setStep(next);
    setError(null);
  }

  async function submit(resend = false) {
    if (sending.current || (!resend && !value.trim())) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await challenge(resend);
    } catch {
      setError("Couldn’t reach T3 Connect. Check your connection and try again.");
    }
    sending.current = false;
    setBusy(false);
  }

  async function challenge(resend: boolean) {
    if (first || resend) {
      if (resend && Date.now() - sentAt.current < 30_000) {
        setError("Wait 30 seconds after the last email before requesting a new code.");
        return;
      }
      if (first && (await signIn.reset()).error) {
        setError("Couldn’t start sign-in. Close this screen and try again.");
        return;
      }
      const { error } = await signIn.emailCode.sendCode({ emailAddress: email.trim() });
      if (error) {
        setError("Couldn’t send a code. Check your T3 email and try again in a moment.");
        return;
      }
      sentAt.current = Date.now();
      changeStep("email_code");
      return;
    }

    const params = { code: code.trim() };
    const { error } =
      step === "email_code"
        ? await signIn.emailCode.verifyCode(params)
        : step === "totp"
          ? await signIn.mfa.verifyTOTP(params)
          : await signIn.mfa.verifyBackupCode(params);
    setCode("");
    if (error) {
      setError("Couldn’t verify that code. Check the latest code and try again.");
      return;
    }
    if (signIn.status === "complete") {
      const result = await signIn.finalize({ navigate: async () => {} });
      if (result.error) {
        setError("Couldn’t open the session. Start again with your email.");
        return;
      }
      onClose();
      return;
    }
    if (signIn.status === "needs_second_factor") {
      if (canUse("totp")) return changeStep("totp");
      if (canUse("backup_code")) return changeStep("backup_code");
    }
    setError("This account needs another verification method. Check your account at T3 Code.");
  }

  const alternative =
    step === "totp" && canUse("backup_code")
      ? "backup_code"
      : step === "backup_code" && canUse("totp")
        ? "totp"
        : null;

  return (
    <SafeAreaView className="flex-1">
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 24 }}
      >
        <Pressable
          accessibilityRole="button"
          className="self-start py-3"
          onPress={onClose}
          disabled={busy}
        >
          <AppText className="font-t3-medium text-primary">Close</AppText>
        </Pressable>
        <View className="mt-8 w-full max-w-md gap-4 self-center">
          <AppText className="text-2xl font-t3-medium" accessibilityRole="header">
            Sign in to T3 Connect
          </AppText>
          <AppText className="text-base text-foreground-muted">{prompts[step]}</AppText>
          <AppTextInput
            key={step}
            value={value}
            accessibilityLabel={first ? "T3 email" : prompts[step]}
            placeholder={first ? "Email address" : "Verification code"}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            keyboardType={
              first ? "email-address" : step === "backup_code" ? "default" : "number-pad"
            }
            textContentType={first ? "emailAddress" : "oneTimeCode"}
            onChangeText={first ? setEmail : setCode}
            onSubmitEditing={() => void submit()}
            returnKeyType="done"
          />
          {error ? (
            <AppText accessibilityRole="alert" className="text-destructive">
              {error}
            </AppText>
          ) : null}
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={() => void submit()}
            className="items-center rounded-2xl bg-primary py-4 active:opacity-70"
            style={{ opacity: disabled ? 0.55 : 1 }}
          >
            <AppText className="font-t3-medium text-primary-foreground">
              {busy ? "Please wait…" : first ? "Send email code" : "Verify"}
            </AppText>
          </Pressable>
          {step === "email_code" ? (
            <Pressable
              accessibilityRole="button"
              className="items-center py-3"
              disabled={busy}
              onPress={() => void submit(true)}
            >
              <AppText className="text-primary">Resend code</AppText>
            </Pressable>
          ) : null}
          {alternative ? (
            <Pressable
              accessibilityRole="button"
              className="items-center py-3"
              disabled={busy}
              onPress={() => changeStep(alternative)}
            >
              <AppText className="text-primary">
                {alternative === "totp" ? "Use authenticator" : "Use a backup code"}
              </AppText>
            </Pressable>
          ) : null}
          {!first ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              className="items-center py-3"
              onPress={() => changeStep("email")}
            >
              <AppText className="text-foreground-muted">Change email</AppText>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
