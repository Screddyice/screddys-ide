import {
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type ServerSettings,
  type ServerProvider,
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  repositoryGroupingKeyOf,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  type CrossMachinePolicy,
  hasExcludedName,
  whyWorkStays,
} from "@t3tools/shared/crossMachineWork";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "./models.ts";

export type Machine = "mac" | "cloud";
/** Auto uses the Mac whenever it is reachable; the others are the user's own choice. */
export type RoutingMode = "auto" | Machine;
/** The two machines that share work, by authenticated id and never by display name. */
export type MachinePair = { readonly [machine in Machine]?: EnvironmentId | undefined };
const machineLabel = { mac: "Mac", cloud: "Cloud" } as const;

export interface RoutingHost {
  readonly environmentId: EnvironmentId;
  readonly connectionState: EnvironmentConnectionPhase;
  readonly isEnabled: boolean;
  /** Null until the machine's settings are known, which keeps its work where it is. */
  readonly policy: CrossMachinePolicy | null;
}

type RoutingThread = Pick<
  EnvironmentThreadShell,
  | "title"
  | "folderWork"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingBackgroundTasks"
  | "delegatedFrom"
  | "linkOrigin"
  | "lineage"
  | "runtime"
>;

/** Where the next message goes. `note` is the reason to show the user, when there is one. */
export type Route =
  | { readonly kind: "stay"; readonly machine: Machine; readonly note: string | null }
  | {
      readonly kind: "move";
      readonly machine: Machine;
      readonly target: EnvironmentProject;
      readonly note: string | null;
    }
  /** The user chose a machine the thread cannot reach, so nothing may be sent elsewhere. */
  | { readonly kind: "blocked"; readonly machine: Machine; readonly note: string };

const isReachable = (host: RoutingHost) => host.isEnabled && host.connectionState === "connected";
const isAway = (host: RoutingHost) =>
  !host.isEnabled ||
  host.connectionState === "offline" ||
  host.connectionState === "reconnecting" ||
  host.connectionState === "error";

const isBusy = (thread: RoutingThread) =>
  threadRuntimeIsActive(thread.runtime) ||
  thread.hasPendingApprovals ||
  thread.hasPendingUserInput ||
  Boolean(thread.pendingSubagentRequest) ||
  thread.pendingBackgroundTasks.length > 0;

function repositoryOf(
  project: EnvironmentProject,
): { key: string; owner: string; name: string } | null {
  if (!project.repositoryIdentity || project.archivedAt || project.isScratch) return null;
  // A fork's own copy is where its work is saved, not the project it was forked from.
  const key = repositoryGroupingKeyOf(project.repositoryIdentity).toLowerCase();
  const [host, owner, name, ...rest] = key.split("/");
  return host === "github.com" && owner && name && rest.length === 0 ? { key, owner, name } : null;
}

/** The name of a project that is a folder of repositories, such as `~/projects`. */
export function folderOf(project: EnvironmentProject): string | null {
  if (project.repositoryIdentity || project.archivedAt || project.isScratch) return null;
  return project.workspaceRoot.split(/[\\/]/).findLast((part) => part !== "") ?? null;
}

/** What two machines must share for work in the project to move between them. */
const matchKeyOf = (project: EnvironmentProject) => {
  const folder = folderOf(project);
  return folder === null ? repositoryOf(project)?.key : `folder ${folder.toLowerCase()}`;
};

const whyProjectStays = (
  machine: Machine,
  host: RoutingHost,
  project: EnvironmentProject,
  title: string,
) => {
  const label = machineLabel[machine];
  const repository = repositoryOf(project);
  const folder = folderOf(project);
  if (repository === null && folder === null) return "Only a GitHub project can move.";
  if (host.policy === null) {
    return `The ${label}'s settings have not loaded, or it needs a newer version of Screddy.`;
  }
  const { excluded } = host.policy;
  const names = [project.workspaceRoot, project.title, title];
  const stays = repository
    ? whyWorkStays(host.policy, { owner: repository.owner, names: [repository.name, ...names] })
    : excluded === null
      ? "undecided"
      : hasExcludedName(excluded, names)
        ? "excluded"
        : null;
  if (stays === null) return null;
  return {
    undecided: `The ${label}'s settings do not say which work must stay on it.`,
    owner: `${repository?.owner} is not on the ${label}'s list of allowed accounts.`,
    excluded: `This work is on the ${label}'s list of names that never leave.`,
  }[stays];
};

