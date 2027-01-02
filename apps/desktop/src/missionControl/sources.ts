// @effect-diagnostics nodeBuiltinImport:off -- Uses the existing same-user Composio CLI.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type {
  MissionControlConnectorReconnect,
  MissionControlConnectorReconnectResult,
  MissionControlConnectorSetup,
  MissionControlConnectorSetupResult,
  MissionControlItem,
  MissionControlResponse,
  MissionControlTaskContext,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { gmailThread, safeProviderUrl } from "./triage.ts";
import { teamLaneOrder, teamTaskContext } from "./context.ts";

type Obj = Record<string, unknown>;
type Source = MissionControlResponse["sources"][number];
type Account = { readonly label: string; readonly selector: string; readonly email: string };
type Arg = string | number | boolean;
type Params = Record<string, Arg>;
type Items = {
  items: MissionControlItem[];
  /** More items exist than were read. */
  partial?: boolean;
  /** Some reads failed, so the connector is only partly working. */
  degraded?: boolean;
  note?: string;
};
export type Bindings = {
  hideUnconfiguredConnectors?: boolean;
  mail: Account[];
  slack: string;
  linear: string;
  tasks: string;
  nebos: string;
  srcosTenant: string;
  srcosCredentialFile?: string | undefined;
  jevCommand?: string | undefined;
  healthCommand?: string | undefined;
  cursorCloud?: boolean;
  personalCloudAgents?: boolean;
  linearEmail?: string | undefined;
  nebosUrl?: string | undefined;
  contextFile?: string | undefined;
  claudeWorkspaceDir?: string | undefined;
  restrictedTerms?: readonly string[];
  projectRepositories?: Partial<Record<NonNullable<MissionControlTaskContext["product"]>, string>>;
};
export type Connector = ReturnType<typeof connector>;

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const providerResponseLimit = 4 * 1024 * 1024;
const readActions = new Set([
  "SLACK_SEARCH_MESSAGES",
  "GOOGLETASKS_LIST_TASK_LISTS",
  "GOOGLETASKS_LIST_TASKS",
  "CUSTOM_NEBOS_TASK_LIST",
  "CUSTOM_NEBOS_LIST_WORKSTREAMS",
  "CUSTOM_NEBOS_LIST_WORKSTREAM_RUNS",
]);
const assignedIssuesQuery = `query ScreddyMissionControl($after: String) {
  viewer { email }
  issues(first: 50, after: $after, filter: {
    assignee: {isMe: {eq: true}},
    state: {type: {nin: ["completed", "canceled"]}}
  }) {
    nodes {
      id identifier title priority dueDate updatedAt url
      state { name type }
      project { name }
      labels { nodes { name } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
const completionTargetQuery = `query ScreddyLinearCompletionTarget($id: String!) {
  viewer { id email }
  issue(id: $id) {
    id
    assignee { id }
    state { id name type }
    team {
      states(first: 50, filter: { type: { eq: "completed" } }) {
        nodes { id name type }
        pageInfo { hasNextPage }
      }
    }
  }
}`;
const completeIssueMutation = `mutation ScreddyCompleteIssue($id: String!, $state: String!) {
  issueUpdate(id: $id, input: {stateId: $state}) { success issue { id state { id name type } } }
}`;

const proxyOrigins = { gmail: "https://gmail.googleapis.com", slack: "https://slack.com" };

export const sourceHints = {
  unknown: "The existing connection did not return usable data.",
  limited: "The provider is limiting requests right now. Try again in a few minutes.",
  expired: "The sign-in for this account expired or was revoked. Reconnect it in Composio.",
  disabled:
    "Google says this service is turned off for the account. A Google Workspace admin can turn it back on in the Admin console; a billing hold can also turn it off.",
  denied: "The account is connected but not allowed to read this data. Reconnect it in Composio.",
};

const slackSignInErrors = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

class ProviderError extends Schema.TaggedError<ProviderError>()("ProviderError", {
  hint: Schema.UndefinedOr(Schema.String),
}) {
  override get message() {
    return "Provider request failed";
  }
}
const isProviderError = Schema.is(ProviderError);

// Provider messages can carry restricted content, so only fixed hints reach the UI.
function providerHint(data: Obj) {
  const slack = str(data.error);
  const error = obj(data.error);
  const code = Number(error.code);
  const status = str(error.status);
  const reasons = rows(error.errors).map((entry) => str(entry.reason));
  if (
    code === 429 ||
    status === "RESOURCE_EXHAUSTED" ||
    slack === "ratelimited" ||
    reasons.some((reason) => /ratelimitexceeded$/i.test(reason))
  )
    return sourceHints.limited;
  if (code === 401 || status === "UNAUTHENTICATED" || slackSignInErrors.has(slack))
    return sourceHints.expired;
  if (/\bservice not enabled\b/i.test(str(error.message))) return sourceHints.disabled;
  if (code === 403 || status === "PERMISSION_DENIED" || slack === "missing_scope")
    return sourceHints.denied;
  return undefined;
}

function googleTasksUrl(list: string) {
  return "https://tasks.googleapis.com/tasks/v1/lists/" + encodeURIComponent(list) + "/tasks";
}

function googleTaskUrl(list: string, task: string) {
  return googleTasksUrl(list) + "/" + encodeURIComponent(task);
}

export function obj(input: unknown): Obj {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Obj) : {};
}

export function rows(input: unknown): Obj[] {
  return Array.isArray(input) ? input.map(obj) : [];
}

export function str(input: unknown) {
  return typeof input === "string" ? input : "";
}

function text(input: unknown, length = 240) {
  return str(input).replace(/\s+/g, " ").trim().slice(0, length);
}

const dueDate = (value: unknown) => {
  const date = str(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
};

export function httpsOrigin(value: unknown): string | undefined {
  try {
    const url = new URL(str(value));
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    )
      return url.origin;
  } catch {
    return undefined;
  }
}

const bindingsFile = (baseDir: string) => NodePath.join(baseDir, "mission-control.json");

/** Reads the bindings out of a parsed mission-control.json, dropping anything malformed. */
function parseBindings(raw: Obj): Bindings {
  const selector = (value: unknown) =>
    /^[\w.@-]{1,128}$/.test(str(value)) && !str(value).startsWith("-");
  const mail = rows(raw.mail).flatMap((entry) => {
    const { label, email } = entry;
    return typeof label === "string" &&
      /^[a-zA-Z][\w -]{0,31}$/.test(label) &&
      typeof email === "string" &&
      /^[\w.+-]+@[\w.-]+$/.test(email) &&
      selector(entry.selector)
      ? [{ label, email, selector: str(entry.selector) }]
      : [];
  });
  const linearEmail = str(raw.linearEmail).trim().toLowerCase();
  const localPath = (value: unknown) => {
    const path = str(value);
    return NodePath.isAbsolute(path) && !path.includes("\0") ? path : undefined;
  };
  const repositories = obj(raw.projectRepositories);
  const projectRepositories = Object.fromEntries(
    ["nebos", "hyperscale", "hypercrawl"].flatMap((product) => {
      const repository = str(repositories[product]).trim().toLowerCase();
      return /^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(repository) ? [[product, repository]] : [];
    }),
  );
  return {
    mail,
    ...(raw.hideUnconfiguredConnectors === true ? { hideUnconfiguredConnectors: true } : {}),
    linearEmail: /^[\w.+-]+@[\w.-]+$/.test(linearEmail) ? linearEmail : undefined,
    nebosUrl: httpsOrigin(raw.nebosUrl),
    contextFile: localPath(raw.contextFile),
    srcosCredentialFile: localPath(raw.srcosCredentialFile),
    jevCommand: localPath(raw.jevCommand),
    healthCommand: localPath(raw.healthCommand),
    cursorCloud: raw.cursorCloud === true,
    ...(raw.personalCloudAgents === true ? { personalCloudAgents: true } : {}),
    claudeWorkspaceDir: localPath(raw.claudeWorkspaceDir),
    restrictedTerms: Array.isArray(raw.restrictedTerms)
      ? raw.restrictedTerms
          .slice(0, 50)
          .map((term) => text(term, 80))
          .filter(Boolean)
      : [],
    projectRepositories,
    slack: selector(raw.slack) ? str(raw.slack) : "",
    linear: selector(raw.linear) ? str(raw.linear) : "",
    tasks: selector(raw.tasks) ? str(raw.tasks) : "",
    nebos: selector(raw.nebos) ? str(raw.nebos) : "",
    srcosTenant: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(str(raw.srcosTenant))
      ? str(raw.srcosTenant)
      : "",
  };
}

export async function bindingsAt(baseDir: string): Promise<Bindings | undefined> {
  try {
    return parseBindings(obj(JSON.parse(await NodeFSP.readFile(bindingsFile(baseDir), "utf8"))));
  } catch {
    return undefined;
  }
}

/**
 * Saves one connector's setup into mission-control.json. The file path is fixed, only that
 * connector's own keys change, and nothing is written unless the bindings reader accepts the
 * result, so a save can never leave a file Mission Control would then ignore.
 */
export async function saveConnectorSetup(
  baseDir: string,
  setup: MissionControlConnectorSetup,
): Promise<MissionControlConnectorSetupResult> {
  const file = bindingsFile(baseDir);
  const fail = (error: string) => ({ ok: false as const, error });
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    raw = { ...parsed };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      return fail(
        "mission-control.json could not be read. Fix or remove the file, then try again.",
      );
  }
  const put = (key: string, value: string) => {
    if (value) raw[key] = value;
    else delete raw[key];
  };
  let accepted: (bindings: Bindings) => boolean;
  switch (setup.connector) {
    case "email": {
      const { label, email, connection } = setup;
      const others = (Array.isArray(raw.mail) ? raw.mail : []).filter(
        (entry) => obj(entry).label !== label,
      );
      raw.mail = connection ? [...others, { label, email, selector: connection }] : others;
      accepted = ({ mail }) =>
        mail.some(
          (entry) =>
            entry.label === label && entry.email === email && entry.selector === connection,
        ) === Boolean(connection);
      break;
    }
    case "srcos":
      put("srcosTenant", setup.tenant);
      put("srcosCredentialFile", setup.credentialFile);
      accepted = (bindings) =>
        bindings.srcosTenant === setup.tenant &&
        (bindings.srcosCredentialFile ?? "") === setup.credentialFile;
      break;
    case "context": {
      let path = "";
      if (setup.path.trim()) {
        const found = await contextFileAt(setup.path);
        if ("error" in found) return fail(found.error);
        path = found.path;
      }
      put("contextFile", path);
      accepted = (bindings) => (bindings.contextFile ?? "") === path;
      break;
    }
    case "health": {
      const path = setup.path.trim() ? sharedContextHome(setup.path) : "";
      put("healthCommand", path);
      accepted = (bindings) => (bindings.healthCommand ?? "") === path;
      break;
    }
    default: {
      const key = setup.connector;
      put(key, setup.connection);
      accepted = (bindings) => bindings[key] === setup.connection;
    }
  }
  if (!accepted(parseBindings(raw)))
    return fail(
      setup.connector === "email"
        ? "Enter a mailbox name that starts with a letter, its email address and its Composio connection name."
        : "connection" in setup
          ? "Enter the Composio connection name: letters, numbers, dots, dashes, @ or underscores."
          : setup.connector === "srcos"
            ? "Enter the tenant ID and the full path of the credential file."
            : "Enter a full path that starts with /.",
    );
  const staging = `${file}.${process.pid}.tmp`;
  try {
    await NodeFSP.mkdir(baseDir, { recursive: true });
    await NodeFSP.writeFile(staging, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
    await NodeFSP.rename(staging, file);
  } catch {
    await NodeFSP.rm(staging, { force: true }).catch(() => {});
    return fail("Could not save mission-control.json.");
  }
  return { ok: true };
}

const signInToolkits = {
  email: "gmail",
  slack: "slack",
  linear: "linear",
  tasks: "googletasks",
} as const;

/**
 * Reconnects one connector. An account behind Composio gets a fresh sign-in in the browser, and
 * the new connection replaces the saved one, so nothing has to be typed. Other connectors have no
 * sign-in of their own; the page reads those again.
 */
export async function reconnectConnector(
  home: string,
  baseDir: string,
  { source, account }: MissionControlConnectorReconnect,
  now: number,
): Promise<MissionControlConnectorReconnectResult> {
  const fail = (error: string) => ({ ok: false as const, error });
  if (source !== "email" && source !== "slack" && source !== "linear" && source !== "tasks")
    return { ok: true, signedIn: false };
  const bindings = await bindingsAt(baseDir);
  const mailbox = bindings?.mail.find(({ label }) => label === account);
  const setup = (connection: string): MissionControlConnectorSetup | undefined =>
    source !== "email"
      ? bindings?.[source]
        ? { connector: source, connection }
        : undefined
      : mailbox && { connector: "email", label: mailbox.label, email: mailbox.email, connection };
  if (!setup("")) return fail("Set this connector up first, then reconnect it.");
  const toolkit = signInToolkits[source];
  const alias = `screddy-${source}-${now.toString(36)}`;
  const run = (args: string[], timeout: number) =>
    exec(NodePath.join(home, ".composio", "composio"), args, {
      cwd: home,
      timeout,
      maxBuffer: providerResponseLimit,
    });
  try {
    // Opens the provider's sign-in in the browser and waits until it is finished.
    await run(["link", toolkit, "--alias", alias], 5 * 60_000);
    const { stdout } = await run(["link", toolkit, "--list"], 18_000);
    const signedIn = rows(obj(JSON.parse(stdout)).items).some(
      (entry) => entry.alias === alias && entry.status === "ACTIVE",
    );
    if (!signedIn) return fail("The sign-in was not finished. Press Reconnect to try again.");
  } catch {
    return fail("The sign-in was not finished. Press Reconnect to try again.");
  }
  const next = setup(alias);
  const saved = next ? await saveConnectorSetup(baseDir, next) : fail("Could not save.");
  return saved.ok ? { ok: true, signedIn: true } : saved;
}

async function readComposioArtifact(data: Obj, directory: string) {
  const path = str(data.outputFilePath);
  const logId = str(data.logId);
  if (data.successful !== true || !logId || !NodePath.isAbsolute(path)) {
    throw new Error("Invalid provider result file");
  }
  const [root, file] = await Promise.all([NodeFSP.realpath(directory), NodeFSP.realpath(path)]);
  const relative = NodePath.relative(root, file);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith("../") ||
    NodePath.isAbsolute(relative)
  ) {
    throw new Error("Provider result file is outside its temporary directory");
  }
  const info = await NodeFSP.stat(file);
  if (!info.isFile() || info.uid !== process.getuid?.() || info.size > providerResponseLimit) {
    throw new Error("Invalid provider result file");
  }
  const result = obj(JSON.parse(await NodeFSP.readFile(file, "utf8")));
  if (result.logId !== logId) throw new Error("Provider result does not match the request");
  return result;
}

export function connector(home: string) {
  async function run(args: string[], stdin?: string, artifactDirectory?: string) {
    const command = exec(NodePath.join(home, ".composio", "composio"), args, {
      cwd: home,
      timeout: 18_000,
      maxBuffer: providerResponseLimit,
      ...(artifactDirectory && { env: { ...process.env, TMPDIR: artifactDirectory } }),
    });
    command.child.stdin?.on("error", () => {});
    command.child.stdin?.end(stdin);
    const { stdout, stderr } = await command;
    const inline = obj(JSON.parse(stdout.trim() || stderr.trim()));
    const data =
      inline.storedInFile === true && artifactDirectory
        ? await readComposioArtifact(inline, artifactDirectory)
        : inline;
    if (data.successful === false || data.ok === false || data.error)
      throw new ProviderError({ hint: providerHint(data) });
    return data;
  }

  function post(
    toolkit: "gmail" | "linear" | "googletasks" | "slack",
    account: string,
    url: string,
    data: Obj,
    method: "POST" | "PATCH" = "POST",
  ) {
    if (!account) throw new Error("Account required");
    return run(
      [
        "proxy",
        url,
        "--toolkit",
        toolkit,
        "--account",
        account,
        "-X",
        method,
        "-H",
        "Content-Type: application/json",
        "-d",
        "-",
      ],
      JSON.stringify(data),
    );
  }

  async function linearGraphql(account: string, query: string, variables: Obj) {
    const result = await post("linear", account, "https://api.linear.app/graphql", {
      query,
      variables,
    });
    if (Array.isArray(result.errors) || !result.data) throw new Error("Linear request failed");
    return obj(result.data);
  }

  return {
    async proxy(
      toolkit: keyof typeof proxyOrigins,
      account: string,
      path: string,
      params: Params = {},
    ) {
      if (!account) throw new Error("Account required");
      const url = new URL(proxyOrigins[toolkit] + path);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
      const result = await run(["proxy", url.href, "--toolkit", toolkit, "--account", account]);
      if (result.ok === false) throw new Error("Provider rejected request");
      return result;
    },
    async linearIssues(account: string, after: string | null, expectedEmail?: string) {
      const data = await linearGraphql(account, assignedIssuesQuery, { after });
      const email = str(obj(data.viewer).email).trim().toLowerCase();
      if (!email || (expectedEmail && email !== expectedEmail))
        throw new Error("Linear identity unavailable");
      return obj(data.issues);
    },
    linearCompletionTarget(account: string, id: string) {
      return linearGraphql(account, completionTargetQuery, { id });
    },
    completeLinearIssue(account: string, id: string, state: string) {
      return linearGraphql(account, completeIssueMutation, { id, state });
    },
    async googleTask(account: string, list: string, task: string) {
      if (!account) throw new Error("Account required");
      return run([
        "proxy",
        googleTaskUrl(list, task),
        "--toolkit",
        "googletasks",
        "--account",
        account,
      ]);
    },
    completeGoogleTask(account: string, list: string, task: string) {
      return post(
        "googletasks",
        account,
        googleTaskUrl(list, task),
        { status: "completed" },
        "PATCH",
      );
    },
    insertGoogleTask(account: string, list: string, body: Obj) {
      return post("googletasks", account, googleTasksUrl(list), body);
    },
    updateGoogleTask(account: string, list: string, task: string, body: Obj) {
      return post("googletasks", account, googleTaskUrl(list, task), body, "PATCH");
    },
    sendGmailReply(account: string, threadId: string, raw: string) {
      return post("gmail", account, proxyOrigins.gmail + "/gmail/v1/users/me/messages/send", {
        threadId,
        raw,
      });
    },
    /** Posts in the thread as the token's own user; `text` must already be Slack-escaped. */
    postSlackReply(account: string, channel: string, threadTs: string, text: string) {
      return post("slack", account, proxyOrigins.slack + "/api/chat.postMessage", {
        channel,
        thread_ts: threadTs,
        text,
        link_names: false,
      });
    },
    async action(tool: string, account: string, params: Params = {}) {
      if (!account || !readActions.has(tool)) throw new Error("Read operation unavailable");
      const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-composio-"));
      const result = await run(
        ["execute", tool, "--account", account, "-d", JSON.stringify(params)],
        undefined,
        directory,
      ).finally(() => NodeFSP.rm(directory, { recursive: true, force: true }).catch(() => {}));
      if (result.successful !== true || !result.data) throw new Error("Provider rejected request");
      const data = obj(result.data);
      if (data.ok === false || data.error || (data.status && data.status !== "ok")) {
        throw new ProviderError({ hint: providerHint(data) });
      }
      return data;
    },
  };
}

export async function verifyMailbox(api: Connector, account: Account) {
  const profile = await api.proxy("gmail", account.selector, "/gmail/v1/users/me/profile");
  if (str(profile.emailAddress).toLowerCase() !== account.email.toLowerCase()) {
    throw new Error("Mailbox identity does not match");
  }
}

export function gmailMessages(list: Obj) {
  return rows(list.messages).map((item) => ({
    id: str(item.id),
    internalDate: str(item.internalDate),
    labelIds: Array.isArray(item.labelIds) ? item.labelIds.map(str) : [],
    snippet: str(item.snippet),
    payload: {
      headers: rows(obj(item.payload).headers).map((h) => ({
        name: str(h.name),
        value: str(h.value),
      })),
    },
  }));
}

async function batch<T, U>(items: readonly T[], read: (entry: T) => Promise<U>) {
  const result: PromiseSettledResult<U>[] = [];
  for (let i = 0; i < items.length; i += 6) {
    result.push(...(await Promise.allSettled(items.slice(i, i + 6).map(read))));
  }
  return result;
}

export async function readMail(
  api: Connector,
  account: Account,
  cursor: string | null,
  scope: "all" | "recent-replies" | "inbox-replies",
) {
  const inbox = scope !== "all";
  const recent = scope === "recent-replies";
  await verifyMailbox(api, account);
  const result = await api.proxy("gmail", account.selector, "/gmail/v1/users/me/threads", {
    ...(inbox
      ? { q: `in:inbox -category:social -category:promotions${recent ? " newer_than:45d" : ""}` }
      : {}),
    maxResults: recent ? 24 : 15,
    ...(cursor ? { pageToken: cursor } : {}),
  });
  const candidates = rows(result.threads).filter((thread) =>
    /^[a-f0-9]{8,32}$/i.test(str(thread.id)),
  );
  const details = await batch(candidates, async (thread) => {
    const id = str(thread.id);
    const list = await api.proxy("gmail", account.selector, `/gmail/v1/users/me/threads/${id}`, {
      format: "metadata",
      fields: "messages(internalDate,labelIds,snippet,payload(headers))",
    });
    const message = gmailThread(gmailMessages(list), account.email);
    if (!message || (inbox && !message.needsReply)) return undefined;
    return {
      id: `gmail:${account.label}:${id}`,
      source: "email",
      account: account.label,
      title: message.title,
      detail: [message.sender, message.preview].filter(Boolean).join(": ").slice(0, 300),
      activity: message.activity,
      url: `https://mail.google.com/mail/u/${encodeURIComponent(account.email)}/#all/${id}`,
      due: null,
      urgency: message.important ? "high" : "normal",
      canReply: message.canReply,
      ...(message.needsReply && { taskContext: { workflow: "productivity" as const } }),
    } satisfies MissionControlItem;
  });
  const failed = details.some((item) => item.status === "rejected");
  const nextCursor = str(result.nextPageToken) || null;
  return {
    items: details.flatMap((entry) =>
      entry.status === "fulfilled" && entry.value ? [entry.value] : [],
    ),
    partial: failed || (recent && Boolean(nextCursor)),
    ...(failed && { degraded: true }),
    note: failed
      ? "Some Gmail thread histories could not be checked."
      : recent
        ? "Reply candidates from up to 24 recent inbox threads in the last 45 days."
        : inbox
          ? "Potential replies from the inbox threads on this page."
          : "",
    nextCursor,
  };
}

