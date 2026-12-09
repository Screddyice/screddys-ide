import { assert, it } from "@effect/vitest";

import { devinSessionModeForPolicy } from "./devinAcp.ts";

const policy = { runtimeMode: "auto-accept-edits", interactionMode: "default", cwd: null } as const;
const modes = ["accept-edits", "smart", "ask", "plan", "bypass"];

it("starts Devin in bypass unless it lacks the mode or a ceiling or explicit policy confines it", () => {
  assert.strictEqual(devinSessionModeForPolicy(policy, modes), "bypass");
  assert.strictEqual(
    devinSessionModeForPolicy({ ...policy, maxRuntimeMode: "full-access" }, modes),
    "bypass",
  );
  assert.strictEqual(devinSessionModeForPolicy(policy, ["accept-edits"]), undefined);
  assert.strictEqual(
    devinSessionModeForPolicy({ ...policy, maxRuntimeMode: "auto-accept-edits" }, modes),
    undefined,
  );
  assert.strictEqual(
    devinSessionModeForPolicy({ ...policy, sandboxPolicy: "read-only" }, modes),
    undefined,
  );
  assert.strictEqual(
    devinSessionModeForPolicy({ ...policy, approvalPolicy: "on-request" }, modes),
    undefined,
  );
});
