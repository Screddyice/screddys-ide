// @effect-diagnostics nodeBuiltinImport:off -- Communicates with the same user's native Blurt app over its Unix socket.
import * as NodeNet from "node:net";
import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";
import {
  blurtListening,
  consumeBlurtVoiceShortcut,
  exchange,
  openConnection,
  readBlurtEndpoint,
} from "./blurtVoice.ts";

/**
 * Blurt mode's handoff (Blurt docs/AGENT_MCP.md, "Blurt mode handoff"). While Blurt mode is on
 * and this IDE is in front, Blurt gives the spoken request to the IDE instead of reading the
 * screen; the selected thread's agent answers and Blurt speaks the reply. The connection never
 * uses the microphone, so it runs beside voice mode, one per window.
 */
const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const Turn = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const ErrorReply = Schema.Struct({ error: Schema.String });
const Ready = Schema.Struct({ ok: Schema.Literal(true) });
const Handed = Schema.Struct({
  request: Schema.String.check(Schema.isMaxLength(8_000)),
  turn: Turn,
});
// Blurt answers a wait with the new Blurt mode state when it switches, so the button follows.
const ModeChanged = Schema.Struct({ mode: Schema.Boolean });
const Result = Schema.Union([ErrorReply, Ready, Handed, ModeChanged]);
const decodeResult = Schema.decodeUnknownSync(Schema.fromJsonString(Result));
const decode = (line: string) => {
  try {
    return decodeResult(line);
  } catch {
    return { error: "Blurt returned an invalid reply." };
  }
};

type Handoff = {
  id: string;
  senderId: number;
  socket: NodeNet.Socket;
  busy: boolean;
  detach: () => void;
};
const handoffs = new Map<string, Handoff>();
const opening = new Set<string>();

function close(handoff: Handoff) {
  handoff.detach();
  handoff.socket.destroy();
  if (handoffs.get(handoff.id) === handoff) handoffs.delete(handoff.id);
}

/** A wait has no deadline from Blurt; this only frees a socket nobody used all day. */
const WAIT_MS = 12 * 60 * 60 * 1000;

export const openBlurtModeHandoff = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_BLURT_MODE_HANDOFF_CHANNEL,
  payload: Id,
  result: Schema.Union([Ready, ErrorReply]),
  handler: Effect.fn("desktop.ipc.blurtModeHandoff.open")(function* (id, event) {
    const platform = yield* HostProcess.Platform;
    return yield* Effect.promise(async () => {
      if (platform !== "darwin" || !event) return { error: "Blurt mode needs the Mac app." };
      if (handoffs.has(id) || opening.has(id)) {
        return { error: "This Blurt mode handoff is already open." };
      }
      const sender = Electron.webContents.fromId(event.sender.id);
      if (!sender) return { error: "The IDE window is no longer available." };
      opening.add(id);
      let endpoint: ReturnType<typeof readBlurtEndpoint>;
      try {
        // Never launches Blurt: Blurt mode can only be on while Blurt is running.
        try {
          endpoint = readBlurtEndpoint();
        } catch (cause) {
          return { error: cause instanceof Error ? cause.message : "Blurt is not running." };
        }
        if (!(await blurtListening(endpoint.path))) return { error: "Blurt is not running." };
        if (sender.isDestroyed()) return { error: "The IDE window is no longer available." };
      } finally {
        opening.delete(id);
      }
      const socket = NodeNet.connect(endpoint.path);
      const onDestroyed = () => close(handoff);
      const handoff: Handoff = {
        id,
        senderId: event.sender.id,
        socket,
        busy: false,
        detach: () => sender.removeListener("destroyed", onDestroyed),
      };
      handoffs.set(id, handoff);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => close(handoff));
      sender.once("destroyed", onDestroyed);
      const reply = await exchange(
        socket,
        { client: "screddy-ide-blurt-mode", token: endpoint.token },
        4_000,
        decode,
      );
      if ("ok" in reply) return reply;
      close(handoff);
      return "error" in reply ? reply : { error: "Update Blurt to use Blurt mode in the IDE." };
    });
  }),
});

