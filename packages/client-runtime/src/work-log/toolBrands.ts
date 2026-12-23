import type { ToolActivityIcon, ToolActivitySource } from "@t3tools/contracts";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";

import { CLAUDE_MEM_URL } from "../threadMentionLinks.ts";

// Claude-Mem is installed as a plugin, a hosted connector and a read-only bridge, each with its
// own server name, so without this one thread shows it as several unrelated tools.
const CLAUDE_MEM_SERVERS = new Set(["claude-mem", "cmem", "mcp-search", "screddy-memory"]);

const BRAND_PAGES: ReadonlyArray<readonly [name: RegExp, pageUrl: string]> = [
  [/^composio\b/u, "https://composio.dev/"],
  [/^clean$/u, "https://tryclean.ai/"],
  [/^hyperscale\b/u, "https://hyperscaleos.com/"],
  [/^(?:hypercrawl|nebos|team-nebula)\b/u, "https://teamnebula.ai/"],
  [/^apollo\.io$/u, "https://apollo.io/"],
];

function brandLogo(pageUrl: string): ToolActivityIcon | undefined {
  const logoUrl = faviconUrlForOrigin(pageUrl, 64);
  return logoUrl ? { _tag: "themed-logo", logoUrl } : undefined;
}

const withLogo = (source: ToolActivitySource, icon: ToolActivityIcon | undefined) =>
  icon ? { ...source, icon } : source;

const slug = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/gu, "-");

// `plugin_<plugin>_<server>` is how Claude Code names a plugin's server.
const serverSlug = (value: string) => slug(value.replace(/^mcp:/u, "").replace(/^plugin_/u, ""));

const isClaudeMem = (value: string) => {
  const server = serverSlug(value);
  return CLAUDE_MEM_SERVERS.has(server) || server.startsWith("claude-mem-");
};

/**
 * Gives a tool the logo its server did not send. Read when a row is drawn rather than when the
 * step is saved, so threads from before a brand was known show it too.
 */
export function brandToolSource(
  source: ToolActivitySource | undefined,
  toolName: string | undefined,
): ToolActivitySource | undefined {
  // Some providers save only `server__tool`, without a source.
  const server = source ? undefined : /^(?:mcp__)?(.+?)__/u.exec(toolName ?? "")?.[1];
  if (source ? isClaudeMem(source.key) || isClaudeMem(source.name) : server && isClaudeMem(server))
    return withLogo(
      { key: "mcp:claude-mem", name: "Claude-Mem", kind: "integration" },
      source?.icon ?? brandLogo(CLAUDE_MEM_URL),
    );
  if (source?.kind !== "integration" || source.icon) return source;
  const names = [serverSlug(source.key), slug(source.name)];
  const pageUrl = BRAND_PAGES.find(([brand]) => names.some((name) => brand.test(name)))?.[1];
  return withLogo(source, pageUrl ? brandLogo(pageUrl) : undefined);
}
