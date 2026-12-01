import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, XIcon } from "lucide-react";

import type { ContextLink } from "./MissionControlContextGraph.logic";
import type { ContextTopic, ContextTopicDetail } from "./MissionControlContextTopics.logic";
import { Button } from "./ui/button";

/** The map's major topics; picking one turns the map to it and opens its card. */
export function ContextTopicList({
  topics,
  selected,
  onSelect,
}: {
  readonly topics: readonly ContextTopic[];
  readonly selected: number;
  readonly onSelect: (index: number) => void;
}) {
  if (topics.length === 0) return null;
  return (
    <ul aria-label="Major topics" className="mt-3 flex max-w-2xl flex-wrap justify-center gap-1.5">
      {topics.map((topic) => (
        <li key={topic.index}>
          <Button
            size="xs"
            variant={topic.index === selected ? "secondary" : "outline"}
            aria-pressed={topic.index === selected}
            title={`${topic.kind} · ${topic.connections} connected`}
            onClick={() => onSelect(topic.index)}
          >
            {topic.label}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function EntryLink({ label, link }: { readonly label: string; readonly link: ContextLink | null }) {
  const text = (
    <span className="truncate" dir="auto">
      {label}
    </span>
  );
  if (link?.kind === "thread") {
    return (
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId: link.environmentId, threadId: link.threadId }}
        className="flex min-w-0 items-center gap-1 underline-offset-2 hover:underline"
      >
        {text}
      </Link>
    );
  }
  if (link?.kind === "url") {
    return (
      <a
        href={link.url}
        target="_blank"
        rel="noreferrer"
        className="flex min-w-0 items-center gap-1 underline-offset-2 hover:underline"
      >
        {text}
        <ArrowUpRightIcon aria-hidden="true" className="size-3 shrink-0" />
      </a>
    );
  }
  return text;
}

/** What one topic connects to: counts, the related projects or agents, and links to each record. */
export function ContextTopicCard({
  detail,
  onClose,
}: {
  readonly detail: ContextTopicDetail;
  readonly onClose: () => void;
}) {
  const { topic, summary, entries, related } = detail;
  return (
    <section
      aria-label={`${topic.label} details`}
      className="mt-3 w-full max-w-xl rounded-xl border border-border bg-card p-4 text-left text-sm text-card-foreground"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{topic.kind}</p>
          <h3 className="truncate font-semibold" dir="auto">
            {topic.label}
          </h3>
          {summary ? <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p> : null}
        </div>
        <Button size="icon-xs" variant="ghost" aria-label="Close topic" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {related.length > 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">Connected to {related.join(", ")}</p>
      ) : null}
      {entries.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {entries.map((entry, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- titles can repeat; order is stable for one card
            <li key={index} className="flex min-w-0 items-baseline justify-between gap-3">
              <EntryLink label={entry.label} link={entry.link} />
              <span className="shrink-0 text-xs text-muted-foreground">{entry.kind}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">Nothing recent under this topic.</p>
      )}
    </section>
  );
}
