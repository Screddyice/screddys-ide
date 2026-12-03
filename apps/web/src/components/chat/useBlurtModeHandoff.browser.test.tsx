import { RunId } from "@t3tools/contracts";
import type {
  DesktopBridge,
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useBlurtModeHandoff } from "./useBlurtModeHandoff";

function Harness(props: {
  readonly canStart?: boolean;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (id: MessageId, text: string) => Promise<void>;
}) {
  useBlurtModeHandoff({ ...props, canStart: props.canStart ?? true });
  return <p>thread</p>;
}

it("sends a handed-over request as a turn, replies for that turn, then waits again", async () => {
  const turnBlurtModeHandoff = vi
    .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
    .mockResolvedValueOnce({ request: "what does this file do", turn: "t1" })
    .mockResolvedValueOnce({ ok: true })
    .mockReturnValueOnce(new Promise(() => {}));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff: vi.fn().mockResolvedValue(undefined),
    turnBlurtModeHandoff,
  } as DesktopBridge;
  try {
    let sent: MessageId | undefined;
    const onSend = vi.fn(async (id: MessageId) => {
      sent = id;
    });
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={onSend} />);
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith(sent, "what does this file do"));

    const runId = RunId.make("handoff-run");
    await screen.rerender(
      <Harness
        runs={[{ id: runId, status: "completed", userMessageId: sent } as OrchestrationV2Run]}
        messages={[
          {
            runId,
            role: "assistant",
            streaming: false,
            text: "It parses the bridge requests.",
          } as OrchestrationV2ConversationMessage,
        ]}
        onSend={onSend}
      />,
    );
    await vi.waitFor(() => expect(turnBlurtModeHandoff).toHaveBeenCalledTimes(3));
    const [id] = turnBlurtModeHandoff.mock.calls.map((call) => call[0].id);
    expect(turnBlurtModeHandoff.mock.calls.map((call) => call[0].request)).toEqual([
      { action: "wait" },
      { action: "reply", turn: "t1", text: "It parses the bridge requests." },
      { action: "wait" },
    ]);
    expect(turnBlurtModeHandoff.mock.calls.every((call) => call[0].id === id)).toBe(true);
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("keeps the connection open while the turn it started makes the thread busy", async () => {
  const closeBlurtModeHandoff = vi.fn().mockResolvedValue(undefined);
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff,
    turnBlurtModeHandoff: vi
      .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
      .mockResolvedValueOnce({ request: "run the tests", turn: "t1" })
      .mockReturnValue(new Promise(() => {})),
  } as DesktopBridge;
  try {
    const onSend = vi.fn(async () => {});
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={onSend} />);
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    // The turn starts, so the thread can no longer take another one.
    await screen.rerender(<Harness canStart={false} runs={[]} messages={[]} onSend={onSend} />);
    expect(closeBlurtModeHandoff).not.toHaveBeenCalled();
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("passes on Blurt mode switching off in Blurt, then keeps waiting", async () => {
  const turnBlurtModeHandoff = vi
    .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
    .mockResolvedValueOnce({ mode: false })
    .mockReturnValue(new Promise(() => {}));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff: vi.fn().mockResolvedValue(undefined),
    turnBlurtModeHandoff,
  } as DesktopBridge;
  try {
    const onModeChange = vi.fn();
    function ModeHarness() {
      useBlurtModeHandoff({
        canStart: true,
        runs: [],
        messages: [],
        onSend: vi.fn(),
        onModeChange,
      });
      return <p>thread</p>;
    }
    await using _screen = await render(<ModeHarness />);
    await vi.waitFor(() => expect(onModeChange).toHaveBeenCalledWith(false));
    await vi.waitFor(() => expect(turnBlurtModeHandoff).toHaveBeenCalledTimes(2));
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("reconnects after a drop, even when the thread was busy in between", async () => {
  let drop!: (result: { error: string }) => void;
  const openBlurtModeHandoff = vi.fn().mockResolvedValue({ ok: true });
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff,
    closeBlurtModeHandoff: vi.fn().mockResolvedValue(undefined),
    turnBlurtModeHandoff: vi
      .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
      .mockReturnValueOnce(new Promise((resolve) => (drop = resolve)))
      .mockReturnValue(new Promise(() => {})),
  } as DesktopBridge;
  try {
    const onSend = vi.fn(async () => {});
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={onSend} />);
    await vi.waitFor(() => expect(window.desktopBridge?.turnBlurtModeHandoff).toHaveBeenCalled());
    const opened = openBlurtModeHandoff.mock.calls.length;
    await screen.rerender(<Harness canStart={false} runs={[]} messages={[]} onSend={onSend} />);
    await screen.rerender(<Harness canStart runs={[]} messages={[]} onSend={onSend} />);
    using _timers = fakeTimers();
    await act(async () => {
      drop({ error: "The connection to Blurt closed." });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(openBlurtModeHandoff).toHaveBeenCalledTimes(opened);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(openBlurtModeHandoff).toHaveBeenCalledTimes(opened + 1);
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("speaks an answer the chat gives by itself, without waiting for a turn", async () => {
  const turnBlurtModeHandoff = vi
    .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
    .mockResolvedValueOnce({ request: "write the next prompt", turn: "t1" })
    .mockResolvedValueOnce({ ok: true })
    .mockReturnValue(new Promise(() => {}));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff: vi.fn().mockResolvedValue(undefined),
    turnBlurtModeHandoff,
  } as DesktopBridge;
  function Answering() {
    useBlurtModeHandoff({
      canStart: true,
      runs: [],
      messages: [],
      onSend: async () => ({ spoken: "Done." }),
    });
    return <p>thread</p>;
  }
  try {
    await using _screen = await render(<Answering />);
    await vi.waitFor(() =>
      expect(turnBlurtModeHandoff.mock.calls.map((call) => call[0].request)).toEqual([
        { action: "wait" },
        { action: "reply", turn: "t1", text: "Done." },
        { action: "wait" },
      ]),
    );
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("lets Blurt finish its answer after you leave the chat", async () => {
  let spoken!: (result: { ok: true }) => void;
  const closeBlurtModeHandoff = vi.fn().mockResolvedValue(undefined);
  const turnBlurtModeHandoff = vi
    .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
    .mockResolvedValueOnce({ request: "hi", turn: "t1" })
    .mockReturnValueOnce(new Promise((resolve) => (spoken = resolve)))
    .mockReturnValue(new Promise(() => {}));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff,
    turnBlurtModeHandoff,
  } as DesktopBridge;
  try {
    let sent: MessageId | undefined;
    const onSend = async (id: MessageId) => {
      sent = id;
    };
    await using screen = await render(<Harness runs={[]} messages={[]} onSend={onSend} />);
    await vi.waitFor(() => expect(sent).toBeDefined());
    const runId = RunId.make("leave-run");
    await screen.rerender(
      <Harness
        runs={[{ id: runId, status: "completed", userMessageId: sent } as OrchestrationV2Run]}
        messages={[
          {
            runId,
            role: "assistant",
            streaming: false,
            text: "Hello.",
          } as OrchestrationV2ConversationMessage,
        ]}
        onSend={onSend}
      />,
    );
    const requests = () => turnBlurtModeHandoff.mock.calls.map((call) => call[0].request.action);
    await vi.waitFor(() => expect(requests()).toEqual(["wait", "reply"]));
    await screen.rerender(<p>another chat</p>);
    await expect.element(screen.getByText("another chat")).toBeVisible();
    expect(closeBlurtModeHandoff).not.toHaveBeenCalled();
    spoken({ ok: true });
    await vi.waitFor(() => expect(closeBlurtModeHandoff).toHaveBeenCalled());
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("lets Blurt finish an answer the chat gave by itself after you leave", async () => {
  let spoken!: (result: { ok: true }) => void;
  const closeBlurtModeHandoff = vi.fn().mockResolvedValue(undefined);
  const turnBlurtModeHandoff = vi
    .fn<NonNullable<DesktopBridge["turnBlurtModeHandoff"]>>()
    .mockResolvedValueOnce({ request: "write the next prompt", turn: "t1" })
    .mockReturnValueOnce(new Promise((resolve) => (spoken = resolve)));
  const originalBridge = window.desktopBridge;
  window.desktopBridge = {
    ...originalBridge,
    openBlurtModeHandoff: vi.fn().mockResolvedValue({ ok: true }),
    closeBlurtModeHandoff,
    turnBlurtModeHandoff,
  } as DesktopBridge;
  function Answering() {
    useBlurtModeHandoff({
      canStart: true,
      runs: [],
      messages: [],
      onSend: async () => ({ spoken: "Here it is." }),
    });
    return <p>thread</p>;
  }
  try {
    await using screen = await render(<Answering />);
    const requests = () => turnBlurtModeHandoff.mock.calls.map((call) => call[0].request.action);
    await vi.waitFor(() => expect(requests()).toEqual(["wait", "reply"]));
    await screen.rerender(<p>another chat</p>);
    await expect.element(screen.getByText("another chat")).toBeVisible();
    expect(closeBlurtModeHandoff).not.toHaveBeenCalled();
    spoken({ ok: true });
    await vi.waitFor(() => expect(closeBlurtModeHandoff).toHaveBeenCalledOnce());
    expect(requests()).toEqual(["wait", "reply"]);
  } finally {
    if (originalBridge) window.desktopBridge = originalBridge;
    else Reflect.deleteProperty(window, "desktopBridge");
  }
});
