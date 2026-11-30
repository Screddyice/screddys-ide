// @effect-diagnostics nodeBuiltinImport:off -- The test stands up a real loopback provider and token file.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import { ServerConfig } from "../config.ts";
import { layerInProcessMcpServer, toolkitRegistration } from "./McpHttpServer.ts";
import { McpInvocationContext, type McpCapability } from "./McpInvocationContext.ts";
import * as ContextProvider from "./toolkits/contextProvider.ts";

const clientInfo = { name: "context-provider-test", version: "1.0.0" };
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo,
  protocolVersion: "2025-06-18",
  initializePayload: { protocolVersion: "2025-06-18", clientInfo, capabilities: {} },
  getClient: Effect.die("not used"),
});

const testLayer = toolkitRegistration(ContextProvider.toolkit, ContextProvider.layer).pipe(
  Layer.provideMerge(layerInProcessMcpServer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "context-provider-test-" })),
  Layer.provide(NodeServices.layer),
);

const call = Effect.gen(function* () {
  const mcp = yield* McpServer.McpServer;
  return yield* mcp.callTool({ name: "shawn_context_now", arguments: {} }).pipe(
    Effect.provideService(McpSchema.McpServerClient, client),
    Effect.provideService(McpInvocationContext, {
      environmentId: EnvironmentId.make("context-test"),
      requestNamespace: "context-session",
      thread: {
        threadId: ThreadId.make("context-thread"),
        providerSessionId: "context-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set<McpCapability>(),
      issuedAt: 1,
    }),
  );
});

it("accepts loopback provider URLs only", () => {
  expect(ContextProvider.isLoopbackUrl("http://127.0.0.1:47831/v1/context")).toBe(true);
  expect(ContextProvider.isLoopbackUrl("http://localhost:1/v1/context")).toBe(true);
  expect(ContextProvider.isLoopbackUrl("https://example.com/v1/context")).toBe(false);
  expect(ContextProvider.isLoopbackUrl("http://10.0.0.2/v1/context")).toBe(false);
});

it.layer(testLayer)("shawn_context_now", (it) => {
  it.effect("says so when no provider is set up", () =>
    Effect.gen(function* () {
      const result = yield* call;
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({ available: false, context: null });
    }),
  );

  it.effect("reads the provider's curated context with its token", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      let seenAuth = "";
      const server = NodeHttp.createServer((request, response) => {
        seenAuth = request.headers.authorization ?? "";
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            context: { type: "example.context", pressing: [{ title: "Review a PR" }] },
          }),
        );
      });
      const port = yield* Effect.promise(
        () =>
          new Promise<number>((resolve) =>
            server.listen(0, "127.0.0.1", () =>
              resolve((server.address() as { port: number }).port),
            ),
          ),
      );
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ctx-token-"));
      const tokenFile = NodePath.join(dir, "token");
      NodeFS.writeFileSync(tokenFile, "test-token\n");
      NodeFS.mkdirSync(config.baseDir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(config.baseDir, ContextProvider.CONTEXT_PROVIDER_FILE),
        JSON.stringify({ url: `http://127.0.0.1:${port}/v1/context`, tokenFile }),
      );
      const result = yield* call;
      server.close();
      expect(seenAuth).toBe("Bearer test-token");
      expect(result.structuredContent).toMatchObject({
        available: true,
        context: { type: "example.context" },
      });
    }),
  );
});
