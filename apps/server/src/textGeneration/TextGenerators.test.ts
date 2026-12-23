import { it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceId,
  type TextGeneratorConfig,
} from "@t3tools/contracts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import { parseFollowUpDraft } from "@t3tools/shared/followUpSuggestion";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";

import { parseDrafts } from "../selfPrompt/SelfPromptCore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { SECRET_REDACTED } from "../settingsSecrets.ts";
import * as TextGenerators from "./TextGenerators.ts";

const ID = ProviderInstanceId.make("router");

const layer = (generator: Partial<TextGeneratorConfig>, policy?: ManagedPolicySummary) =>
  Layer.effect(TextGenerators.TextGenerators, TextGenerators.make).pipe(
    Layer.provideMerge(
      ServerSettings.layerTest(
        {
          textGenerators: {
            [ID]: { kind: "openaiCompatible", baseUrl: "https://api.test/v1", ...generator },
          },
        },
        policy,
      ),
    ),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
  );

const request = {
  operation: "generateThreadTitle",
  cwd: "/unused",
  prompt: "Name this thread.",
  outputSchema: Schema.Struct({ title: Schema.String }),
  modelSelection: { instanceId: ID, model: "some/model" },
} as const;

it.effect.each([
  {
    kind: "openaiCompatible",
    path: "/v1/chat/completions",
    auth: ["authorization", "Bearer secret"],
    reply: { choices: [{ finish_reason: "stop", message: { content: '{"title":"Fix login"}' } }] },
  },
  {
    kind: "anthropic",
    path: "/v1/messages",
    auth: ["x-api-key", "secret"],
    reply: { stop_reason: "end_turn", content: [{ type: "text", text: '{"title":"Fix login"}' }] },
  },
] as const)("$kind generates structured text with its API's request shape", (api) =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe(api.path);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get(api.auth[0])).toBe(api.auth[1]);
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("some/model");
      expect(body.messages).toEqual([{ role: "user", content: "Name this thread." }]);
      if (api.kind === "openaiCompatible") {
        expect(body.response_format).toEqual({
          type: "json_schema",
          json_schema: {
            name: "generateThreadTitle",
            strict: true,
            schema: toJsonSchemaObject(request.outputSchema),
          },
        });
      } else {
        expect(body.response_format).toBeUndefined();
      }
      return Response.json(api.reply);
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ kind: api.kind, apiKey: "secret" })),
    );
    const run = yield* generators.runner(ID);
    expect(run).toBeDefined();
    const result = yield* run!(request).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(result).toEqual({ title: "Fix login" });
    expect(yield* generators.runner(ProviderInstanceId.make("codex"))).toBeUndefined();

    upstream.mockResolvedValueOnce(
      Response.json({ error: { message: "Incorrect API key provided" } }, { status: 401 }),
    );
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toMatch(/rejected the API key: Incorrect API key provided$/);
  }),
);

it.effect("a turned-off text generator fails instead of calling its API", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>();
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ enabled: false, label: "OpenRouter" })),
    );
    const run = yield* generators.runner(ID);
    const failure = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(failure.detail).toBe("OpenRouter is off. Turn it on in Settings → Providers.");
    expect(upstream).not.toHaveBeenCalled();
  }),
);

it.effect("lists models once per config, following Anthropic pagination, until refreshed", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (url) => {
      const parsed = new URL(String(url));
      expect(parsed.pathname).toBe("/v1/models");
      return parsed.searchParams.get("after_id") === "claude-b"
        ? Response.json({ data: [{ id: "claude-a" }], has_more: false })
        : Response.json({
            data: [{ id: "claude-b", display_name: "Claude B" }],
            has_more: true,
            last_id: "claude-b",
          });
    });
    const program = Effect.gen(function* () {
      const generators = yield* TextGenerators.TextGenerators;
      const settings = yield* ServerSettings.ServerSettingsService;
      const list = (refresh?: boolean) =>
        generators
          .listModels({ id: ID, ...(refresh ? { refresh } : {}) })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect((yield* list()).models).toEqual([
        { id: "claude-a", name: "claude-a" },
        { id: "claude-b", name: "Claude B" },
      ]);
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(2);

      yield* list(true);
      expect(upstream).toHaveBeenCalledTimes(4);

      yield* settings.updateSettings({
        textGenerators: {
          [ID]: {
            kind: "anthropic",
            baseUrl: "https://api.test/v1",
            apiKey: "rotated",
            enabled: true,
          },
        },
      });
      yield* list();
      expect(upstream).toHaveBeenCalledTimes(6);
    });
    yield* program.pipe(Effect.provide(layer({ kind: "anthropic", apiKey: "secret" })));
  }),
);