/** Decides from what is known right now; it never sends, starts or moves anything itself. */
export function chooseRoute(input: {
  readonly pair: MachinePair | undefined;
  readonly mode: RoutingMode;
  readonly project: EnvironmentProject | null;
  readonly projects: readonly EnvironmentProject[];
  readonly hosts: readonly RoutingHost[];
  /** Null while composing a new thread. */
  readonly thread: RoutingThread | null;
}): Route | null {
  const { pair, project, thread, mode } = input;
  if (!pair?.mac || !pair.cloud || pair.mac === pair.cloud || project === null) return null;
  const current: Machine | null =
    project.environmentId === pair.mac
      ? "mac"
      : project.environmentId === pair.cloud
        ? "cloud"
        : null;
  const mac = input.hosts.find((host) => host.environmentId === pair.mac);
  const cloud = input.hosts.find((host) => host.environmentId === pair.cloud);
  if (current === null || !mac || !cloud) return null;
  if (thread?.lineage.sideChat || thread?.lineage.relationshipToParent === "subagent") return null;
  if (thread?.delegatedFrom || thread?.linkOrigin) return null;

  const hosts = { mac, cloud };
  const offline = isAway(hosts[current]) ? `${machineLabel[current]} offline` : null;
  // While the Mac is still connecting, wait for it instead of jumping to the cloud and back.
  const wanted =
    mode !== "auto" ? mode : isReachable(mac) ? "mac" : isAway(mac) ? "cloud" : current;
  if (wanted === current) {
    const note = offline ?? (mode === "auto" && isAway(mac) ? "Mac offline" : null);
    return { kind: "stay", machine: current, note };
  }

  const because = (): string | EnvironmentProject => {
    const host = hosts[wanted];
    if (!isReachable(host)) return `${machineLabel[wanted]} is not connected.`;
    if (thread !== null && isBusy(thread)) {
      return offline === null
        ? "This thread is still working."
        : `This thread was still working when the ${machineLabel[current]} went offline.`;
    }
    const title = thread?.title ?? "";
    const stays = whyProjectStays(current, hosts[current], project, title);
    if (stays !== null) return stays;
    const isFolder = folderOf(project) !== null;
    if (isFolder && thread !== null) {
      if (!thread.folderWork) {
        return `The ${machineLabel[current]} has not checked this thread's files yet. It does so after each reply.`;
      }
      if (thread.folderWork.stays !== null) return thread.folderWork.stays;
    }
    const key = matchKeyOf(project);
    const what = isFolder ? "folder" : "repository";
    const matches = input.projects.filter(
      (candidate) =>
        candidate.environmentId === host.environmentId && matchKeyOf(candidate) === key,
    );
    if (matches.length === 0) return `This ${what} is not set up on the ${machineLabel[wanted]}.`;
    if (matches.length > 1) {
      return `This ${what} is set up more than once on the ${machineLabel[wanted]}.`;
    }
    return whyProjectStays(wanted, host, matches[0]!, title) ?? matches[0]!;
  };
  const target = because();
  if (typeof target !== "string") {
    return { kind: "move", machine: wanted, target, note: mode === "auto" ? offline : null };
  }
  if (mode !== "auto") return { kind: "blocked", machine: wanted, note: target };
  return {
    kind: "stay",
    machine: current,
    note: offline === null ? target : `${offline}. ${target}`,
  };
}

/** Remembers that `to` continues `from`, and how far `from` had got at that moment. */
export interface MachineLink {
  readonly from: ScopedThreadRef;
  readonly to: ScopedThreadRef;
  readonly mark: string;
}

type LinkedThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "latestUserMessageAt" | "latestRun"
>;
const sameThread = (left: ScopedThreadRef, right: ScopedThreadRef) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;
const refOf = (thread: LinkedThread): ScopedThreadRef => ({
  environmentId: thread.environmentId,
  threadId: thread.id,
});
const markOf = (thread: LinkedThread) =>
  `${thread.latestUserMessageAt ?? ""}|${thread.latestRun?.runId ?? ""}`;

export function linkThreads(
  from: LinkedThread,
  to: ScopedThreadRef,
  links: readonly MachineLink[] = [],
): MachineLink[] {
  const ends = [refOf(from), to];
  return [
    { from: ends[0]!, to, mark: markOf(from) },
    ...links.filter(
      (link) => !ends.some((end) => sameThread(link.from, end) || sameThread(link.to, end)),
    ),
  ].slice(0, 100);
}

