import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadVoiceMode } from "./ThreadVoiceMode";

const state = vi.hoisted(() => ({
  start: vi.fn(async () => ({ _tag: "Success" })),
  connection: {},
  background: null as null | ((value: string) => void),
  capture: vi.fn(async (_signal: AbortSignal, _feed: (pcm: Int16Array) => void) => {}),
  play: vi.fn(async () => {}),
  projection: { runs: [] as unknown[], messages: [] as unknown[] },
}));
vi.mock("react-native", () => ({
  View: "div",
  Text: "span",
  ScrollView: "div",
  Image: () => null,
  Modal: "div",
  Pressable: ({
    onPress,
    disabled,
    children,
  }: {
    onPress: () => void;
    disabled: boolean;
    children: ReactNode;
  }) => (
    <button onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
  AppState: {
    currentState: "active",
    addEventListener: (_: string, fn: (s: string) => void) => {
      state.background = fn;
      return {
        remove: () => {
          state.background = null;
        },
      };
    },
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "div" }));
vi.mock("../../components/brandAssets", () => ({ SCREEM_MARK_SOURCE: 1 }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "voice-1" }));
vi.mock("../../state/use-thread-detail", () => ({
  useThreadProjection: () => ({ projection: state.projection }),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { startTurn: 1 } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.start }));
vi.mock("@t3tools/client-runtime/state/shell", () => ({ threadRuntimeIsActive: () => false }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.connection }));
vi.mock("./nativeThreadVoice", () => ({
  nativeThreadVoice: { listen: state.capture, play: state.play },
}));
vi.mock("./voiceDestination", () => ({
  cloudVoiceConnectionAtom: () => 1,
  runSpeech: async () => "ws://local.invalid",
}));
vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  getEnvironmentSpeechStreamUrl: () => null,
}));

it.each([
  ["openai", "OpenAI Voice"],
  ["xai", "Grok Voice"],
] as const)(
  "keeps %s in the open thread, stops on approval and background",
  async (provider, label) => {
    const el = document.createElement("div");
    const root = createRoot(el);
    const socket = Object.assign(new EventTarget(), {
      send: vi.fn(),
      close: vi.fn(),
      readyState: 1,
      bufferedAmount: 0,
    });
    vi.stubGlobal("WebSocket", function MockSocket() {
      return socket;
    });
    state.start.mockClear();
    state.capture.mockClear();
    const thread = {
      id: "selected",
      title: "Current chat",
      environmentId: "mac",
      runtimeMode: "on-request",
      modelSelection: {
        instanceId: "chosen",
        model: provider === "xai" ? "grok-4" : "gpt-5-codex",
      },
    };
    const render = async (attention = false) =>
      act(async () => {
        root.render(
          <ThreadVoiceMode
            thread={
              { ...thread, hasPendingApprovals: attention } as unknown as EnvironmentThreadShell
            }
            host="Mac"
            busy={false}
            provider={provider}
            close={vi.fn()}
          />,
        );
      });
    const begin = async () => {
      await act(async () => {
        [...el.querySelectorAll("button")]
          .find((b) => b.textContent === "Start listening")!
          .click();
      });
      await act(async () => {
        socket.dispatchEvent(new Event("open"));
        socket.dispatchEvent(
          new MessageEvent("message", { data: JSON.stringify({ type: "ready" }) }),
        );
      });
    };
    try {
      await render();
      expect(el.textContent).toContain(label);
      expect(state.capture).not.toHaveBeenCalled();
      await begin();
      expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "conversation", provider }));
      const [signal, feed] = state.capture.mock.calls[0]!;
      await act(async () => {
        feed(new Int16Array(6000).fill(2800));
        feed(new Int16Array(24000));
        for (let i = 0; i < 2; i++)
          socket.dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({ type: "transcript", text: "Run checks" }),
            }),
          );
      });
      expect(signal.aborted).toBe(true);
      expect(state.start).toHaveBeenCalledTimes(1);
      expect(state.start).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId: "mac",
          input: expect.objectContaining({
            threadId: "selected",
            runtimeMode: thread.runtimeMode,
            modelSelection: thread.modelSelection,
            message: expect.objectContaining({ messageId: "voice-1", text: "Run checks" }),
          }),
        }),
      );
      await render(true);
      expect(el.textContent).toContain("Review request in thread");
      expect(socket.close).toHaveBeenCalledTimes(1);
      await render();
      await begin();
      await act(async () => state.background?.("background"));
      expect(state.capture.mock.calls[1]![0].aborted).toBe(true);
      expect(state.start).toHaveBeenCalledTimes(1);
      expect(socket.close).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
