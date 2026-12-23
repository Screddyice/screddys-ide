import type { ThreadPullRequestLink } from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";

import { sourceControlClients, type ReferenceAutolink } from "./sourceControlClients.ts";

export const CLAUDE_MEM_URL = "https://cmem.ai/";

export type ThreadMention = Omit<ReferenceAutolink, "kind">;
export type ThreadMentionFinder = (text: string) => ReadonlyArray<ThreadMention>;

const URL_PATTERN = /https?:\/\/[^\s<>()[\]"'`|\\]+/gu;

const urlsByMessage = new WeakMap<object, ReadonlyArray<string>>();

function pullRequestUrls(message: { readonly text: string }): ReadonlyArray<string> {
  let urls = urlsByMessage.get(message);
  if (urls === undefined) {
    urls = (message.text.match(URL_PATTERN) ?? [])
      .map((url) => url.replace(/[.,;:!?*_~]+$/u, ""))
      .filter((url) => sourceControlClients.parseChangeRequestUrl(url) !== null);
    urlsByMessage.set(message, urls);
  }
  return urls;
}

/**
 * The pull request each number means in a thread. A number the thread uses for two repositories
 * is left out, because a bare `#12` there could mean either.
 */
function pullRequestReferences(urls: Iterable<string>): ReadonlyMap<number, string> {
  const references = new Map<number, string>();
  const ambiguous = new Set<number>();
  for (const url of urls) {
    const parsed = sourceControlClients.parseChangeRequestUrl(url);
    if (parsed === null) continue;
    const { host, repository, number, repositoryUrl } = parsed.link;
    const page = parsed.definition.changeRequestUrl({
      host,
      repository,
      number,
      webUrl: repositoryUrl,
    });
    if (page === null) continue;
    const known = references.get(number);
    if (known === undefined) references.set(number, page);
    // Hosts ignore case in owner and repository names.
    else if (known.toLowerCase() !== page.toLowerCase()) ambiguous.add(number);
  }
  for (const number of ambiguous) references.delete(number);
  return references;
}

const MENTION =
  /(?<![\w./&#@\\-])(?:(?:PR )?#([1-9]\d*)(?!\w)|(?:claude[ -]?mem|cmem)(?![\w/-]|[.:]\w))/giu;

function findMentions(
  text: string,
  references: ReadonlyMap<number, string>,
): ReadonlyArray<ThreadMention> {
  const mentions: ThreadMention[] = [];
  for (const match of text.matchAll(MENTION)) {
    const url = match[1] === undefined ? CLAUDE_MEM_URL : references.get(Number(match[1]));
    if (url !== undefined)
      mentions.push({ index: match.index, text: match[0], label: match[0], url });
  }
  return mentions;
}

const MAX_FINDERS = 32;
const finders = new Map<string, ThreadMentionFinder>();

/**
 * Finds what a thread's replies name in plain words that the app can link and draw with a logo:
 * Claude-Mem, and the pull requests linked to the thread or written as links in its messages.
 * A thread that names the same pull requests gets the same finder, so rows can cache by it.
 */
export function threadMentionFinder(
  messages: ReadonlyArray<{ readonly text: string }>,
  links: ReadonlyArray<Pick<ThreadPullRequestLink, "url" | "source">> = [],
): ThreadMentionFinder {
  const references = pullRequestReferences([
    ...visibleThreadPullRequests(links).map((link) => link.url),
    ...messages.flatMap(pullRequestUrls),
  ]);
  const key = [...references.values()].sort().join("\n");
  const finder = finders.get(key) ?? ((text) => findMentions(text, references));
  finders.delete(key);
  finders.set(key, finder);
  if (finders.size > MAX_FINDERS) finders.delete(finders.keys().next().value!);
  return finder;
}
