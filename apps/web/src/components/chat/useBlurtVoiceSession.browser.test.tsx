import { MessageId, RunId } from "@t3tools/contracts";
import type {
  DesktopBridge,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useBlurtVoiceSession } from "./useBlurtVoiceSession";

function Harness(props: {
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (id: MessageId, text: string) => Promise<void>;
}) {
  const voice = useBlurtVoiceSession({ canStart: true, needsAttention: false, ...props });
  return (
    <div>
      <button type="button" onClick={() => voice.toggle(false)}>
        toggle
      </button>
      <p>phase: {voice.phase ?? "off"}</p>
      <p>heard: {voice.heard ?? "-"}</p>
      <p>spoke: {voice.spoke ?? "-"}</p>
    </div>
  );
}

it("keeps the last thing you said and the last reply it spoke, for a transcript", async () => {
  const turnBlurtVoice = vi
    .fn<NonNullable<DesktopBridge["turnBlurtVoice"]>>()
    .mockResolvedValueOnce({ text: "What's waiting on me?" })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ text: "" })
    .mockReturnValueOnce(new Promise(() => {}));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtVoice: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtVoice: vi.fn().mockResolvedValue(undefined),
    turnBlurtVoice,
  } as DesktopBridge;
  try {
    let sent: MessageId | undefined;
    const onSend = vi.fn(async (id: MessageId) => {
      sent = id;
    });
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={onSend} />);
    await screen.getByRole("button", { name: "toggle" }).click();
    await expect.element(screen.getByText("heard: What's waiting on me?")).toBeVisible();
    await expect.element(screen.getByText("phase: waiting")).toBeVisible();

    const runId = RunId.make("voice-run");
    await screen.rerender(
      <Harness
        runs={[{ id: runId, status: "completed", userMessageId: sent } as OrchestrationV2Run]}
        messages={[
          {
            runId,
            role: "assistant",
            streaming: false,
            text: "Two chats need you.",
          } as OrchestrationV2ConversationMessage,
        ]}
        onSend={onSend}
      />,
    );
    await expect.element(screen.getByText("spoke: Two chats need you.")).toBeVisible();
    // A silent take does not pause the conversation: it listens again.
    await vi.waitFor(() => expect(turnBlurtVoice).toHaveBeenCalledTimes(4));
    await expect.element(screen.getByText("phase: listening")).toBeVisible();
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("pauses after five minutes of silence so the microphone is not left open", async () => {
  const turnBlurtVoice = vi
    .fn<NonNullable<DesktopBridge["turnBlurtVoice"]>>()
    .mockResolvedValue({ text: "" });
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtVoice: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtVoice: vi.fn().mockResolvedValue(undefined),
    turnBlurtVoice,
  } as DesktopBridge;
  try {
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={vi.fn()} />);
    await screen.getByRole("button", { name: "toggle" }).click();
    await expect.element(screen.getByText("phase: paused")).toBeVisible();
    expect(turnBlurtVoice).toHaveBeenCalledTimes(10);
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});