it.effect("checks unsaved settings, keeping the saved key behind a redaction marker", () =>
  Effect.gen(function* () {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return String(url).endsWith("/chat/completions")
        ? Response.json({
            model: JSON.parse(String(init?.body)).model,
            choices: [{ finish_reason: "stop", message: { content: "OK" } }],
          })
        : Response.json({ data: [{ id: "model-a" }] });
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "saved-key" })),
    );
    const list = (id: string, config: Partial<TextGeneratorConfig>) =>
      generators
        .listModels({
          id: ProviderInstanceId.make(id),
          config: {
            kind: "openaiCompatible",
            baseUrl: "https://new.test/v1",
            apiKey: "",
            enabled: true,
            ...config,
          },
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    expect((yield* list("draft", { apiKey: "typed-key" })).models).toEqual([
      { id: "model-a", name: "model-a" },
    ]);
    yield* list(ID, { apiKey: SECRET_REDACTED });
    expect(seen).toEqual([
      { url: "https://new.test/v1/models", auth: "Bearer typed-key" },
      { url: "https://new.test/v1/models", auth: "Bearer saved-key" },
    ]);

    // Listing alone proves nothing about the key on some APIs; a test asks the model itself.
    const tested = yield* generators
      .listModels({ id: ID, test: true, model: "chosen/model" })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(tested.testedModel).toBe("chosen/model");
    expect(seen.at(-1)).toEqual({
      url: "https://api.test/v1/chat/completions",
      auth: "Bearer saved-key",
    });

    // An allow-list names agent drivers only, so no unsaved config may reach an API either.
    const managed = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(
        layer(
          { apiKey: "saved-key" },
          {
            organization: "Example Corp",
            lockedSettings: [],
            limits: {
              providers: {
                allowedDrivers: [ProviderDriverKind.make("codex")],
                lockedInstanceFields: {},
              },
            },
          },
        ),
      ),
    );
    const requestsBefore = seen.length;
    const refused = yield* managed
      .listModels({
        id: ProviderInstanceId.make("draft"),
        config: {
          kind: "openaiCompatible",
          baseUrl: "https://new.test/v1",
          apiKey: "k",
          enabled: true,
        },
        test: true,
      })
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.flip);
    expect(refused.detail).toContain("policy");
    expect(seen).toHaveLength(requestsBefore);
  }),
);

const GROK_PROXY_URL = "http://127.0.0.1:18656/v1";
const GROK_PROXY_MODEL = "grok-4.20-0309-non-reasoning";

const transcriptionRequest = {
  operation: "generateTranscriptionPostProcessing" as const,
  cwd: "/unused",
  prompt: "Draft the next prompt.",
  outputSchema: TextGenerationOperations.TranscriptionPostProcessingOutput,
  modelSelection: { instanceId: ID, model: GROK_PROXY_MODEL },
};

const billingThread = {
  goal: "Fix the November invoice totals",
  title: "Billing date parsing",
  lastUserPrompt: "The November invoices are off by a day. Can you fix the totals?",
  lastAssistant:
    "The billing suite is red. `src/billing/date.ts` throws when parsing 29 Feb in a non-leap year.",
  files: ["src/billing/date.ts", "src/billing/billing.test.ts"],
  errors: ["Expected 2024-02-29, received Invalid Date"],
} as const;

const chatReply = (content: string, status = 200) =>
  Response.json({ choices: [{ finish_reason: "stop", message: { content } }] }, { status });

it.effect("decodes a transcription object into drafts, NONE, and a follow-up prompt", () =>
  Effect.gen(function* () {
    const drafts = [
      "Tighten the billing page copy and name the done check",
      "Add the missing invoice total assertion in the billing test",
      "Record the date parser fix and rerun the billing suite",
    ];
    const replies = [
      JSON.stringify({ transcription: drafts.join("\n===\n") }),
      JSON.stringify({ transcription: "NONE" }),
      JSON.stringify({
        transcription: "Run the failing billing tests and fix the date parsing",
      }),
    ];
    const bodies: Array<{
      response_format?: { json_schema?: { strict?: boolean; schema?: unknown } };
    }> = [];
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const content = replies[bodies.length - 1] ?? "";
      return chatReply(content);
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "", baseUrl: GROK_PROXY_URL })),
    );
    const run = yield* generators.runner(ID);
    const drafted = yield* run!(transcriptionRequest).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    const none = yield* run!(transcriptionRequest).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    const followUp = yield* run!(transcriptionRequest).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );

    expect(parseDrafts(drafted.transcription, "Fix the billing page")).toEqual(drafts);
    expect(none.transcription).toBe("NONE");
    expect(parseFollowUpDraft(none.transcription, billingThread)).toBeNull();
    expect(parseFollowUpDraft(followUp.transcription, billingThread)).toBe(
      "Run the failing billing tests and fix the date parsing.",
    );
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body.response_format).toMatchObject({
        type: "json_schema",
        json_schema: {
          name: "generateTranscriptionPostProcessing",
          strict: true,
          schema: toJsonSchemaObject(transcriptionRequest.outputSchema),
        },
      });
    }
  }),
);

