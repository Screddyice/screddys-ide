// @effect-diagnostics nodeBuiltinImport:off -- Tests stand up loopback HTTP servers and temp token files.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vitest";

import { browsingFallbackResultHandler } from "./browsingFallbackCallback.ts";
import { PLAIN_HANDOFF_TEXT } from "./browsingFallback.ts";
import {
  BROWSING_FALLBACK_FILE,
  callHypercrawl,
  handoffToGrokBot,
  hypercrawlToolName,
  isLoopbackUrl,
  parseBrowsingFallbackConfig,
  postNotify,
  readBrowsingFallbackConfig,
} from "./browsingFallbackLive.ts";

function listen(
  handler: NodeHttp.RequestListener,
): Promise<{ port: number; close: () => void; server: NodeHttp.Server }> {
  const server = NodeHttp.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ port, server, close: () => server.close() });
    });
  });
}

function tempToken(contents: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "browse-fallback-"));
  const file = NodePath.join(dir, "token");
  NodeFS.writeFileSync(file, contents);
  return file;
}

describe("browsing-fallback.json", () => {
  it("accepts https endpoints with absolute token files and loopback notify", () => {
    const tokenFile = tempToken("secret\n");
    const config = parseBrowsingFallbackConfig(
      JSON.stringify({
        hypercrawl: { url: "https://hypercrawl.example/mcp", tokenFile },
        grokBotWebhook: { url: "https://routines.example/hook", tokenFile },
        notifyUrl: "http://127.0.0.1:4319/notify",
        callbackUrl: "http://127.0.0.1:3773/internal/browsing-fallback/result",
      }),
    );
    expect(config?.hypercrawl?.url).toBe("https://hypercrawl.example/mcp");
    expect(config?.notifyUrl).toContain("127.0.0.1");
  });

  it("rejects a non-loopback notify URL or a relative token file", () => {
    const tokenFile = tempToken("secret");
    expect(
      parseBrowsingFallbackConfig(
        JSON.stringify({
          notifyUrl: "https://example.com/notify",
          grokBotWebhook: { url: "https://x.example", tokenFile },
        }),
      ),
    ).toBeNull();
    expect(
      parseBrowsingFallbackConfig(
        JSON.stringify({
          hypercrawl: { url: "https://hypercrawl.example/mcp", tokenFile: "token" },
        }),
      ),
    ).toBeNull();
  });

  it("returns null when the config file is missing", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "browse-fallback-missing-"));
    expect(readBrowsingFallbackConfig(dir)).toBeNull();
    expect(BROWSING_FALLBACK_FILE).toBe("browsing-fallback.json");
  });

  it("only treats loopback http URLs as local", () => {
    expect(isLoopbackUrl("http://127.0.0.1:3773/internal/browsing-fallback/result")).toBe(true);
    expect(isLoopbackUrl("https://example.com")).toBe(false);
  });
});

describe("HyperCrawl client", () => {
  it("picks acquire for navigation and agent for page actions", () => {
    expect(hypercrawlToolName("navigate")).toBe("hypercrawl_acquire");
    expect(hypercrawlToolName("open")).toBe("hypercrawl_acquire");
    expect(hypercrawlToolName("click")).toBe("hypercrawl_agent");
  });

  it("reports a missing tool when the token file is empty", async () => {
    const result = await callHypercrawl(
      { operation: "navigate", threadKey: "t", url: "https://example.com", goal: "open it" },
      { url: "http://127.0.0.1:1/mcp", tokenFile: tempToken("") },
    );
    expect(result).toEqual({ ok: false, stuck: "missing-tool" });
  });

  it("calls the MCP tools/call endpoint and returns page data", async () => {
    let seen = "";
    const { port, close } = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        seen = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: {
              structuredContent: {
                url: "https://example.com",
                title: "Example",
                markdown: "Hello",
              },
            },
          }),
        );
      });
    });
    const result = await callHypercrawl(
      { operation: "navigate", threadKey: "t", url: "https://example.com", goal: "open it" },
      { url: `http://127.0.0.1:${port}/mcp`, tokenFile: tempToken("hc-token") },
    );
    close();
    expect(result).toEqual({
      ok: true,
      url: "https://example.com",
      title: "Example",
      markdown: "Hello",
      data: undefined,
    });
    expect(seen).toContain("hypercrawl_acquire");
    expect(seen).not.toContain("hc-token");
  });
});

describe("Grok Bot webhook handoff and callback", () => {
  it("posts the handoff payload, then returns the loopback callback result", async () => {
    let resolvePayload!: (value: Record<string, unknown>) => void;
    const payloadPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolvePayload = resolve;
    });
    const { port, close } = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        resolvePayload(payload);
      });
    });
    const pending = handoffToGrokBot(
      {
        operation: "navigate",
        threadKey: "thread-1",
        url: "https://example.com",
        goal: "Open the page.",
      },
      { url: `http://127.0.0.1:${port}/hook`, tokenFile: tempToken("sender-key") },
      "http://127.0.0.1:3773/internal/browsing-fallback/result",
      60_000,
    );
    const payload = await payloadPromise;
    expect(payload.kind).toBe("ide-browse-fallback");
    const callback = payload.callback as { token: string };
    const requestId = payload.requestId as string;
    expect(
      browsingFallbackResultHandler(
        "127.0.0.1",
        JSON.stringify({ requestId, token: "wrong-token", ok: true, title: "Nope" }),
      ).status,
    ).toBe(403);
    const accepted = browsingFallbackResultHandler(
      "127.0.0.1",
      JSON.stringify({
        requestId,
        token: callback.token,
        ok: true,
        title: "Example",
        markdown: "From Grok Bot",
        summary: "Opened the page.",
        url: "https://example.com",
      }),
    );
    expect(accepted.status).toBe(200);
    const result = await pending;
    close();
    expect(result).toMatchObject({ ok: true, title: "Example", markdown: "From Grok Bot" });
  });

  it("rejects an unknown callback request", () => {
    expect(
      browsingFallbackResultHandler(
        "127.0.0.1",
        JSON.stringify({ requestId: "missing", token: "nope" }),
      ).status,
    ).toBe(404);
  });
});

describe("notify", () => {
  it("posts the plain handoff text to a loopback notify URL", async () => {
    let body = "";
    const { port, close } = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk as Buffer));
      req.on("end", () => {
        body = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "sent" }));
      });
    });
    await postNotify(`http://127.0.0.1:${port}/notify`, PLAIN_HANDOFF_TEXT);
    close();
    expect(JSON.parse(body)).toEqual({ text: PLAIN_HANDOFF_TEXT, source: "browsing-fallback" });
  });
});

describe("result callback access", () => {
  it("refuses non-loopback callers and bad bodies", () => {
    expect(
      browsingFallbackResultHandler("10.0.0.5", JSON.stringify({ requestId: "a", token: "b" }))
        .status,
    ).toBe(403);
    expect(browsingFallbackResultHandler("::ffff:127.0.0.1", "not json").status).toBe(400);
  });
});
