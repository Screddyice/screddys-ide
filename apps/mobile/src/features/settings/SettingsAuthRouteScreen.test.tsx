import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const auth = vi.hoisted(() => ({
  personal: true,
  signedIn: false,
  signIn: {
    emailCode: { sendCode: vi.fn(), verifyCode: vi.fn() },
    mfa: { verifyTOTP: vi.fn() },
    reset: vi.fn(),
    finalize: vi.fn(),
    status: "needs_first_factor",
    supportedSecondFactors: [{ strategy: "totp" }],
  },
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: auth.signedIn }),
  useSignIn: () => ({ signIn: auth.signIn }),
}));
vi.mock("@clerk/expo/native-components", () => ({
  AuthView: () => <div>Redirect sign-in</div>,
  UserProfileView: () => <div>Profile</div>,
}));
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        get iosPersonalTeamBuild() {
          return auth.personal;
        },
      },
    },
  },
}));
vi.mock("../../state/screddy-handoff-pair", () => ({ personalAccountHash: "a".repeat(64) }));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => true }));
vi.mock("../cloud/T3ConnectProfilePage", () => ({ T3ConnectProfilePage: () => null }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn(), isFocused: () => true }),
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    onPress,
    disabled,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "div" }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: "span",
  AppTextInput: ({
    value,
    onChangeText,
  }: {
    value: string;
    onChangeText: (value: string) => void;
  }) => <input value={value} onInput={(e) => onChangeText(e.currentTarget.value)} />,
}));

import { SettingsAuthRouteScreen } from "./SettingsAuthRouteScreen";

let root: Root;
let host: HTMLDivElement;
function render() {
  act(() => root.render(<SettingsAuthRouteScreen />));
}
function typeText(text: string) {
  const input = host.querySelector("input");
  if (!input) throw new Error("Missing sign-in field");
  input.value = text;
  act(() => {
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  if (!button) throw new Error("Missing action " + label);
  await act(async () => button.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  auth.personal = true;
  auth.signedIn = false;
  auth.signIn.status = "needs_first_factor";
  vi.resetAllMocks();
  auth.signIn.emailCode.sendCode.mockResolvedValue({ error: null });
  auth.signIn.emailCode.verifyCode.mockResolvedValue({ error: null });
  auth.signIn.mfa.verifyTOTP.mockResolvedValue({ error: null });
  auth.signIn.finalize.mockResolvedValue({ error: null });
  auth.signIn.reset.mockResolvedValue({ error: null });
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
it("keeps native sign-in on standard builds", () => {
  auth.personal = false;
  render();
  expect(host.textContent).toContain("Redirect sign-in");
});
it("preserves the profile for signed-in accounts on the personal build", () => {
  auth.signedIn = true;
  render();
  expect(host.textContent).toContain("Profile");
});
it("allows an email challenge on the personal build and only activates a completed attempt", async () => {
  render();
  expect(host.textContent).not.toContain("Redirect sign-in");
  typeText(" member@example.test ");
  await press("Send email code");
  expect(auth.signIn.emailCode.sendCode).toHaveBeenCalledExactlyOnceWith({
    emailAddress: "member@example.test",
  });
  expect(host.querySelector("input")?.value).toBe("");
  auth.signIn.emailCode.verifyCode.mockResolvedValueOnce({
    error: { message: "private server response" },
  });
  typeText("000000");
  await press("Verify");
  expect(host.textContent).not.toContain("private server response");
  expect(auth.signIn.finalize).not.toHaveBeenCalled();
  auth.signIn.status = "complete";
  typeText("111111");
  await press("Verify");
  expect(auth.signIn.finalize).toHaveBeenCalledOnce();
});
it("keeps the session inactive until the required authenticator challenge succeeds", async () => {
  render();
  typeText("member@example.test");
  await press("Send email code");
  auth.signIn.status = "needs_second_factor";
  typeText("000000");
  await press("Verify");
  expect(host.querySelector("input")?.value).toBe("");
  expect(auth.signIn.finalize).not.toHaveBeenCalled();
  auth.signIn.status = "complete";
  typeText("111111");
  await press("Verify");
  expect(auth.signIn.mfa.verifyTOTP).toHaveBeenCalledExactlyOnceWith({ code: "111111" });
  expect(auth.signIn.finalize).toHaveBeenCalledOnce();
});
it("lets the user recover after a network error without resending immediately or leaking a prior code", async () => {
  render();
  typeText("member@example.test");
  auth.signIn.emailCode.sendCode.mockRejectedValueOnce(new Error("raw error"));
  await press("Send email code");
  expect(host.textContent).not.toContain("raw error");
  await press("Send email code");
  await press("Resend code");
  expect(auth.signIn.emailCode.sendCode).toHaveBeenCalledTimes(2);
  typeText("000000");
  await press("Change email");
  expect(host.querySelector("input")?.value).toBe("member@example.test");
  typeText("another@example.test");
  await press("Send email code");
  expect(host.querySelector("input")?.value).toBe("");
  expect(auth.signIn.finalize).not.toHaveBeenCalled();
});