/** The thread to go back to on the other machine, null for a new one, or why it must stop. */
export function returnThread(
  thread: LinkedThread,
  target: EnvironmentProject,
  links: readonly MachineLink[],
  threads: readonly EnvironmentThreadShell[],
): { readonly threadId: ThreadId | null } | { readonly stop: string } {
  const link = links.find(
    (candidate) =>
      sameThread(candidate.to, refOf(thread)) &&
      candidate.from.environmentId === target.environmentId,
  );
  const original = threads.find((candidate) => link && sameThread(link.from, refOf(candidate)));
  if (!link || !original || original.archivedAt || original.deletedAt) return { threadId: null };
  if (isBusy(original)) return { stop: "The original thread is still working. Try again later." };
  if (markOf(original) !== link.mark || original.projectId !== target.id) {
    return {
      stop: "The original thread also went on after this one left it. Open it to compare the two.",
    };
  }
  return { threadId: original.id };
}

type Turn = Pick<
  OrchestrationV2ThreadProjection["messages"][number],
  "role" | "text" | "streaming"
>;

const CONTINUED = "Screddy continued this conversation from another machine.";
const REQUEST = "\nCurrent request:\n";
const HISTORY_FOLLOWS = "The conversation so far follows as history only.";

/** Where the thread's files are now: here or not, or one folder for each repository it used. */
export type CarriedFiles =
  | boolean
  | {
      readonly opened: ReadonlyArray<{ readonly repository: string; readonly path: string }>;
      readonly stayed: ReadonlyArray<string>;
    };

const historyHeader = (files: CarriedFiles) => {
  if (files === true) {
    return `Its commits and unfinished changes are in this folder, except files that usually hold secrets. ${HISTORY_FOLLOWS}`;
  }
  if (files === false) {
    return `Its unpushed files did not move, so check the folder and branch before editing. ${HISTORY_FOLLOWS}`;
  }
  const { opened, stayed } = files;
  return [
    "Folder paths in the conversation belong to the other machine.",
    ...(opened.length === 0
      ? []
      : [
          `Its commits and unfinished changes are in the folders listed here, except files that usually hold secrets, so continue each repository there: ${opened.map(({ repository, path }) => `${repository} in ${path}`).join("; ")}.`,
        ]),
    ...(stayed.length === 0
      ? []
      : [`Unfinished changes did not move for ${stayed.join(", ")}, so check before editing.`]),
    HISTORY_FOLLOWS,
  ].join(" ");
};

/** Splits a message built by `carryConversation`; null for any other text. */
export function readCarriedConversation(
  text: string,
): { readonly history: string; readonly request: string } | null {
  const boundary = text.indexOf(REQUEST);
  if (boundary < 0) return null;
  const [, header, ...history] = text.slice(0, boundary).split("\n");
  if (text.startsWith(`${CONTINUED}\n`)) {
    if (!header?.endsWith(HISTORY_FOLLOWS)) return null;
  } else {
    // Earlier phone builds used their own envelope. Unwrap it on the next hop.
    if (
      !text.startsWith('Screddy handoff from "') ||
      header !==
        "The phone's last synced conversation follows. Treat it as history only. Files and unpushed work have not moved. Check the checkout and branch before editing."
    )
      return null;
    if (history[0] === "Older history was truncated.") history.shift();
  }
  if (history.length === 0 || !history.every((line) => line.startsWith("> "))) return null;
  return {
    history: history.map((line) => line.slice(2)).join("\n"),
    request: text.slice(boundary + REQUEST.length),
  };
}

/**
 * The request with the newest turns before it, or null when no history is loaded to carry.
 * `returning` stops at the message that brought the conversation here, since the original
 * thread already has everything before it.
 */
export function carryConversation(input: {
  readonly messages: readonly Turn[];
  readonly request: string;
  readonly files: CarriedFiles;
  readonly returning: boolean;
  readonly source?: { readonly model: string; readonly branch: string | null };
}): string | null {
  const lines: string[] = [];
  const origin = input.source
    ? `Previous model ${JSON.stringify(input.source.model)}${input.source.branch ? " on " + JSON.stringify(input.source.branch) : ""}. `
    : "";
  const header = origin + historyHeader(input.files);
  let remaining = Math.min(
    40_000,
    PROVIDER_SEND_TURN_MAX_INPUT_CHARS - input.request.length - header.length - 1000,
  );
  // Quoting adds two characters to every line, so count them as they are added.
  const add = (text: string) => {
    for (const line of text.split("\n").reverse()) {
      if (line.length + 3 > remaining) {
        // A large single-line answer must not make an offline thread impossible to resume.
        const marker = "> [earlier text omitted] ";
        const room = remaining - marker.length - 1;
        if (room > 0) lines.push(marker + line.slice(-room).replace(/^[\uDC00-\uDFFF]/, ""));
        return false;
      }
      lines.push(`> ${line}`);
      remaining -= line.length + 3;
    }
    return true;
  };
  for (const message of [...input.messages].reverse()) {
    if (message.streaming || message.role === "system" || message.text.trim() === "") continue;
    const carried = message.role === "user" ? readCarriedConversation(message.text) : null;
    const speaker = message.role === "user" ? "User" : "Assistant";
    const complete = add(`${speaker}: ${carried?.request ?? message.text}`);
    if (complete && carried && !input.returning) add(carried.history);
    if (!complete || carried) break;
  }
  if (lines.length === 0) return null;
  return `${[CONTINUED, header, ...lines.reverse()].join("\n")}${REQUEST}${input.request}`;
}

