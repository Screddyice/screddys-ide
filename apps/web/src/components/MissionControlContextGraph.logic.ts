type SourcedRecord = { readonly id: string; readonly title: string; readonly source: string };

/** Where a node leads: a Screddy thread to open, or the source page of a priority. */
export type ContextLink =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "url"; readonly url: string };

export interface ContextGraphInput {
  readonly projects: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly environmentId: string;
  }>;
  /** Newest first. */
  readonly threads: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly projectKey: string | null;
    readonly provider: string;
    readonly environmentId: string;
    readonly threadId: string;
    /** The day it last changed, YYYY-MM-DD. */
    readonly date?: string;
  }>;
  /** `date` is the day the record last changed; lessons and health readings lead with it. */
  readonly items: ReadonlyArray<
    SourcedRecord & { readonly url: string | null; readonly date?: string }
  >;
  /** Agents running outside Screddy. */
  readonly agents: readonly SourcedRecord[];
  readonly environments: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /**
   * The user's own categories. When set they replace the topics found in titles: a thread or
   * priority joins a focus when its title, project or source contains one of the keywords.
   */
  readonly focuses?: ReadonlyArray<{
    readonly name: string;
    readonly keywords: readonly string[];
    /** Priority sources, such as "linear" or "tasks", whose items all belong to this focus. */
    readonly sources?: readonly string[];
  }>;
}

/** 0 is you in the middle, 1 a group, 2 a project, agent, source or machine, 3 a single record. */
export type ContextTier = 0 | 1 | 2 | 3;

export interface ContextNode {
  readonly id: string;
  readonly label: string;
  /** What the node is, shown on hover: "Project", "Thread", "Slack priority" and so on. */
  readonly kind: string;
  readonly tier: ContextTier;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly link?: ContextLink;
  /** A record's day, YYYY-MM-DD: the map shows it as a dated memory. */
  readonly date?: string;
  /** Where a record came from: a connection such as "slack", or "thread". */
  readonly source?: string;
}

export interface ContextGraph {
  readonly nodes: readonly ContextNode[];
  /** Index pairs, each once, smaller index first. */
  readonly edges: ReadonlyArray<readonly [number, number]>;
  readonly summary: string;
}

export const CONTEXT_LIMITS = {
  projects: 24,
  threads: 60,
  items: 40,
  agents: 20,
  lessons: 12,
  health: 7,
} as const;
const LESSONS = "lessons";
const HEALTH = "health";
// Dated context drawn beside the priorities: never work to do, never counted as a priority.
const CONTEXT_KINDS: Readonly<Record<string, string>> = {
  [LESSONS]: "Lesson",
  [HEALTH]: "Health reading",
};
const MAX_MACHINES = 8;

const SHELL = { 1: 0.45, 2: 0.82, 3: 0.97 } as const;
const MAX_TOPICS = 8;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const sourceLabels: Record<string, string> = {
  lessons: "Lessons",
  health: "Health",
  nebos: "NEBOS",
  srcos: "SRCOS",
  context: "Team context",
};

const groups = {
  focuses: "Focuses",
  topics: "Topics",
  projects: "Projects",
  agents: "Agents",
  priorities: "Priorities",
  machines: "Machines",
} as const;

// Words too common in thread and task titles to name a topic.
const STOPWORDS = new Set(
  `about after also because been before being check could does done dont each fix from have help here
into just lets like look make more need only over please root should some still sure than that their
them then there these they this those thread through update used using want were what when where which
while will with would your tackle mission control screddy`.split(/\s+/),
);

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** "2026-11-12-send-ian-a-note" reads as "send ian a note"; a plain name is unchanged. */
export function readableName(name: string): string {
  const cleaned = name
    .replace(/^\d{4}-\d{2}-\d{2}[-_ ]*/u, "")
    .replace(/[-_]+/gu, " ")
    .trim();
  return cleaned || name;
}

/** The words that recur across titles, as the map's topics: at most a few, each in two or more. */
export function titleTopics(titles: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const title of titles) {
    const words = new Set(title.toLowerCase().match(/[a-z][a-z0-9]{3,}/gu) ?? []);
    for (const word of words) {
      if (!STOPWORDS.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts]
    .filter(([, count]) => count >= 2)
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TOPICS)
    .map(([word]) => word);
}