export const turnBlurtModeHandoff = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.TURN_BLURT_MODE_HANDOFF_CHANNEL,
  payload: Schema.Struct({
    id: Id,
    request: Schema.Union([
      Schema.Struct({ action: Schema.Literal("wait") }),
      Schema.Struct({
        action: Schema.Literal("reply"),
        turn: Turn,
        text: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
      }),
      Schema.Struct({ action: Schema.Literal("failed"), turn: Turn }),
    ]),
  }),
  result: Result,
  handler: ({ id, request }, event) =>
    Effect.promise(async () => {
      const handoff = handoffs.get(id);
      if (!handoff || handoff.senderId !== event?.sender.id || handoff.busy) {
        return { error: "The Blurt mode handoff is unavailable." };
      }
      handoff.busy = true;
      // A reply returns once Blurt has spoken it, which can take a while for a long answer.
      const result = await exchange(
        handoff.socket,
        request,
        request.action === "wait" ? WAIT_MS : 300_000,
        decode,
      );
      handoff.busy = false;
      return result;
    }),
});

export const closeBlurtModeHandoff = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CLOSE_BLURT_MODE_HANDOFF_CHANNEL,
  payload: Id,
  result: Schema.Void,
  handler: (id, event) =>
    Effect.sync(() => {
      const handoff = handoffs.get(id);
      if (handoff && handoff.senderId === event?.sender.id) close(handoff);
    }),
});

const ModeReply = Schema.Union([ErrorReply, Schema.Struct({ on: Schema.Boolean })]);
const decodeModeReply = Schema.decodeUnknownSync(Schema.fromJsonString(ModeReply));
const decodeMode = (line: string) => {
  try {
    return decodeModeReply(line);
  } catch {
    return { error: "Blurt returned an invalid reply." };
  }
};

/** The voice button reads and switches Blurt mode over a short connection of its own. */
export const switchBlurtMode = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SWITCH_BLURT_MODE_CHANNEL,
  payload: Schema.Struct({
    on: Schema.optional(Schema.Boolean),
    fromShortcut: Schema.optional(Schema.Boolean),
  }),
  result: ModeReply,
  handler: Effect.fn("desktop.ipc.blurtModeHandoff.switch")(function* (
    { on, fromShortcut },
    event,
  ) {
    const platform = yield* HostProcess.Platform;
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.promise(async () => {
      if (platform !== "darwin" || !event) return { error: "Blurt mode needs the Mac app." };
      if (fromShortcut && !consumeBlurtVoiceShortcut(event.sender.id, now)) {
        return { error: "Press the Activate Jarvis shortcut again." };
      }
      let endpoint: ReturnType<typeof readBlurtEndpoint>;
      try {
        // Turning it on starts a closed Blurt in the background; reading never launches it.
        if (on === true) {
          endpoint = await openConnection(AbortSignal.timeout(15_000));
        } else {
          endpoint = readBlurtEndpoint();
          if (!(await blurtListening(endpoint.path))) return { on: false };
        }
      } catch (cause) {
        return {
          error:
            cause instanceof Error && !("code" in cause)
              ? cause.message
              : "Install the Blurt Mac app.",
        };
      }
      const socket = NodeNet.connect(endpoint.path);
      socket.on("error", () => socket.destroy());
      try {
        const auth = await exchange(
          socket,
          { client: "screddy-ide-blurt-mode", token: endpoint.token },
          4_000,
          decode,
        );
        if (!("ok" in auth))
          return "error" in auth ? auth : { error: "Update Blurt to use Blurt mode." };
        return await exchange(
          socket,
          on === undefined ? { action: "mode" } : { action: "mode", on },
          10_000,
          decodeMode,
        );
      } finally {
        socket.destroy();
      }
    });
  }),
});