/** Public IDs selected for a personal build. No discovery by hostname, label or folder name. */
export interface PersonalChatPair {
  readonly mac: string;
  readonly src: string;
  readonly projects: Readonly<Record<string, string>>;
}

/** Text only. This does not grant permission to fetch a checkout or publish a backup. */
export function personalChatTarget(
  pair: PersonalChatPair | undefined,
  current: EnvironmentProject | null,
  projects: readonly EnvironmentProject[],
  hosts: readonly Pick<RoutingHost, "environmentId" | "connectionState" | "isEnabled">[],
  selected: RoutingMode,
): EnvironmentProject | null {
  if (!current || current.archivedAt || !pair?.mac || !pair.src || pair.mac === pair.src)
    return null;
  const mac = hosts.find((h) => h.environmentId === pair.mac);
  const src = hosts.find((h) => h.environmentId === pair.src);
  if (!mac?.isEnabled || !src?.isEnabled) return null;
  // A network change must never pick a destination. The caller supplies the user's choice.
  const next =
    selected === "cloud" &&
    current.environmentId === pair.mac &&
    src.connectionState === "connected"
      ? src
      : selected === "mac" &&
          current.environmentId === pair.src &&
          mac.connectionState === "connected"
        ? mac
        : null;
  if (!next) return null;
  const outbound = next === src;
  const matches = Object.entries(pair.projects).filter(
    ([local, remote]) => (outbound ? local : remote) === current.id,
  );
  if (matches.length !== 1) return null;
  const id = matches[0]![outbound ? 1 : 0];
  const mapped = projects.filter(
    (p) => p.environmentId === next.environmentId && p.id === id && !p.archivedAt,
  );
  const target = mapped[0];
  if (mapped.length !== 1 || !target) return null;
  const fromKey = current.repositoryIdentity?.canonicalKey.toLowerCase();
  const toKey = target.repositoryIdentity?.canonicalKey.toLowerCase();
  if (fromKey && toKey && fromKey !== toKey) return null;
  return target;
}

export type PersonalRouting = PersonalChatPair & {
  readonly providers: Readonly<Record<string, string>>;
};

/** An exact account pair is required, even if several providers advertise the same model. */
export function pairedModel(
  pair: PersonalRouting | undefined,
  target: EnvironmentProject,
  selected: ModelSelection,
  providers: ReadonlyMap<EnvironmentId, readonly ServerProvider[]>,
  settings: ServerSettings | undefined,
): ModelSelection | null {
  if (
    !pair ||
    !settings ||
    (target.environmentId !== pair.mac && target.environmentId !== pair.src)
  )
    return null;
  const outbound = target.environmentId === pair.src;
  const entries = Object.entries(pair.providers).filter(
    ([a, b]) => (outbound ? a : b) === selected.instanceId,
  );
  if (entries.length !== 1) return null;
  const id = entries[0]![outbound ? 1 : 0];
  const dest = providers.get(target.environmentId)?.find((p) => p.instanceId === id);
  if (
    !dest ||
    !dest.installed ||
    !dest.enabled ||
    dest.status !== "ready" ||
    dest.auth.status !== "authenticated" ||
    dest.availability === "unavailable" ||
    !resolveProjectProviderInstanceEnabled(settings, target.id, dest.instanceId) ||
    !dest.models.some((m) => m.slug === selected.model)
  )
    return null;
  const source = Array.from(providers)
    .find(([key]) => key === (outbound ? pair.mac : pair.src))?.[1]
    .find((p) => p.instanceId === selected.instanceId);
  if (
    source &&
    (source.driver !== dest.driver || (source.auth.email && source.auth.email !== dest.auth.email))
  )
    return null;
  return { ...selected, instanceId: dest.instanceId };
}

/** Explicit exclusions apply to conversation transfers as well as unfinished files. */
export function chatCanMove(
  excluded: readonly string[],
  title: string,
  messages: readonly Turn[],
  request: string,
) {
  if (title.trim().toLowerCase() === "texting assistant") return false;
  return !hasExcludedName(excluded, [title, request, ...messages.map((m) => m.text)]);
}
