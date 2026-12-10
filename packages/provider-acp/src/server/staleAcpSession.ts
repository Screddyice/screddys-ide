import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import * as EffectAcpErrors from "effect-acp/errors";

const isAcpError = Schema.is(EffectAcpErrors.AcpError);

const RESUME_METHODS = new Set(["session/load", "session/resume"]);

/**
 * A deleted ACP session should be replaced with session/new. Auth failures
 * stay failures: a new session would not sign the user in. A bare internal
 * error is not enough, because -32603 is also used for unrelated failures.
 * Grok reports a missing session as -32603 "Path not found."
 */
export function staleAcpSessionError(
  cause: Cause.Cause<unknown>,
): EffectAcpErrors.AcpError | undefined {
  let stale: EffectAcpErrors.AcpError | undefined;
  for (const reason of cause.reasons) {
    const value = Cause.isFailReason(reason)
      ? reason.error
      : Cause.isDieReason(reason)
        ? reason.defect
        : undefined;
    if (!isAcpError(value)) continue;
    if (value._tag === "AcpRequestError" && value.code === -32000) return undefined;
    if (isMissingAcpSession(value)) stale = value;
  }
  return stale;
}

function isMissingAcpSession(error: EffectAcpErrors.AcpError): boolean {
  const method = "method" in error && typeof error.method === "string" ? error.method : undefined;
  if (method !== undefined && RESUME_METHODS.has(method)) return true;
  if (error._tag !== "AcpRequestError") return false;
  if (error.code === -32002) return true;
  return (
    error.code === -32603 && /path not found|session not found|no such session/i.test(error.message)
  );
}