it.effect("wraps plain transcription text and retries when response_format is rejected", () =>
  Effect.gen(function* () {
    const calls: Array<{ status: number; format: boolean }> = [];
    const upstream = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { response_format?: unknown };
      const reject = calls.length === 0;
      calls.push({ status: reject ? 422 : 200, format: body.response_format !== undefined });
      if (reject) return Response.json({ detail: "unsupported" }, { status: 422 });
      return chatReply("Run the failing billing tests and fix the date parsing");
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "secret", baseUrl: GROK_PROXY_URL })),
    );
    const run = yield* generators.runner(ID);
    const wrapped = yield* run!(transcriptionRequest).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(wrapped.transcription).toBe("Run the failing billing tests and fix the date parsing");
    expect(parseFollowUpDraft(wrapped.transcription, billingThread)).toBe(
      "Run the failing billing tests and fix the date parsing.",
    );
    expect(calls).toEqual([
      { status: 422, format: true },
      { status: 200, format: false },
    ]);

    calls.length = 0;
    upstream.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { response_format?: unknown };
      calls.push({ status: 200, format: body.response_format !== undefined });
      return chatReply("NONE");
    });
    const plain = yield* run!(transcriptionRequest).pipe(
      Effect.provideService(FetchHttpClient.Fetch, upstream),
    );
    expect(plain.transcription).toBe("NONE");
    expect(parseFollowUpDraft(plain.transcription, billingThread)).toBeNull();
    expect(calls).toEqual([{ status: 200, format: true }]);
  }),
);

it.effect("keeps rejecting JSON that is not the operation schema", () =>
  Effect.gen(function* () {
    let calls = 0;
    const upstream = vi.fn<typeof fetch>(async () =>
      chatReply(JSON.stringify({ response: "Run the failing billing tests" })),
    );
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "secret" })),
    );
    const run = yield* generators.runner(ID);

    const wrongKey = yield* Effect.flip(
      run!(transcriptionRequest).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(wrongKey.detail).toMatch(/invalid structured output/);
    expect(upstream).toHaveBeenCalledTimes(1);

    calls = 0;
    upstream.mockImplementation(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { response_format?: unknown };
      if (body.response_format !== undefined) {
        return Response.json({ error: { message: "model_not_found" } }, { status: 400 });
      }
      return chatReply("should not retry");
    });
    const unrelated = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(unrelated.detail).toMatch(/HTTP 400: model_not_found/);
    expect(calls).toBe(1);

    calls = 0;
    upstream.mockImplementation(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { response_format?: unknown };
      if (body.response_format !== undefined) {
        return Response.json(
          { error: { message: "unsupported response_format" } },
          { status: 400 },
        );
      }
      return chatReply("plain text is not a title");
    });
    const title = yield* Effect.flip(
      run!(request).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
    );
    expect(title.detail).toMatch(/invalid structured output/);
    expect(calls).toBe(2);
  }),
);

it.effect("grok-proxy accepts an empty API key for the non-reasoning model", () =>
  Effect.gen(function* () {
    const seen: Array<{ url: string; auth: string | null; model: string }> = [];
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      seen.push({
        url: String(url),
        auth: new Headers(init?.headers).get("authorization"),
        model: body.model,
      });
      return chatReply(JSON.stringify({ title: "Proxy" }));
    });
    const generators = yield* TextGenerators.TextGenerators.pipe(
      Effect.provide(layer({ apiKey: "", baseUrl: GROK_PROXY_URL, label: "Grok proxy" })),
    );
    const run = yield* generators.runner(ID);
    const result = yield* run!({
      ...request,
      modelSelection: { instanceId: ID, model: GROK_PROXY_MODEL },
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    expect(result).toEqual({ title: "Proxy" });
    expect(seen).toEqual([
      {
        url: `${GROK_PROXY_URL}/chat/completions`,
        auth: null,
        model: GROK_PROXY_MODEL,
      },
    ]);
  }),
);