function slackRoot(message: Obj) {
  const thread = str(message.thread_ts) || str(obj(message.db_message).thread_ts);
  return thread || str(message.ts);
}

export async function readSlack(api: Connector, account: string, today: string): Promise<Items> {
  const auth = await api.proxy("slack", account, "/api/auth.test");
  const me = str(auth.user_id);
  const team = str(auth.team_id);
  if (!me || !team) throw new Error("Slack identity unavailable");
  const from = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(Date.parse(today) - 30 * 86_400_000));
  const searches = await Promise.allSettled(
    ["is:dm", `<@${me}>`].map((query) =>
      api.action("SLACK_SEARCH_MESSAGES", account, {
        query: `${query} after:${from}`,
        count: 14,
        sort: "timestamp",
        sort_dir: "desc",
      }),
    ),
  );
  if (searches.every((outcome) => outcome.status === "rejected"))
    throw new Error("Slack search unavailable");
  const found = new Map<string, { hit: Obj; dm: boolean }>();
  let partial = false;
  let degraded = false;
  for (const [index, outcome] of searches.entries()) {
    if (outcome.status === "rejected") {
      partial = true;
      degraded = true;
      continue;
    }
    const results = obj(outcome.value.messages);
    const matches = rows(results.matches);
    partial ||= Number(results.total) > matches.length;
    for (const hit of matches) {
      const channel = obj(hit.channel);
      if (hit.team !== team || channel.is_ext_shared === true || !hit.user) continue;
      if (index === 1 && !str(hit.text).includes(`<@${me}>`)) continue;
      const key = `${str(channel.id)}:${index === 0 ? "dm" : slackRoot(hit)}`;
      if (!found.has(key)) found.set(key, { hit, dm: index === 0 });
    }
  }
  const queue = [...found.values()]
    .filter(({ hit }) => hit.user !== me)
    .toSorted((a, b) => Number(b.hit.ts) - Number(a.hit.ts));
  partial ||= queue.length > 12;
  const checked = await batch(queue.slice(0, 12), async ({ hit, dm }) => {
    const channel = obj(hit.channel);
    const channelId = str(channel.id);
    const ts = str(hit.ts);
    const root = slackRoot(hit);
    if (!/^[CDG][A-Z0-9]+$/.test(channelId) || !/^\d+\.\d+$/.test(ts) || !/^\d+\.\d+$/.test(root)) {
      return undefined;
    }
    const method = dm && root === ts ? "history" : "replies";
    const history = await api.proxy("slack", account, `/api/conversations.${method}`, {
      channel: channelId,
      ...(method === "replies" ? { ts: root } : {}),
      oldest: ts,
      limit: 50,
    });
    if (history.has_more || obj(history.response_metadata).next_cursor)
      throw new Error("Partial Slack history");
    const later = rows(history.messages).filter((reply) => Number(reply.ts) > Number(ts));
    if (later.some((reply) => reply.user === me) || (method === "history" && later.length > 0))
      return undefined;
    if (method === "history") {
      const thread = await api.proxy("slack", account, "/api/conversations.replies", {
        channel: channelId,
        ts,
        limit: 50,
      });
      if (thread.has_more || obj(thread.response_metadata).next_cursor)
        throw new Error("Partial Slack thread");
      if (rows(thread.messages).some((reply) => reply.user === me)) return undefined;
    }
    const title = text(hit.text)
      .replaceAll(`<@${me}>`, "@you")
      .replace(/<https?:[^>]+>/g, "[link]")
      .slice(0, 170);
    const activity = Number(ts) * 1_000;
    if (!title || !Number.isFinite(activity)) return undefined;
    return {
      id: `slack:${channelId}:${root}`,
      source: "slack",
      account: "Slack",
      title,
      detail: dm ? "Direct message" : "Mention",
      url: safeProviderUrl(hit.permalink, "slack.com", true),
      activity: DateTime.formatIso(DateTime.makeUnsafe(activity)),
      due: null,
      urgency: "normal",
      canReply: true,
    } satisfies MissionControlItem;
  });
  return {
    items: checked.flatMap((entry) =>
      entry.status === "fulfilled" && entry.value ? [entry.value] : [],
    ),
    partial: partial || checked.some((entry) => entry.status === "rejected"),
    degraded: degraded || checked.some((entry) => entry.status === "rejected"),
    note: "Recent DMs and mentions, checked for a later reply in Slack history.",
  };
}

