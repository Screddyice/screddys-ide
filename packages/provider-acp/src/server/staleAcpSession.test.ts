import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

import * as EffectAcpErrors from "effect-acp/errors";

import { staleAcpSessionError } from "./staleAcpSession.ts";

const pathNotFound = new EffectAcpErrors.AcpRequestError({
  code: -32603,
  errorMessage: "Path not found.",
  data: { code: "not_found", detail: "gone" },
});

const loadFailure = EffectAcpErrors.AcpRequestError.fromProtocolError(
  { code: -32603, message: "Path not found." },
  { method: "session/load" },
);

it.effect("replaces a session/load failure even when a defect is also present", () =>
  Effect.sync(() => {
    const cause = Cause.combine(Cause.fail(loadFailure), Cause.die(new Error("stderr")));
    assert.strictEqual(staleAcpSessionError(cause), loadFailure);
  }),
);

it.effect("replaces Grok's Path not found error when the RPC method was dropped", () =>
  Effect.sync(() => {
    assert.strictEqual(staleAcpSessionError(Cause.fail(pathNotFound)), pathNotFound);
  }),
);

it.effect("does not replace a generic internal error or an auth failure", () =>
  Effect.sync(() => {
    assert.isUndefined(
      staleAcpSessionError(
        Cause.fail(EffectAcpErrors.AcpRequestError.internalError("Internal error")),
      ),
    );
    assert.isUndefined(
      staleAcpSessionError(
        Cause.fail(
          EffectAcpErrors.AcpRequestError.fromProtocolError(
            { code: -32000, message: "Authentication required" },
            { method: "session/load" },
          ),
        ),
      ),
    );
    assert.isUndefined(staleAcpSessionError(Cause.die(new Error("Path not found."))));
  }),
);

it.effect("replaces a resource-not-found resume and a session/resume failure", () =>
  Effect.sync(() => {
    const missing = EffectAcpErrors.AcpRequestError.resourceNotFound("Resource not found");
    const resume = EffectAcpErrors.AcpRequestError.fromProtocolError(
      { code: -32603, message: "gone" },
      { method: "session/resume" },
    );
    assert.strictEqual(staleAcpSessionError(Cause.fail(missing)), missing);
    assert.strictEqual(staleAcpSessionError(Cause.fail(resume)), resume);
  }),
);
