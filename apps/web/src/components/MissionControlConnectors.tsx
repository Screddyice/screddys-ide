import type { MissionControlConnector, MissionControlConnectorSetup } from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { MissionControlDeviceTransfer } from "./MissionControlDeviceTransfer";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const stateLabel = {
  ready: "Feeding context",
  partial: "Partly available",
  unavailable: "Not answering",
  off: "Not set up",
} satisfies Record<MissionControlConnector["state"], string>;

const stateDot = {
  ready: "bg-success",
  partial: "bg-warning",
  unavailable: "bg-destructive",
  off: "bg-muted-foreground/40",
} satisfies Record<MissionControlConnector["state"], string>;

/** How many connectors are giving Mission Control context right now. */
function connectorSummary(connectors: readonly MissionControlConnector[]): string {
  const feeding = connectors.filter(({ state }) => state === "ready" || state === "partial").length;
  return `${feeding} of ${connectors.length} connectors are feeding context`;
}

type Field = { readonly key: string; readonly label: string; readonly value: string };
const NEW_MAILBOX = { source: "email", account: "", reads: "", setup: "mailbox" } as const;
type SetupTarget = Pick<MissionControlConnector, "source" | "account" | "reads" | "setup">;

/** What a connector's setup form asks for. Connection names and file paths start empty: saved ones never leave the Mac's main process. */
function setupFields({ setup, account, reads }: SetupTarget): readonly Field[] {
  const connection = { key: "connection", label: "Composio connection name", value: "" };
  switch (setup) {
    case "connection":
      return [connection];
    case "mailbox":
      return [
        { key: "label", label: "Mailbox name", value: account },
        { key: "email", label: "Email address", value: reads },
        connection,
      ];
    case "srcos":
      return [
        { key: "tenant", label: "Tenant ID", value: "" },
        { key: "credentialFile", label: "Credential file path", value: "" },
      ];
    case "path":
      return [{ key: "path", label: "Full path", value: "" }];
    default:
      return [];
  }
}

/** The request that saves a form. With `values` left out it turns the connector off. */
function setupRequest(
  { source, account }: SetupTarget,
  values: Readonly<Record<string, string>> = {},
): MissionControlConnectorSetup | null {
  const value = (key: string) => (values[key] ?? "").trim();
  switch (source) {
    case "slack":
    case "linear":
    case "tasks":
    case "nebos":
      return { connector: source, connection: value("connection") };
    case "email":
      return {
        connector: "email",
        label: value("label") || account,
        email: value("email"),
        connection: value("connection"),
      };
    case "srcos":
      return {
        connector: "srcos",
        tenant: value("tenant"),
        credentialFile: value("credentialFile"),
      };
    case "context":
    case "health":
      return { connector: source, path: value("path") };
    default:
      return null;
  }
}

