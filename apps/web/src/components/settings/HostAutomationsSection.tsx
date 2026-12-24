import type { HostAutomation, HostAutomations } from "@t3tools/contracts";
import { MessageSquareIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const groups = [
  ["scheduled", "Scheduled"],
  ["background", "Always running"],
  ["login", "At login"],
  ["on-demand", "On demand"],
] as const satisfies readonly (readonly [HostAutomation["kind"], string])[];

const states: Record<
  HostAutomation["state"],
  readonly [string, "success" | "outline" | "error" | "warning" | "secondary"]
> = {
  running: ["Running", "success"],
  idle: ["Ready", "outline"],
  failed: ["Failed", "error"],
  "not-loaded": ["Not loaded", "warning"],
  paused: ["Paused", "secondary"],
  disabled: ["Disabled", "secondary"],
  unknown: ["System", "outline"],
};

function sourceLabel({ source, scope }: HostAutomation) {
  if (source === "cron") return "Cron";
  if (source === "codex") return "Codex";
  return scope === "system" ? "System launchd" : "Launch agent";
}

function stateText(item: HostAutomation) {
  const [label] = states[item.state];
  return item.detail && item.state === "failed" ? `${label} · ${item.detail}` : label;
}

const deletePrompt = (item: HostAutomation) => {
  if (item.source === "cron") return `Remove ${item.name} from your crontab?`;
  if (item.source === "codex")
    return `Move the Codex automation ${item.name} to the Trash? You can put it back from the Trash.`;
  if (item.scope === "system")
    return `Move ${item.name} to the Trash and stop it? macOS may ask for an administrator password. You can put it back from the Trash.`;
  return `Move ${item.name} to the Trash and stop it? You can put it back from the Trash.`;
};

/** The opening message for a chat about one job, so the agent knows which file to change. */
export function hostAutomationChatPrompt(item: HostAutomation): string {
  return [
    `I want to change this ${sourceLabel(item).toLowerCase()} on my Mac:`,
    "",
    `- Name: ${item.name}`,
    `- File: ${item.path}`,
    `- Runs: ${item.schedule}`,
    ...(item.command ? [`- Command: ${item.command}`] : []),
    `- State: ${stateText(item)}`,
    "",
    "Read the file first, tell me what it does, and ask what I want changed before editing it.",
  ].join("\n");
}

function AutomationRow({
  item,
  onEditInChat,
  onDelete,
}: {
  item: HostAutomation;
  onEditInChat: ((item: HostAutomation) => void) | undefined;
  onDelete: ((item: HostAutomation) => void) | undefined;
}) {
  const [, variant] = states[item.state];
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-all">{item.name}</span>
          <Badge variant="outline">{sourceLabel(item)}</Badge>
        </span>
      }
      description={
        <span className="flex min-w-0 flex-col gap-1">
          <span>{item.schedule}</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <code className="truncate font-mono text-xs">{item.command ?? item.path}</code>
              }
            />
            <TooltipPopup variant="code" className="max-w-xl break-all">
              {item.command ? `${item.command} (${item.path})` : item.path}
            </TooltipPopup>
          </Tooltip>
        </span>
      }
      control={
        <span className="flex items-center gap-1">
          <Badge variant={variant}>{stateText(item)}</Badge>
          {onEditInChat ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Edit ${item.name} in chat`}
              title="Edit in chat"
              onClick={() => onEditInChat(item)}
            >
              <MessageSquareIcon className="size-3.5" />
            </Button>
          ) : null}
          {onDelete ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Delete ${item.name}`}
              title="Delete"
              onClick={() => onDelete(item)}
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          ) : null}
        </span>
      }
    />
  );
}

/**
 * Everything this Mac runs on a schedule or in the background: launchd jobs, cron lines and Codex
 * automations. The desktop app reads them when the page opens and on Refresh. Every listed job
 * can be deleted, and any job can be opened in a new chat to change it.
 */
export function HostAutomationsSection({
  onEditInChat,
}: {
  readonly onEditInChat?: (item: HostAutomation) => void;
} = {}) {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    revision: number;
    data?: HostAutomations;
    failed: boolean;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads this Mac's jobs over desktop IPC and drops a reply that arrives after the page closed.
  useEffect(() => {
    if (!bridge?.getHostAutomations) return;
    let active = true;
    void bridge.getHostAutomations().then(
      (data) => {
        if (active) setResult({ revision, data, failed: false });
      },
      () => {
        if (active)
          setResult((previous) => ({
            revision,
            failed: true,
            ...(previous?.data ? { data: previous.data } : {}),
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, revision]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteJob = bridge?.deleteHostAutomation;
  const onDelete = deleteJob
    ? async (item: HostAutomation) => {
        const message = deletePrompt(item);
        const confirmed =
          (await requestConfirmDialog(message, { variant: "destructive" })) ??
          window.confirm(message);
        if (!confirmed) return;
        const outcome = await deleteJob(item).catch((error: unknown) => ({
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        }));
        setDeleteError(outcome.ok ? null : outcome.error);
        if (outcome.ok) setRevision((current) => current + 1);
      }
    : undefined;
  const loading = result?.revision !== revision;
  const data = result?.data;
  const failed = result?.failed === true && !data;

  if (!bridge?.getHostAutomations || data?.available === false) return null;
  return (
    <SettingsSection
      title="On this Mac"
      variant="plain"
      headerAction={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={loading}
          onClick={() => setRevision((current) => current + 1)}
        >
          <RefreshCwIcon className={cn("size-3", loading && "animate-spin")} />
          Refresh
        </Button>
      }
    >
      {failed ? (
        <SettingsSection title="Unavailable">
          <SettingsRow title="This Mac's scheduled jobs could not be read." />
        </SettingsSection>
      ) : !data ? (
        <SettingsSection title="Loading">
          <SettingsRow title="Reading launch agents, cron and Codex automations…" />
        </SettingsSection>
      ) : (
        <div className="space-y-6">
          {deleteError ? (
            <p role="alert" className="text-destructive text-sm">
              {deleteError}
            </p>
          ) : null}
          {groups.map(([kind, title]) => {
            const items = data.items.filter((item) => item.kind === kind);
            return items.length ? (
              <SettingsSection key={kind} title={`${title} · ${items.length}`}>
                {items.map((item) => (
                  <AutomationRow
                    key={item.id}
                    item={item}
                    onEditInChat={onEditInChat}
                    onDelete={onDelete ? (job) => void onDelete(job) : undefined}
                  />
                ))}
              </SettingsSection>
            ) : null;
          })}
        </div>
      )}
    </SettingsSection>
  );
}
