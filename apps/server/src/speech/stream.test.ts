import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ThreadVoiceEvent,
  CloudSpeechError,
  SpeechStreamEvent,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
} from "@t3tools/contracts";
import type { CloudSpeech } from "./CloudSpeech.ts";
import type { SpeechService, SpeechStream } from "./SpeechService.ts";
import { runSpeechSocket } from "./stream.ts";
import type * as NetAddress from "effect/net/NetAddress";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechStreamEvent));

function client(url: string) {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS })),
  );
  const events: SpeechStreamEvent[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SpeechStreamEvent>> | undefined;
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else events.push(event);
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Speech socket failed.")));
  socket.addEventListener("close", () => waiter?.reject(new Error("Speech socket closed.")));
  return {
    socket,
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<SpeechStreamEvent>();
      return waiter.promise;
    },
  };
}

const withServer = Effect.fn("test.speech.withServer")(function* (
  startStream: SpeechService["Service"]["startStream"],
  run: (url: string) => Promise<void>,
  cloud?: Pick<CloudSpeech["Service"], "openVoice">,
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* runSpeechSocket(socket, { startStream }, cloud).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

it.live("acknowledges binary audio and returns the finalized transcript over a real socket", () => {
  const closed = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.sync(() => {
        received.push(
          new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
        );
        return { revision: received.length, text: { committed: "hello ", tentative: "world" } };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "hello world";
    }),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        for (const value of [0.25, 0.5]) {
          connection.socket.send(new Float32Array([value]));
          expect(await connection.next()).toMatchObject({
            type: "update",
            text: { tentative: "world" },
          });
        }
        connection.socket.send(JSON.stringify({ type: "finish" }));
        expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("releases in-flight inference after disconnect", () => {
  const feeding = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stream: SpeechStream = {
    feed: () => Effect.sync(() => feeding.resolve()).pipe(Effect.andThen(Effect.never)),
    finish: Effect.succeed("unexpected"),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        await connection.next();
        connection.socket.send(new Float32Array([0.25]));
        await feeding.promise;
        connection.socket.close();
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("processes pipelined audio before the finish command", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
          0,
          true,
        );
        received.push(value);
        if (received.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: received.length, text: null };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "done";
    }),
  };
  return withServer(
    () => Effect.succeed(stream),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(new Float32Array([0.25]));
        await firstFeed.promise;
        connection.socket.send(new Float32Array([0.5]));
        connection.socket.send(JSON.stringify({ type: "finish" }));
        releaseFirst.resolve();
        expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
        expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
        expect(await connection.next()).toEqual({ type: "finished", text: "done" });
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

function voiceClient(url: string) {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ type: "conversation", provider: "xai" })),
  );
  const decode = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadVoiceEvent));
  const frames: unknown[] = [];
  let ready = Promise.withResolvers<void>();
  socket.addEventListener("message", ({ data }) => {
    frames.push(data instanceof ArrayBuffer ? new Uint8Array(data) : decode(data));
    ready.resolve();
  });
  socket.addEventListener("close", () => ready.resolve());
  return {
    socket,
    async next() {
      if (!frames.length) await ready.promise;
      ready = Promise.withResolvers<void>();
      return frames.shift();
    },
  };
}

it.live("rejects missing voice access before inviting microphone audio", () =>
  withServer(
    () => Effect.die("unexpected dictation"),
    async (url) => {
      const client = voiceClient(url);
      try {
        expect(await client.next()).toMatchObject({
          type: "error",
          message: expect.stringContaining("xAI voice requires a separate API key"),
        });
      } finally {
        client.socket.close();
      }
    },
    {
      openVoice: (provider) =>
        Effect.fail(new CloudSpeechError({ provider, reason: "missing-key" })),
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("delivers voice frames in order across a real socket and releases the provider", () => {
  const closed = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  let n = 0;
  const writes: unknown[] = [];
  return withServer(
    () => Effect.die("unexpected dictation"),
    async (url) => {
      const client = voiceClient(url);
      try {
        expect(await client.next()).toEqual({ type: "ready" });
        client.socket.send(new Uint8Array([1, 2]));
        client.socket.send(JSON.stringify({ type: "commit" }));
        expect(await client.next()).toEqual({ type: "transcript", text: "Build" });
        client.socket.send(JSON.stringify({ type: "reply", text: "Done" }));
        expect(await client.next()).toEqual(new Uint8Array([3, 4]));
        expect(await client.next()).toEqual({ type: "spoken" });
        expect(writes).toEqual([
          new Uint8Array([1, 2]),
          { type: "commit" },
          { type: "reply", text: "Done" },
        ]);
      } finally {
        client.socket.close();
      }
      await closed.promise;
    },
    {
      openVoice: (provider) =>
        Effect.acquireRelease(
          Effect.succeed({
            next: Effect.suspend<ThreadVoiceEvent | Uint8Array, never, never>(() => {
              switch (n++) {
                case 0:
                  return Effect.succeed({ type: "ready" } as const);
                case 1:
                  return Effect.promise(async () => {
                    await committed.promise;
                    return { type: "transcript", text: "Build" } as const;
                  });
                case 2:
                  return Effect.promise(async () => {
                    await answered.promise;
                    return new Uint8Array([3, 4]);
                  });
                case 3:
                  return Effect.succeed({ type: "spoken" } as const);
                default:
                  return Effect.never;
              }
            }),
            write: (frame) => {
              if (provider !== "xai") throw new Error("wrong provider");
              writes.push(frame);
              if (frame instanceof Uint8Array) return;
              if (frame.type === "commit") committed.resolve();
              else answered.resolve();
            },
          }),
          () => Effect.sync(() => closed.resolve()),
        ),
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});
