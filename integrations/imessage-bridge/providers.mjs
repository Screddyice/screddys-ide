// Which model the texting assistant runs on, switching on request ("use Claude") and falling
// back automatically when a provider can't open a session. Kept apart from core.mjs so the
// message-wording code and the provider path change independently.

/** The providers a text can name, in Screddy's provider-instance terms. */
export const PROVIDERS = {
  grok: { instanceId: "grok", model: "grok-4.7", label: "Grok" },
  claude: { instanceId: "claudeAgent", model: "claude-opus-5-5", label: "Claude" },
  cursor: { instanceId: "cursor", model: "default", label: "Cursor" },
  codex: { instanceId: "codex", model: "gpt-6.1-sol", label: "Codex" },
};

/** When the current provider can't start, try these in order. */
export const FALLBACK_ORDER = ["claude", "cursor"];

const ALIASES = {
  grok: "grok",
  xai: "grok",
  claude: "claude",
  anthropic: "claude",
  opus: "claude",
  sonnet: "claude",
  cursor: "cursor",
  codex: "codex",
  gpt: "codex",
  openai: "codex",
};

const SWITCH =
  /^(?:please\s+)?(?:(?:use|switch(?:\s+(?:over|it|back))?\s+to|change\s+to|move\s+(?:it\s+)?to|go\s+(?:back\s+)?(?:with|to)|try|run\s+(?:it\s+)?(?:on|with)|swap\s+to)\s+)(?:the\s+)?([a-z]+)\b([\s\S]*)$/i;

/**
 * The provider a text asks to switch to, or undefined. "Use Claude", "switch to cursor",
 * "use claude to fix the build" all switch; "use the claude thread" does not name a provider
 * switch on its own, so only a provider word right after the verb counts.
 */
export function parseProviderSwitch(text) {
  const match = SWITCH.exec(text.trim());
  if (!match) return undefined;
  const key = ALIASES[match[1].toLowerCase()];
  if (key === undefined) return undefined;
  // "use the claude thread" points at a chat, not a provider.
  if (/^\s*(?:thread|chat|tab|window|one|project|agent)s?\b/iu.test(match[2])) return undefined;
  const rest = match[2]
    .replace(/^[\s,.!:;-]+/u, "")
    .replace(/^(?:please|instead|now)\b[\s,.!]*/iu, "");
  return { provider: key, rest: rest.trim() };
}

/** Parses the JSON result line a `t3 thread … --json` printed, or undefined. */
export function runResult(stdout) {
  const last = (stdout ?? "").trim().split("\n").at(-1) ?? "";
  try {
    return last.startsWith("{") ? JSON.parse(last) : undefined;
  } catch {
    return undefined;
  }
}

const SESSION_FAILURE =
  /provider session|provider instance|open .*session|did not advertise|authentication required|not (?:signed|logged) in|ACP transport|ProviderSessionOpenError|ProviderAdapterOpenSessionError|spawn .*ENOENT|session\/(?:load|new)/i;

/** True when a finished run failed because its provider couldn't start, not because of the task. */
export function isProviderSessionFailure(ran) {
  const result = runResult(ran.stdout);
  if (result === undefined) return false;
  if (result.status !== "failed" && result.status !== "interrupted") return false;
  return typeof result.error === "string" && SESSION_FAILURE.test(result.error);
}

/** Provider key for a provider-instance id, such as "claudeAgent" -> "claude". */
export function providerKeyForInstance(instanceId) {
  return Object.keys(PROVIDERS).find((key) => PROVIDERS[key].instanceId === instanceId);
}

/** The keys to try after `failed`, best first, without repeats. */
export function fallbackChain(failed, order = FALLBACK_ORDER) {
  return order.filter((key, index) => key !== failed && order.indexOf(key) === index);
}

/** `--provider/--model` args for a provider key. */
export function providerArgs(key) {
  const provider = PROVIDERS[key];
  return provider ? ["--provider", provider.instanceId, "--model", provider.model] : [];
}

const listLabels = (keys) => {
  const labels = keys.map((key) => PROVIDERS[key]?.label ?? key);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
};

/** One plain sentence for a run that fell back. */
export function fallbackNote(failed, used) {
  const from = PROVIDERS[failed]?.label ?? "The usual model";
  return `${from} wasn't available, so ${PROVIDERS[used].label} answered this one.`;
}

/** One plain sentence when every provider failed. */
export function allProvidersFailedText(tried) {
  return `I couldn't reach ${listLabels(tried)} just now, so nothing ran. Text me again in a minute and I'll retry.`;
}

/** One plain sentence confirming a switch. */
export function switchedText(key) {
  return `Switched to ${PROVIDERS[key].label}. I'll keep using it until you say otherwise.`;
}

/** The provider key a provider-session failure names, such as "grok", or undefined. */
export function failedProviderKey(ran) {
  const error = runResult(ran.stdout)?.error ?? "";
  const match =
    /provider-instance:([A-Za-z0-9_]+)/u.exec(error) ??
    /open (?:provider instance )?([A-Za-z0-9_]+) (?:provider )?session/u.exec(error);
  if (!match) return undefined;
  return providerKeyForInstance(match[1]) ?? (PROVIDERS[match[1]] ? match[1] : undefined);
}
