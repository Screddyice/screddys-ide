// @effect-diagnostics nodeBuiltinImport:off -- Run the connector against an isolated executable and its output files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import {
  bindingsAt,
  connector,
  connectorCatalog,
  readMail,
  readSlack,
  reconnectConnector,
  saveConnectorSetup,
  sharedContextHome,
  sourceHints,
  sourceStatus,
} from "./sources.ts";

it("explains why a source failed with fixed text, never the provider's own message", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-composio-test-"));
  try {
    const bin = NodePath.join(directory, ".composio");
    await NodeFSP.mkdir(bin);
    // `composio proxy <url> --toolkit <kit> --account <selector>` exits 0 and prints the provider body.
    await NodeFSP.writeFile(NodePath.join(bin, "composio"), '#!/bin/sh\ncat "$PWD/$6.json"\n', {
      mode: 0o700,
    });
    const api = connector(directory);
    const failed = async (account: string, body: unknown, slack = false) => {
      await NodeFSP.writeFile(NodePath.join(directory, `${account}.json`), JSON.stringify(body));
      const [outcome] = await Promise.allSettled([
        slack
          ? readSlack(api, account, "2026-11-27")
          : readMail(
              api,
              { label: "Consulting", email: "consult@example.com", selector: account },
              null,
              "inbox-replies",
            ),
      ]);
      return sourceStatus(slack ? "slack" : "email", "Consulting", outcome!);
    };
    const google = [
      {
        account: "disabled",
        code: 400,
        status: "FAILED_PRECONDITION",
        message: "Mail service not enabled",
        reason: "failedPrecondition",
        detail: /Google Workspace.*Admin console/,
      },
      {
        account: "expired",
        code: 401,
        status: "UNAUTHENTICATED",
        message: "Request had invalid authentication credentials.",
        detail: /expired.*Reconnect/,
      },
      {
        account: "denied",
        code: 403,
        status: "PERMISSION_DENIED",
        message: "Request had insufficient authentication scopes.",
        detail: /not allowed/,
      },
      {
        account: "limited",
        code: 403,
        status: "PERMISSION_DENIED",
        message: "User-rate limit exceeded.",
        reason: "userRateLimitExceeded",
        detail: /limiting requests/,
      },
      {
        account: "precondition",
        code: 400,
        status: "FAILED_PRECONDITION",
        message: "Precondition check failed.",
        reason: "failedPrecondition",
        detail: /^The existing connection did not return usable data\.$/,
      },
      {
        account: "unknown",
        code: 500,
        status: "INTERNAL",
        message: "Backend Error",
        detail: /^The existing connection did not return usable data\.$/,
      },
    ];
    const fixed = Object.values(sourceHints);
    for (const { account, detail, reason, ...error } of google) {
      const status = await failed(account, {
        error: { ...error, ...(reason && { errors: [{ reason }] }) },
      });
      expect(status.state).toBe("unavailable");
      expect(status.detail).toMatch(detail);
      expect(fixed).toContain(status.detail);
    }
    const slack = await failed("revoked", { ok: false, error: "token_revoked" }, true);
    expect(slack.state).toBe("unavailable");
    expect(slack.detail).toMatch(/expired.*Reconnect/);
    expect(fixed).toContain(slack.detail);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("reads a Composio result file only from that execution's temporary directory", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-composio-test-"));
  try {
    const outside = NodePath.join(directory, "outside.json");
    await NodeFSP.writeFile(
      outside,
      JSON.stringify({ successful: true, logId: "fixture", data: { result: [] } }),
    );
    const bin = NodePath.join(directory, ".composio");
    await NodeFSP.mkdir(bin);
    await NodeFSP.writeFile(
      NodePath.join(bin, "composio"),
      [
        "#!/bin/sh",
        'p="$TMPDIR/result.json"',
        'if [ "$4" = outside ]; then p="$PWD/outside.json"; fi',
        'if [ "$4" = link ]; then ln -s "$PWD/outside.json" "$p"; fi',
        'if [ "$4" = inside ]; then printf \'%s\' \'{"successful":true,"logId":"fixture","data":{"result":[1,2]}}\' > "$p"; fi',
        'printf \'{"successful":true,"storedInFile":true,"logId":"fixture","outputFilePath":"%s"}\\n\' "$p"',
      ].join("\n"),
      { mode: 0o700 },
    );
    const api = connector(directory);
    await expect(api.action("CUSTOM_NEBOS_LIST_WORKSTREAMS", "inside")).resolves.toEqual({
      result: [1, 2],
    });
    await expect(api.action("CUSTOM_NEBOS_LIST_WORKSTREAMS", "outside")).rejects.toThrow(/outside/);
    await expect(api.action("CUSTOM_NEBOS_LIST_WORKSTREAMS", "link")).rejects.toThrow(/outside/);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("saves one connector's setup, keeps everything else in the file, and reads it back", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-setup-test-"));
  const file = NodePath.join(directory, "mission-control.json");
  try {
    await NodeFSP.writeFile(
      file,
      JSON.stringify({
        linear: "linear_work",
        futureSetting: { kept: true },
        mail: [{ label: "Work", email: "me@example.com", selector: "gmail_work" }],
      }),
    );
    expect(
      await saveConnectorSetup(directory, { connector: "slack", connection: "slack_me" }),
    ).toEqual({ ok: true });
    expect(
      await saveConnectorSetup(directory, {
        connector: "email",
        label: "Home",
        email: "home@example.com",
        connection: "gmail_home",
      }),
    ).toEqual({ ok: true });
    const context = NodePath.join(directory, "context.md");
    await NodeFSP.writeFile(context, "# Team\n");
    expect(await saveConnectorSetup(directory, { connector: "context", path: context })).toEqual({
      ok: true,
    });
    // An empty value turns a connector off.
    expect(await saveConnectorSetup(directory, { connector: "linear", connection: "" })).toEqual({
      ok: true,
    });

    const saved = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    expect(saved.futureSetting).toEqual({ kept: true });
    expect(saved).not.toHaveProperty("linear");
    expect(await bindingsAt(directory)).toMatchObject({
      slack: "slack_me",
      linear: "",
      contextFile: NodePath.join(directory, "context.md"),
      mail: [
        { label: "Work", email: "me@example.com", selector: "gmail_work" },
        { label: "Home", email: "home@example.com", selector: "gmail_home" },
      ],
    });
    expect((await NodeFSP.stat(file)).mode & 0o777).toBe(0o600);
    expect((await NodeFSP.readdir(directory)).sort()).toEqual([
      "context.md",
      "mission-control.json",
    ]);

    // Removing a mailbox leaves the others.
    await saveConnectorSetup(directory, {
      connector: "email",
      label: "Work",
      email: "",
      connection: "",
    });
    expect((await bindingsAt(directory))?.mail.map(({ label }) => label)).toEqual(["Home"]);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("accepts a context path however it was pasted, and a folder holding the context file", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-setup-test-"));
  const folder = NodePath.join(directory, "team context");
  const context = NodePath.join(folder, "CONTEXT.md");
  try {
    await NodeFSP.mkdir(folder);
    await NodeFSP.writeFile(context, "# Team\n");
    for (const path of [
      context,
      ` "${context}" `,
      `'${context}'`,
      context.replaceAll(" ", "\\ "),
      folder,
      `file://${encodeURI(context)}`,
    ]) {
      expect(await saveConnectorSetup(directory, { connector: "context", path })).toEqual({
        ok: true,
      });
      expect((await bindingsAt(directory))?.contextFile).toBe(context);
    }
    expect(
      await saveConnectorSetup(directory, {
        connector: "context",
        path: NodePath.join(directory, "missing.md"),
      }),
    ).toEqual({ ok: false, error: "No file at that path. Check the spelling and try again." });
    const empty = NodePath.join(directory, "empty");
    await NodeFSP.mkdir(empty);
    expect(await saveConnectorSetup(directory, { connector: "context", path: empty })).toEqual({
      ok: false,
      error: "That folder has no CONTEXT.md, AGENTS.md or CLAUDE.md. Pick the context file itself.",
    });
    expect(sharedContextHome("~/notes/context.md")).toBe(
      NodePath.join(NodeOS.homedir(), "notes/context.md"),
    );
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("refuses a value Mission Control would ignore, and leaves the file as it was", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-setup-test-"));
  const file = NodePath.join(directory, "mission-control.json");
  try {
    const before = JSON.stringify({ slack: "slack_me" });
    await NodeFSP.writeFile(file, before);
    for (const setup of [
      { connector: "slack", connection: "--flag" },
      { connector: "nebos", connection: "has spaces" },
      { connector: "email", label: "Work", email: "not-an-email", connection: "gmail_work" },
      { connector: "health", path: "relative/server" },
      { connector: "srcos", tenant: "not-a-tenant", credentialFile: "/fixture/srcos.json" },
    ] as const) {
      expect(await saveConnectorSetup(directory, setup)).toMatchObject({ ok: false });
    }
    expect(await NodeFSP.readFile(file, "utf8")).toBe(before);

    // A file that is not valid JSON is never overwritten.
    await NodeFSP.writeFile(file, "{ broken");
    expect(await saveConnectorSetup(directory, { connector: "slack", connection: "ok" })).toEqual({
      ok: false,
      error: "mission-control.json could not be read. Fix or remove the file, then try again.",
    });
    expect(await NodeFSP.readFile(file, "utf8")).toBe("{ broken");
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("creates mission-control.json on the first setup", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-setup-test-"));
  try {
    expect(
      await saveConnectorSetup(directory, { connector: "tasks", connection: "tasks_me" }),
    ).toEqual({ ok: true });
    expect((await bindingsAt(directory))?.tasks).toBe("tasks_me");
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("reconnects an account with a fresh sign-in and saves the new connection by itself", async () => {
  const directory = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "screddy-reconnect-test-"),
  );
  try {
    const bin = NodePath.join(directory, ".composio");
    await NodeFSP.mkdir(bin);
    // `composio link <toolkit> --alias <alias>` signs in; `composio link <toolkit> --list` lists accounts.
    // The fake finishes the sign-in for every toolkit except Linear.
    await NodeFSP.writeFile(
      NodePath.join(bin, "composio"),
      `#!/bin/sh
if [ "$3" = "--list" ]; then cat "$PWD/$2.accounts" 2>/dev/null || echo '{"items":[]}'; exit 0; fi
echo "$2 $4" >> "$PWD/links"
[ "$2" = "linear" ] || printf '{"items":[{"alias":"%s","status":"ACTIVE"}]}' "$4" > "$PWD/$2.accounts"
`,
      { mode: 0o700 },
    );
    const base = NodePath.join(directory, "base");
    await saveConnectorSetup(base, { connector: "slack", connection: "slack_old" });
    await saveConnectorSetup(base, { connector: "linear", connection: "linear_old" });
    await saveConnectorSetup(base, {
      connector: "email",
      label: "Work",
      email: "me@example.com",
      connection: "gmail_old",
    });
    const now = 1_800_000_000_000;
    const alias = (source: string) => `screddy-${source}-${now.toString(36)}`;

    expect(
      await reconnectConnector(directory, base, { source: "slack", account: "Slack" }, now),
    ).toEqual({ ok: true, signedIn: true });
    expect(
      await reconnectConnector(directory, base, { source: "email", account: "Work" }, now),
    ).toEqual({ ok: true, signedIn: true });
    // A sign-in that never finishes leaves the saved connection alone.
    expect(
      await reconnectConnector(directory, base, { source: "linear", account: "Linear" }, now),
    ).toEqual({ ok: false, error: "The sign-in was not finished. Press Reconnect to try again." });
    expect(await bindingsAt(base)).toMatchObject({
      slack: alias("slack"),
      linear: "linear_old",
      mail: [{ label: "Work", email: "me@example.com", selector: alias("email") }],
    });
    expect(await NodeFSP.readFile(NodePath.join(directory, "links"), "utf8")).toBe(
      `slack ${alias("slack")}\ngmail ${alias("email")}\nlinear ${alias("linear")}\n`,
    );

    // Nothing is signed in for a connector that was never set up, or one with no account sign-in.
    expect(
      await reconnectConnector(directory, base, { source: "tasks", account: "Personal" }, now),
    ).toEqual({ ok: false, error: "Set this connector up first, then reconnect it." });
    expect(
      await reconnectConnector(directory, base, { source: "context", account: "Workspace" }, now),
    ).toEqual({ ok: true, signedIn: false });
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("reads a capped sample as working, and only failed reads as partly available", () => {
  const status = (value: Parameters<typeof sourceStatus>[2]) =>
    sourceStatus("email", "Personal", value).state;
  expect(status({ status: "fulfilled", value: { items: [], partial: true } })).toBe("ready");
  expect(status({ status: "fulfilled", value: { items: [], partial: true, degraded: true } })).toBe(
    "partial",
  );
});

it("can limit the connector list to configured sources without probing them", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-catalog-"));
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "mission-control.json"),
      JSON.stringify({
        hideUnconfiguredConnectors: true,
        contextFile: NodePath.join(dir, "workspace"),
        healthCommand: NodePath.join(dir, "health-reader"),
      }),
    );
    const bindings = (await bindingsAt(dir))!;
    const catalog = connectorCatalog(bindings);
    const partial = connectorCatalog({ ...bindings, srcosCredentialFile: "/fixture/srcos.json" });
    expect(partial.map(({ source }) => source)).toEqual(["srcos", "context", "lessons", "health"]);
    expect(catalog.map(({ source }) => source)).toEqual(["context", "health"]);
    expect(connectorCatalog(undefined).some(({ source }) => source === "email")).toBe(true);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