export async function readLinear(api: Connector, bindings: Bindings): Promise<Items> {
  const items: MissionControlItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const result: Obj = await api
      .linearIssues(bindings.linear, cursor, bindings.linearEmail)
      .catch((error: unknown) => {
        if (page === 0) throw error;
        return {};
      });
    if (!Array.isArray(result.nodes)) break;
    for (const issue of rows(result.nodes)) {
      const state = obj(issue.state);
      if (
        ["completed", "canceled"].includes(str(state.type)) ||
        /^(done|completed|cancelled|canceled|duplicate|closed|won't do)$/i.test(str(state.name))
      )
        continue;
      const url = safeProviderUrl(issue.url, "linear.app");
      if (!url || !issue.id || !issue.title) continue;
      const priority = Number(issue.priority);
      const issueTitle = text(issue.title);
      items.push({
        id: `linear:${str(issue.id)}`,
        source: "linear",
        account: "Linear",
        title: issueTitle,
        detail: [text(issue.identifier, 30), text(state.name, 40)].filter(Boolean).join(" · "),
        url,
        activity: str(issue.updatedAt),
        due: dueDate(issue.dueDate),
        urgency: priority === 1 ? "urgent" : priority === 2 ? "high" : "normal",
        taskContext: teamTaskContext(
          issueTitle,
          text(obj(issue.project).name),
          rows(obj(issue.labels).nodes).map((label) => text(label.name)),
          bindings.restrictedTerms,
        ),
      });
    }
    const pageInfo = obj(result.pageInfo);
    if (pageInfo.hasNextPage !== true) return { items };
    const next = str(pageInfo.endCursor);
    if (!next || cursor === next) break;
    cursor = next;
  }
  return {
    items,
    partial: true,
    note: "Some assigned Linear issues fall outside the fetched pages.",
  };
}

