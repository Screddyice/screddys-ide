import { describe, expect, it } from "@effect/vitest";

import { threadMentionFinder } from "./threadMentionLinks.ts";

const PR_12 = "https://github.com/team/repo/pull/12";

const linked = (url: string) => ({ url, source: "agent" as const });
const dismissed = (url: string) => ({ url, source: "stack-dismissed" as const });

const mentions = (text: string, urls: ReadonlyArray<string> = [PR_12]) =>
  threadMentionFinder([], urls.map(linked))(text).map((mention) => [mention.text, mention.url]);

describe("threadMentionFinder", () => {
  it("links a bare number to the pull request the thread already names", () => {
    expect(mentions("Merged #12, and PR #12 is live.")).toEqual([
      ["#12", PR_12],
      ["PR #12", PR_12],
    ]);
  });

  it("learns a pull request from a link in any message, whatever follows its number", () => {
    for (const text of [`Opened [#12](${PR_12}).`, `See ${PR_12}/files, please`, `**${PR_12}**`])
      expect(threadMentionFinder([{ text }])("Merged #12")).toMatchObject([{ url: PR_12 }]);
    expect(
      threadMentionFinder([{ text: "https://github.com/team/repo/issues/12" }])("Merged #12"),
    ).toEqual([]);
  });

  it("keeps one finder while the thread names the same pull requests", () => {
    const opened = { text: `Opened ${PR_12}` };
    const finder = threadMentionFinder([opened]);
    expect(threadMentionFinder([opened, { text: "Merged #12" }])).toBe(finder);
    expect(
      threadMentionFinder([opened], [linked("https://github.com/team/repo/pull/13")]),
    ).not.toBe(finder);
  });

  it("leaves numbers the thread never named, or named in two repositories, plain", () => {
    expect(mentions("Waiting on #13")).toEqual([]);
    expect(mentions("Merged #12", [PR_12, "https://github.com/team/other/pull/12"])).toEqual([]);
    expect(mentions("Merged #12", [PR_12, "https://github.com/Team/Repo/pull/12"])).toHaveLength(1);
  });

  it("ignores a pull request the thread dismissed from its stack", () => {
    const other = "https://github.com/team/other/pull/12";
    expect(threadMentionFinder([], [dismissed(PR_12)])("Merged #12")).toEqual([]);
    expect(threadMentionFinder([], [linked(PR_12), dismissed(other)])("Merged #12")).toMatchObject([
      { url: PR_12 },
    ]);
  });

  it("leaves numbers that belong to something else plain", () => {
    expect(mentions("other/repo#12 repo#12 &#12; /#12 #12px #123")).toEqual([]);
  });

  it("links Claude-Mem however it is spelled, but not paths or commands", () => {
    expect(
      mentions("Claude-Mem, claude mem and CMEM kept it.", []).map(([text, url]) => [text, url]),
    ).toEqual([
      ["Claude-Mem", "https://cmem.ai/"],
      ["claude mem", "https://cmem.ai/"],
      ["CMEM", "https://cmem.ai/"],
    ]);
    expect(
      mentions("~/.claude-mem/logs claude-mem:search cmem.ai cmem-pro claude memory", []),
    ).toEqual([]);
  });
});