interface Draft {
  id: string;
  label: string;
  kind: string;
  tier: ContextTier;
  /** The node it hangs from, for layout order. */
  parent: number | null;
  link?: ContextLink;
  date?: string;
  source?: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 7" for 2026-12-07; empty for anything that is not a day. */
export function memoryDate(day: string | undefined): string {
  const [, month, date] = /^\d{4}-(\d{2})-(\d{2})$/.exec(day ?? "") ?? [];
  const name = MONTHS[Number(month) - 1];
  return name && Number(date) >= 1 && Number(date) <= 31 ? `${name} ${Number(date)}` : "";
}

/**
 * The priorities the map draws: lessons are counted apart, so they never use up a priority's
 * place. Anything that describes the map's contents uses this, to match what is on screen.
 */
export function shownPriorities<Item extends { readonly source: string }>(
  items: ReadonlyArray<Item>,
): Item[] {
  return items.filter((item) => !(item.source in CONTEXT_KINDS)).slice(0, CONTEXT_LIMITS.items);
}

/**
 * Everything Mission Control knows about you as one connected network: you in the middle, then
 * topics, projects, agents, priority sources and machines, then each thread, agent run and
 * priority. A thread joins its project, the agent running it and its topics, so the groups knit
 * together instead of sitting apart.
 */
export function buildContextGraph(input: ContextGraphInput): ContextGraph {
  const drafts: Draft[] = [];
  const index = new Map<string, number>();
  const edgeKeys = new Set<string>();
  const edges: Array<readonly [number, number]> = [];

  const link = (a: number, b: number) => {
    if (a === b) return;
    const pair = a < b ? ([a, b] as const) : ([b, a] as const);
    const key = `${pair[0]}-${pair[1]}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(pair);
  };

  const add = (
    id: string,
    label: string,
    kind: string,
    tier: ContextTier,
    parent: number | null,
    target?: ContextLink,
    memory?: { readonly date?: string | undefined; readonly source: string },
  ) => {
    const existing = index.get(id);
    if (existing !== undefined) {
      if (parent !== null) link(existing, parent);
      return existing;
    }
    const position = drafts.length;
    drafts.push({
      id,
      label,
      kind,
      tier,
      parent,
      ...(target ? { link: target } : {}),
      ...(memory?.date ? { date: memory.date } : {}),
      ...(memory ? { source: memory.source } : {}),
    });
    index.set(id, position);
    if (parent !== null) link(position, parent);
    return position;
  };

  const you = add("you", "You", "You", 0, null);
  const group = (name: keyof typeof groups) => add(`group:${name}`, groups[name], "Group", 1, you);

  const projects = input.projects.slice(0, CONTEXT_LIMITS.projects);
  const threads = input.threads.slice(0, CONTEXT_LIMITS.threads);
  // Lessons ride alongside the priorities, so a full priority list cannot push them off the map.
  const priorityItems = shownPriorities(input.items);
  const lessonItems = input.items
    .filter((item) => item.source === LESSONS)
    .slice(0, CONTEXT_LIMITS.lessons);
  const healthItems = input.items
    .filter((item) => item.source === HEALTH)
    .slice(0, CONTEXT_LIMITS.health);
  const items = [...priorityItems, ...lessonItems, ...healthItems];
  const agents = input.agents.slice(0, CONTEXT_LIMITS.agents);

  // A word that already names an agent or source is that node, not a separate topic.
  const named = new Set(
    [...threads.map((thread) => thread.provider), ...items.map((item) => item.source)].map((name) =>
      name.toLowerCase(),
    ),
  );
  const topicWords = titleTopics([...threads, ...items].map((record) => record.title)).filter(
    (word) => !named.has(word),
  );
  const focuses = input.focuses ?? [];
  const focusNodes = focuses.map((focus) => ({
    node: add(`focus:${focus.name}`, focus.name, "Focus", 2, group("focuses")),
    keywords: focus.keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean),
    sources: new Set((focus.sources ?? []).map((source) => source.trim().toLowerCase())),
  }));
  const topicNodes = new Map<string, number>();
  if (focuses.length === 0 && topicWords.length > 0) {
    const topicGroup = group("topics");
    for (const word of topicWords) {
      const label = word.charAt(0).toUpperCase() + word.slice(1);
      topicNodes.set(word, add(`topic:${word}`, label, "Topic", 2, topicGroup));
    }
  }
  /** `source` is a priority's source; a thread has none. */
  const focusesFor = (title: string, also: string | undefined, source?: string) => {
    const text = [title, also].join(" ").toLowerCase();
    return focusNodes
      .filter(
        (focus) =>
          (source !== undefined && focus.sources.has(source.toLowerCase())) ||
          focus.keywords.some((keyword) => text.includes(keyword)),
      )
      .map((focus) => focus.node);
  };
  const linkTopics = (node: number, title: string, also?: string, source?: string) => {
    for (const focus of focusesFor(title, also, source)) link(node, focus);
    const words = new Set(title.toLowerCase().match(/[a-z][a-z0-9]{3,}/gu) ?? []);
    for (const [word, topic] of topicNodes) if (words.has(word)) link(node, topic);
  };

  const environmentNodes = new Map<string, number>();
  if (input.environments.length > 0) {
    const machines = group("machines");
    for (const environment of input.environments.slice(0, MAX_MACHINES)) {
      environmentNodes.set(
        environment.id,
        add(`env:${environment.id}`, environment.label, "Machine", 2, machines),
      );
    }
  }

  const projectNodes = new Map<string, number>();
  if (projects.length > 0) {
    const projectGroup = group("projects");
    for (const project of projects) {
      const node = add(
        `project:${project.key}`,
        readableName(project.title),
        "Project",
        2,
        projectGroup,
      );
      projectNodes.set(project.key, node);
      const machine = environmentNodes.get(project.environmentId);
      if (machine !== undefined) link(node, machine);
    }
  }

  if (threads.length > 0 || agents.length > 0) {
    const agentGroup = group("agents");
    const agentNode = (name: string) => add(`agent:${name}`, name, "Agent", 2, agentGroup);
    for (const thread of threads) {
      const runner = agentNode(thread.provider);
      const project = thread.projectKey ? projectNodes.get(thread.projectKey) : undefined;
      const projectTitle = projects.find((candidate) => candidate.key === thread.projectKey)?.title;
      // With focuses set, a thread sits by its first focus; its project stays a connection.
      const home = focusesFor(thread.title, projectTitle)[0] ?? project ?? runner;
      const node = add(
        `thread:${thread.key}`,
        thread.title,
        "Thread",
        3,
        home,
        { kind: "thread", environmentId: thread.environmentId, threadId: thread.threadId },
        { date: thread.date, source: "thread" },
      );
      link(node, runner);
      if (project !== undefined) link(node, project);
      linkTopics(node, thread.title, projectTitle);
    }
    for (const agent of agents) {
      add(`run:${agent.id}`, agent.title, `${agent.source} run`, 3, agentNode(agent.source));
    }
  }

  if (items.length > 0) {
    const priorities = group("priorities");
    for (const item of items) {
      const label =
        sourceLabels[item.source] ?? item.source.charAt(0).toUpperCase() + item.source.slice(1);
      const source = add(`source:${item.source}`, label, "Source", 2, priorities);
      const target = item.url ? ({ kind: "url", url: item.url } as const) : undefined;
      const home = focusesFor(item.title, item.source, item.source)[0] ?? source;
      const contextKind = CONTEXT_KINDS[item.source];
      const node = add(
        `item:${item.id}`,
        // A lesson's date is part of what it says: it leads the label wherever the lesson shows.
        contextKind && item.date ? `${item.date} · ${item.title}` : item.title,
        contextKind ?? `${label} priority`,
        3,
        home,
        target,
        { date: item.date, source: item.source },
      );
      link(node, source);
      linkTopics(node, item.title, item.source, item.source);
    }
  }

  const sources = new Set(items.map((item) => item.source)).size;
  const summary = [
    plural(projects.length, "project"),
    plural(threads.length, "thread"),
    plural(agents.length, "outside run"),
    plural(priorityItems.length, "priority"),
    ...(lessonItems.length > 0 ? [plural(lessonItems.length, "lesson")] : []),
    ...(healthItems.length > 0 ? [plural(healthItems.length, "health day")] : []),
    plural(sources, "source"),
  ]
    .filter((part) => !part.startsWith("0 "))
    .join(" · ")
    .replace("prioritys", "priorities");

  return { nodes: layout(drafts), edges, summary: summary || "Connecting your context…" };
}

type Point = readonly [number, number, number];

const unit = ([x, y, z]: Point): Point => {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
};

/** Point `k` of `count` spread evenly over a unit sphere (a Fibonacci lattice). */
function lattice(k: number, count: number): Point {
  const y = 1 - ((k + 0.5) / count) * 2;
  const ring = Math.sqrt(1 - y * y);
  return [Math.cos(GOLDEN * k) * ring, y, Math.sin(GOLDEN * k) * ring];
}

/** Point `j` of `count` in a small even spiral around `anchor`, `cap` radians across. */
function around(anchor: Point, j: number, count: number, cap: number): Point {
  const helper: Point = Math.abs(anchor[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = unit([
    helper[1] * anchor[2] - helper[2] * anchor[1],
    helper[2] * anchor[0] - helper[0] * anchor[2],
    helper[0] * anchor[1] - helper[1] * anchor[0],
  ]);
  const v: Point = [
    anchor[1] * u[2] - anchor[2] * u[1],
    anchor[2] * u[0] - anchor[0] * u[2],
    anchor[0] * u[1] - anchor[1] * u[0],
  ];
  const angle = cap * Math.sqrt((j + 0.5) / count);
  const [c, s] = [Math.cos(GOLDEN * j), Math.sin(GOLDEN * j)];
  return unit(
    [0, 1, 2].map(
      (axis) => anchor[axis]! * Math.cos(angle) + (u[axis]! * c + v[axis]! * s) * Math.sin(angle),
    ) as unknown as Point,
  );
}

/**
 * Spreads the map evenly: topics, projects, agents, sources and machines take evenly spaced points
 * over the whole globe, in group order, and each one's threads and priorities gather in a small
 * spiral around it, so a busy project shows as a dense patch rather than one crowded side.
 */
function layout(drafts: readonly Draft[]): ContextNode[] {
  const anchors = drafts
    .map((_, index) => index)
    .filter((index) => drafts[index]!.tier === 2)
    .toSorted((a, b) => (drafts[a]!.parent ?? 0) - (drafts[b]!.parent ?? 0) || a - b);
  const directions = new Map<number, Point>();
  anchors.forEach((node, k) => directions.set(node, lattice(k, anchors.length)));
  const children = new Map<number, number[]>();
  drafts.forEach((draft, index) => {
    if (draft.tier !== 3 || draft.parent === null) return;
    children.set(draft.parent, [...(children.get(draft.parent) ?? []), index]);
  });
  for (const [anchor, members] of children) {
    const base = directions.get(anchor) ?? lattice(0, 1);
    const cap = Math.min(0.6, 0.12 * Math.sqrt(members.length));
    members.forEach((node, j) => directions.set(node, around(base, j, members.length, cap)));
  }
  return drafts.map((draft, index) => {
    let direction: Point = directions.get(index) ?? [0, 0, 0];
    if (draft.tier === 1) {
      const members = anchors.filter((node) => drafts[node]!.parent === index);
      direction = unit(
        members.reduce<Point>(
          (sum, node) => {
            const point = directions.get(node)!;
            return [sum[0] + point[0], sum[1] + point[1], sum[2] + point[2]];
          },
          [0, 0, 0],
        ),
      );
    }
    const radius = draft.tier === 0 ? 0 : SHELL[draft.tier];
    const { parent: _parent, ...rest } = draft;
    return {
      ...rest,
      x: direction[0] * radius,
      y: direction[1] * radius,
      z: direction[2] * radius,
    };
  });
}

/** How long a node takes to grow or settle when the pointer reaches or leaves it. */
const HOVER_EASE_MS = 180;

/**
 * Where a strand heading `(dx, dy)` away from the centre icon leaves the icon's square edge, as an
 * offset from the icon's centre. It never passes the point it is heading for.
 */
export function iconEdgeOffset(dx: number, dy: number, half: number): readonly [number, number] {
  const longest = Math.max(Math.abs(dx), Math.abs(dy));
  if (longest === 0) return [0, 0];
  const scale = Math.min(half / longest, 1);
  return [dx * scale, dy * scale];
}

/** Moves each node's hover level toward its target and reports whether any is still moving. */
export function stepHoverLevels(
  levels: Map<number, number>,
  hovered: number | null,
  elapsedMs: number,
): boolean {
  if (hovered !== null && !levels.has(hovered)) levels.set(hovered, 0);
  const step = Math.min(1, elapsedMs / HOVER_EASE_MS);
  let moving = false;
  for (const [index, level] of levels) {
    const target = index === hovered ? 1 : 0;
    const next = level + Math.sign(target - level) * Math.min(step, Math.abs(target - level));
    if (next === 0) levels.delete(index);
    else levels.set(index, next);
    if (next !== target) moving = true;
  }
  return moving;
}

/** The line under the map that says what a click on the centre does to Blurt mode. */
export function contextBlurtModeStatus(mode: {
  readonly available: boolean;
  readonly on: boolean;
  readonly error: string | null;
}): string {
  if (!mode.available) return "Blurt mode needs Blurt on macOS";
  if (mode.error) return mode.error;
  return mode.on
    ? "Blurt mode is on · click the centre to turn it off"
    : "Click the centre for Blurt mode";
}
