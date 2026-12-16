import type { ThreadPullRequestLink } from "@t3tools/contracts";
import {
  threadMentionFinder,
  type ThreadMentionFinder,
} from "@t3tools/client-runtime/thread-mention-links";
import type { PluggableList } from "unified";
import type { TimelineEntry } from "../../session-logic";
import { remarkPullRequestAutolinks } from "../pullRequest/pullRequestMarkdown.logic";

// A list that keeps its identity keeps its markdown renderer and parse cache.
const pluginLists = new WeakMap<ThreadMentionFinder, PluggableList>();

/** Markdown plugins that link what a thread's replies name in plain words; see threadMentionFinder. */
export function threadMentionPlugins(
  entries: ReadonlyArray<TimelineEntry>,
  pullRequests: ReadonlyArray<ThreadPullRequestLink>,
): PluggableList {
  const autolinks = threadMentionFinder(
    entries.flatMap((entry) => (entry.kind === "message" ? [entry.message] : [])),
    pullRequests.map(({ url }) => url),
  );
  let plugins = pluginLists.get(autolinks);
  if (plugins === undefined) {
    plugins = [[remarkPullRequestAutolinks, { autolinks }]];
    pluginLists.set(autolinks, plugins);
  }
  return plugins;
}