export async function readTasks(api: Connector, account: string): Promise<Items> {
  const items: MissionControlItem[] = [];
  const lists: Obj[] = [];
  let cursor = "";
  for (let page = 0; page < 10; page++) {
    const result = await api.action("GOOGLETASKS_LIST_TASK_LISTS", account, {
      maxResults: 100,
      ...(cursor ? { pageToken: cursor } : {}),
    });
    lists.push(...rows(result.items));
    cursor = str(result.nextPageToken);
    if (!cursor) break;
  }
  let partial = Boolean(cursor);
  let degraded = false;
  for (const entry of await batch(lists, async (list) => {
    const listItems: MissionControlItem[] = [];
    let next = "";
    for (let page = 0; page < 10; page++) {
      const result = await api.action("GOOGLETASKS_LIST_TASKS", account, {
        tasklist_id: str(list.id),
        maxResults: 20,
        showCompleted: false,
        showHidden: false,
        ...(next ? { pageToken: next } : {}),
      });
      const tasks = result.tasks ?? result.items;
      if (!Array.isArray(tasks)) throw new Error("Google Tasks returned no task page");
      for (const task of rows(tasks)) {
        if (task.status !== "needsAction" || !task.title || !task.id) continue;
        listItems.push({
          id: `tasks:${str(list.id)}:${str(task.id)}`,
          source: "tasks",
          account: "Personal",
          title: text(task.title),
          detail: text(list.title, 70),
          url:
            safeProviderUrl(task.webViewLink, "tasks.google.com") ??
            safeProviderUrl(task.webViewLink, "assistant.google.com") ??
            "https://tasks.google.com/",
          activity: str(task.updated),
          due: dueDate(task.due),
          urgency: "normal",
          ...(str(task.notes) && { notes: str(task.notes).slice(0, 8192) }),
        });
      }
      next = str(result.nextPageToken);
      if (!next) break;
    }
    return { items: listItems, partial: Boolean(next) };
  })) {
    if (entry.status === "rejected") {
      partial = true;
      degraded = true;
    } else {
      items.push(...entry.value.items);
      partial ||= entry.value.partial;
    }
  }
  return {
    items,
    partial,
    degraded,
    note: degraded
      ? "Some Google Tasks lists or pages could not be checked."
      : partial
        ? "Showing the first pages of your Google Tasks."
        : "",
  };
}