function SetupForm({
  target,
  title,
  canTurnOff,
  onDone,
  onCancel,
}: {
  readonly target: SetupTarget;
  readonly title: string;
  readonly canTurnOff: boolean;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const save =
    typeof window === "undefined" ? undefined : window.desktopBridge?.setMissionControlConnector;
  const fields = setupFields(target);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map(({ key, value }) => [key, value])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (request: MissionControlConnectorSetup | null) => {
    if (!save || !request) return;
    setBusy(true);
    const result = await Promise.resolve()
      .then(() => save(request))
      .catch(() => ({ ok: false as const, error: "Could not save. Try again." }));
    setBusy(false);
    if (result.ok) onDone();
    else setError(result.error);
  };
  return (
    <form
      aria-label={`Set up ${title}`}
      className="flex w-full flex-wrap items-end gap-2 pt-1"
      onSubmit={(event) => {
        event.preventDefault();
        void send(setupRequest(target, values));
      }}
    >
      {fields.map(({ key, label }) => (
        <label key={key} className="grid min-w-40 flex-1 gap-1 text-xs text-muted-foreground">
          {label}
          <Input
            size="sm"
            required
            // An existing mailbox keeps its name: the name is how the file finds it.
            readOnly={key === "label" && Boolean(target.account)}
            value={values[key] ?? ""}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setValues((current) => ({ ...current, [key]: next }));
            }}
          />
        </label>
      ))}
      <Button size="sm" type="submit" disabled={busy || !save}>
        Save
      </Button>
      {canTurnOff ? (
        <Button
          size="sm"
          type="button"
          variant="destructive-outline"
          disabled={busy || !save}
          onClick={() => void send(setupRequest(target))}
        >
          Turn off
        </Button>
      ) : null}
      <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      {error ? (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** The Context view: every connector Mission Control can read from, and whether each is working. */
export function MissionControlConnectors() {
  const read =
    typeof window === "undefined" ? undefined : window.desktopBridge?.getMissionControlConnectors;
  const [revision, setRevision] = useState(0);
  /** The row whose setup form is open; "new" is the form that adds a mailbox. */
  const [open, setOpen] = useState<string | null>(null);
  const saved = () => {
    setOpen(null);
    setRevision((current) => current + 1);
  };
  /** The row being reconnected, then what went wrong with it, if anything. */
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; error: string } | null>(null);
  const reconnect = async (id: string, connector: MissionControlConnector) => {
    const send = window.desktopBridge?.reconnectMissionControlConnector;
    if (!send) return;
    setReconnecting(id);
    setProblem(null);
    const result = await Promise.resolve()
      .then(() => send({ source: connector.source, account: connector.account }))
      .catch(() => ({ ok: false as const, error: "Could not reconnect. Try again." }));
    setReconnecting(null);
    if (!result.ok) return setProblem({ id, error: result.error });
    // No account sign-in to renew: read it again, and offer its setup if it has one.
    if (!result.signedIn && connector.state !== "ready" && connector.setup !== "none") setOpen(id);
    else setOpen(null);
    setRevision((current) => current + 1);
  };
  const [result, setResult] = useState<{
    revision: number;
    connectors?: readonly MissionControlConnector[];
  }>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads an external IPC list and drops the answer if the view closed or was refreshed meanwhile
  useEffect(() => {
    if (!read) return;
    let active = true;
    void read().then(
      (connectors) => {
        if (active) setResult({ revision, connectors });
      },
      () => {
        if (active) setResult({ revision });
      },
    );
    return () => {
      active = false;
    };
  }, [read, revision]);

  if (!read) {
    return (
      <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground">
        Connectors are shown in the Screddy Mac app.
      </p>
    );
  }
  const loading = result?.revision !== revision;
  const connectors = result?.connectors;
  return (
    <section aria-label="Context connectors" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-sm text-muted-foreground">
          {connectors
            ? connectorSummary(connectors)
            : loading
              ? "Checking your connectors…"
              : "Could not read your connectors. Try again."}
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => setRevision((current) => current + 1)}
        >
          <RefreshCwIcon aria-hidden="true" className={cn(loading && "animate-spin")} />
          Check again
        </Button>
      </div>
      {connectors ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          <MissionControlDeviceTransfer />
          {connectors.map((connector) => {
            const id = `${connector.source}:${connector.account}`;
            return (
              <li
                key={id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-sm"
              >
                <span className="font-medium">{connector.name}</span>
                {connector.reads ? (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {connector.reads}
                  </span>
                ) : null}
                <span className="ml-auto flex items-center gap-1.5 text-xs">
                  <span
                    aria-hidden="true"
                    className={cn("size-2 rounded-full", stateDot[connector.state])}
                  />
                  {stateLabel[connector.state]}
                </span>
                {connector.state !== "off" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Reconnect ${connector.name}`}
                    disabled={reconnecting !== null}
                    onClick={() => void reconnect(id, connector)}
                  >
                    {reconnecting === id ? "Reconnecting…" : "Reconnect"}
                  </Button>
                ) : null}
                {connector.setup !== "none" && open !== id ? (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${connector.state === "off" ? "Set up" : "Change"} ${connector.name}`}
                    onClick={() => setOpen(id)}
                  >
                    {connector.state === "off" ? "Set up" : "Change"}
                  </Button>
                ) : null}
                {connector.note ? (
                  <p className="w-full text-xs text-muted-foreground">{connector.note}</p>
                ) : null}
                {reconnecting === id ? (
                  <p role="status" className="w-full text-xs text-muted-foreground">
                    Finish signing in in your browser, if it opened. This row updates by itself.
                  </p>
                ) : null}
                {problem?.id === id ? (
                  <p role="alert" className="w-full text-xs text-destructive">
                    {problem.error}
                  </p>
                ) : null}
                {open === id ? (
                  <SetupForm
                    target={connector}
                    title={connector.name}
                    canTurnOff={connector.state !== "off"}
                    onDone={saved}
                    onCancel={() => setOpen(null)}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {connectors?.some(({ source, account }) => source === "email" && account) ? (
        open === "new" ? (
          <SetupForm
            target={NEW_MAILBOX}
            title="another mailbox"
            canTurnOff={false}
            onDone={saved}
            onCancel={() => setOpen(null)}
          />
        ) : (
          <Button size="sm" variant="outline" onClick={() => setOpen("new")}>
            Add a mailbox
          </Button>
        )
      ) : null}
      <p className="text-xs text-muted-foreground">
        Connect each account in Composio first, then enter its connection name here.{" "}
        <strong className="font-medium">Reconnect</strong> signs an account in again and saves the
        new connection for you. Saved connection names and file paths stay on this Mac and are not
        shown again.
      </p>
    </section>
  );
}