const CONTEXT_FILE_NAMES = ["CONTEXT.md", "AGENTS.md", "CLAUDE.md"] as const;

/** Undoes how a path arrives when pasted: quotes, shell escapes, a file:// URL, or a leading ~. */
export function sharedContextHome(typed: string): string {
  let path = typed
    .trim()
    .replace(/^(['"])(.*)\1$/s, "$2")
    .trim();
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return path;
    }
  }
  path = path.replace(/\\(.)/g, "$1");
  if (path === "~" || path.startsWith("~/")) path = NodePath.join(NodeOS.homedir(), path.slice(1));
  return path;
}

/** The context file a typed path names: the file itself, or the context file in that folder. */
async function contextFileAt(typed: string): Promise<{ path: string } | { error: string }> {
  const path = sharedContextHome(typed);
  if (!NodePath.isAbsolute(path)) return { error: "Enter a full path that starts with / or ~." };
  const stat = await NodeFSP.stat(path).catch(() => null);
  if (!stat) return { error: "No file at that path. Check the spelling and try again." };
  if (stat.isFile()) return { path };
  for (const name of CONTEXT_FILE_NAMES) {
    const candidate = NodePath.join(path, name);
    if ((await NodeFSP.stat(candidate).catch(() => null))?.isFile()) return { path: candidate };
  }
  return {
    error: "That folder has no CONTEXT.md, AGENTS.md or CLAUDE.md. Pick the context file itself.",
  };
}

export async function sharedContext(saved: string) {
  const found = await contextFileAt(saved);
  if ("error" in found) throw new Error(found.error);
  const contents = await NodeFSP.readFile(found.path, "utf8");
  return teamLaneOrder(contents);
}

export async function readNebosWorkstreams(api: Connector, account: string) {
  const data = await api.action("CUSTOM_NEBOS_LIST_WORKSTREAMS", account);
  if (!Array.isArray(data.result)) throw new Error("NEBOS workstream index unavailable");
  return rows(data.result)
    .filter((row) => row.enabled === true)
    .flatMap((row) => [text(row.key, 80), text(row.title, 100)].filter(Boolean));
}

export async function readNebos(api: Connector, bindings: Bindings): Promise<Items> {
  const limit = 200;
  const reads = await Promise.allSettled(
    ["todo", "in_progress", "blocked", "review"].map((status) =>
      api.action("CUSTOM_NEBOS_TASK_LIST", bindings.nebos, { status, limit }).then((data) => {
        const tasks = obj(data.result).tasks;
        if (!Array.isArray(tasks)) throw new Error("NEBOS returned no task list");
        return rows(tasks);
      }),
    ),
  );
  if (reads.every((read) => read.status === "rejected")) throw new Error("NEBOS unavailable");
  const tasks = reads.flatMap((read) => (read.status === "fulfilled" ? read.value : []));
  const globalTasks = tasks.filter(
    (task) =>
      !task.clientId &&
      task.clientVisible === false &&
      ["todo", "in_progress", "review", "blocked"].includes(str(task.status)) &&
      task.id &&
      task.title,
  );
  const items = globalTasks.map((task): MissionControlItem => ({
    id: `nebos:${str(task.id)}`,
    source: "nebos",
    account: "NEBOS",
    title: text(task.title),
    detail: ["Internal task", str(task.status).replaceAll("_", " ")].join(" · "),
    url: bindings.nebosUrl ?? null,
    activity: str(task.updatedAt),
    due: dueDate(task.dueDate),
    urgency: ["urgent", "critical"].includes(str(task.priority).toLowerCase())
      ? "urgent"
      : task.priority === "high" || task.status === "blocked"
        ? "high"
        : "normal",
    taskContext: teamTaskContext(
      text(task.title),
      text(obj(task.project).name),
      Array.isArray(task.tags) ? task.tags.map((tag) => text(tag, 80)) : [],
      bindings.restrictedTerms,
    ),
  }));
  return {
    items,
    partial: reads.some((read) => read.status === "rejected" || read.value.length >= limit),
    degraded: reads.some((read) => read.status === "rejected"),
    note: items.length
      ? "Internal NEBOS tasks."
      : "No internal NEBOS tasks were found in the checked batches.",
  };
}

/**
 * Every connector Mission Control can read context from, set up or not. `source` and `account`
 * match the rows `sourceStatus` reports, so a caller can attach each connector's live state.
 */
export function connectorCatalog(bindings: Bindings | undefined) {
  const personal = "Personal";
  const mail = bindings?.mail ?? [];
  return [
    ...(mail.length
      ? mail.map(({ label, email }) => ({
          source: "email" as const,
          setup: "mailbox" as const,
          account: label,
          name: `Email · ${label}`,
          reads: email,
          enabled: true,
          needs: "",
        }))
      : [
          {
            source: "email" as const,
            setup: "mailbox" as const,
            account: "",
            name: "Email",
            reads: "",
            enabled: false,
            needs: "Add a mailbox with its Composio Gmail connection.",
          },
        ]),
    {
      source: "slack" as const,
      setup: "connection" as const,
      account: "Slack",
      name: "Slack",
      reads: "",
      enabled: Boolean(bindings?.slack),
      needs: "Add your Composio Slack connection.",
    },
    {
      source: "linear" as const,
      setup: "connection" as const,
      account: "Linear",
      name: "Linear",
      reads: bindings?.linearEmail ?? "",
      enabled: Boolean(bindings?.linear),
      needs: "Add your Composio Linear connection.",
    },
    {
      source: "tasks" as const,
      setup: "connection" as const,
      account: personal,
      name: "Google Tasks",
      reads: "",
      enabled: Boolean(bindings?.tasks),
      needs: "Add your Composio Google Tasks connection.",
    },
    {
      source: "nebos" as const,
      setup: "connection" as const,
      account: "NEBOS",
      name: "NEBOS",
      reads: bindings?.nebosUrl ?? "",
      enabled: Boolean(bindings?.nebos),
      needs: "Add your Composio NEBOS connection.",
    },
    {
      source: "srcos" as const,
      setup: "srcos" as const,
      account: personal,
      name: "SRC OS",
      reads: "",
      enabled: Boolean(bindings?.srcosTenant && bindings.srcosCredentialFile),
      needs: "Add your SRC OS tenant and credential file.",
    },
    {
      source: "context" as const,
      setup: "path" as const,
      account: "Workspace",
      name: "Workspace context file",
      reads: bindings?.contextFile ? NodePath.basename(bindings.contextFile) : "",
      enabled: Boolean(bindings?.contextFile),
      needs: "Point it at your shared context file.",
    },
    {
      source: "lessons" as const,
      setup: "none" as const,
      account: personal,
      name: "Lessons",
      reads: "",
      enabled: Boolean(bindings?.srcosCredentialFile),
      needs: "Set up SRC OS and lessons come with it.",
    },
    {
      source: "health" as const,
      setup: "path" as const,
      account: personal,
      name: "Health",
      reads: "",
      enabled: Boolean(bindings?.healthCommand),
      needs: "Point it at your local health server.",
    },
  ].filter(
    ({ source, enabled }) =>
      !bindings?.hideUnconfiguredConnectors ||
      enabled ||
      // Lessons uses the SRC OS setup form even when its tenant is missing.
      (source === "srcos" && Boolean(bindings.srcosCredentialFile)),
  );
}

export function sourceStatus(
  source: Source["source"],
  account: string,
  outcome: PromiseSettledResult<Items>,
): Source {
  return outcome.status === "fulfilled"
    ? {
        source,
        account,
        state: outcome.value.degraded ? "partial" : "ready",
        detail: outcome.value.note || "",
      }
    : {
        source,
        account,
        state: "unavailable",
        detail: (isProviderError(outcome.reason) && outcome.reason.hint) || sourceHints.unknown,
      };
}
