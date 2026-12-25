import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ChevronDownIcon, CornerLeftUpIcon, EllipsisIcon } from "lucide-react";
import {
  memo,
  use,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { formatCount, formatTokens } from "@t3tools/shared/usageFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { WorkspaceChromeHideButton } from "../WorkspaceChromeHideButton";
import { AppearanceToggleButton } from "./AppearanceToggleButton";
import { SplitContext, SplitThreadButton } from "./SplitThreadButton";
import { PrimarySplitPaneMoveContext, SplitPaneMoveHandle } from "./SplitPaneMoveHandle";
import { PromptModeControl } from "./PromptModeControl";
import { SplitPaneChromeOverflowButton } from "./SplitPaneChromeOverflowButton";
import {
  CHAT_HEADER_HIDE_APPEARANCE_CLASS,
  CHAT_HEADER_NARROWEST_HIDDEN_CLASS,
  CHAT_HEADER_HIDE_SPLIT_LABEL_CLASS,
  FOLD_HIDE_BELOW_APPEARANCE_CLASS,
  FOLD_HIDE_BELOW_SPLIT_CLASS,
} from "./splitPaneChromeFold";
import { useSplitPaneChromeMenu } from "~/hooks/useSplitPaneChromeMenu";
import { GuestShareIndicator } from "./GuestShareControls";
import { OverflowMarquee } from "./OverflowMarquee";
import { useQuietThreadProjection } from "../../state/entities";
import { runningAgents, runningAgentsLabel } from "./runningAgents";

interface ChatHeaderProps {
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  activeThreadTotalTokens?: number | undefined;
  activeThreadRunning: boolean;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  splitPaneControls?: ReactNode;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  onNewThreadInProject: () => void;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

function ThreadTokenTotal({ tokens }: { readonly tokens: number }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="min-w-0 max-w-full overflow-hidden whitespace-nowrap text-muted-foreground text-xs tabular-nums" />
        }
      >
        <OverflowMarquee>{formatTokens(tokens) + " tokens"}</OverflowMarquee>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {formatCount(tokens)} tokens used in this thread, input (including cache) plus output.
      </TooltipPopup>
    </Tooltip>
  );
}

function ThreadRunningAgents(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadRunning: boolean;
}) {
  const subagents = useQuietThreadProjection(props.threadRef)?.projection.subagents ?? [];
  const agents = runningAgents({ threadRunning: props.threadRunning, subagents });
  const label = runningAgentsLabel(agents);
  if (label === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="info" size="sm" className="shrink-0" />}>
        {label}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {agents.threadRunning ? <p>This thread's agent is working.</p> : null}
        {agents.subagents.length > 0 ? (
          <>
            <p>Subagents running now:</p>
            <ul className="list-disc ps-4">
              {agents.subagents.map((agent) => (
                <li key={agent.id}>{agent.name}</li>
              ))}
            </ul>
          </>
        ) : null}
      </TooltipPopup>
    </Tooltip>
  );
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  activeThreadTotalTokens,
  activeThreadRunning,
  isServerThread,
  activeProject,
  parentThreadLink,
  splitPaneControls,
  onOpenThread,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
}: ChatHeaderProps) {
  const activeProjectName = activeProject?.isScratch ? "No project" : activeProject?.title;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const splitWorkspaceHasTitlebar = (use(SplitContext)?.paneCount ?? 1) > 1;
  const movePane = use(PrimarySplitPaneMoveContext);
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    parentThreadLink,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to rename thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const foldedChromeMenu = useSplitPaneChromeMenu();
  const { openMenu, closeMenu } = useThreadActionMenu({
    extraMenu: foldedChromeMenu,
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, event.currentTarget);
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show([{ id: "project-settings", label: "Project settings", icon: "settings" }], {
          x: event.clientX,
          y: event.clientY,
        })
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY });
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
    } else if (event.key === "Escape") {
      renameCommittedRef.current = true;
      setRenaming(null);
    }
  };
  const titleEditor = renamingTitle !== null && (
    <input
      autoFocus
      dir="auto"
      aria-label="Thread title"
      className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
      defaultValue={renamingTitle}
      onBlur={(event) => {
        if (renameCommittedRef.current) return;
        if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest("button")) {
          setRenaming(null);
          return;
        }
        commitRename(event.currentTarget.value);
      }}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleRenameKeyDown}
    />
  );
  if (splitPaneControls) {
    return (
      <div
        className="flex min-w-0 flex-1 items-center gap-1"
        onContextMenu={handleHeaderContextMenu}
      >
        {movePane && <SplitPaneMoveHandle move={movePane} title={activeThreadTitle} />}
        {titleEditor || splitPaneControls}
        {isServerThread ? (
          <span className={cn("flex shrink-0", FOLD_HIDE_BELOW_SPLIT_CLASS)}>
            <PromptModeControl threadRef={activeThreadRef} />
          </span>
        ) : null}
        <span className={cn("flex shrink-0", FOLD_HIDE_BELOW_APPEARANCE_CLASS)}>
          <WorkspaceChromeHideButton />
        </span>
        {parentThreadLink ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Open parent thread: ${parentThreadLink.title}`}
            onClick={() => onOpenThread(parentThreadLink.threadId)}
          >
            <CornerLeftUpIcon aria-hidden />
          </Button>
        ) : null}
        {isServerThread ? (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Thread actions for ${activeThreadTitle}`}
              aria-haspopup="menu"
              onClick={openMenuFromTitle}
            >
              <EllipsisIcon aria-hidden />
            </Button>
            <GuestShareIndicator threadRef={activeThreadRef} />
          </>
        ) : (
          <SplitPaneChromeOverflowButton />
        )}
      </div>
    );
  }
  return (
    <div
      ref={breadcrumbContainerRef}
      data-single-pane-header={splitWorkspaceHasTitlebar ? undefined : ""}
      className={cn(
        "@container/chat-header flex min-w-0 flex-1 items-center gap-2 sm:gap-3",
        // Room for the window's fixed panel toggles: one beside an open right panel, else three.
        rightPanelOpen ? "pr-10" : !splitWorkspaceHasTitlebar && "pr-30",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      {movePane && <SplitPaneMoveHandle move={movePane} title={activeThreadTitle} />}
      <WorkspaceBreadcrumb
        ariaLabel="Thread breadcrumb"
        className="flex-1 overflow-clip [overflow-clip-margin:2px]"
      >
        {activeProject ? (
          <>
            <WorkspaceBreadcrumbItem className="shrink">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`New thread in ${activeProjectName}`}
                      onClick={onNewThreadInProject}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <ProjectFavicon project={activeProject} className="size-3.5" />
                  <WorkspaceBreadcrumbText
                    className={cn("max-w-40", CHAT_HEADER_NARROWEST_HIDDEN_CLASS)}
                  >
                    {activeProjectName}
                  </WorkspaceBreadcrumbText>
                </TooltipTrigger>
                <TooltipPopup side="top">New thread in {activeProjectName}</TooltipPopup>
              </Tooltip>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        {parentThreadLink ? (
          <>
            <WorkspaceBreadcrumbItem>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Open parent thread: ${parentThreadLink.title}`}
                      onClick={() => onOpenThread(parentThreadLink.threadId)}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {parentThreadLink.title}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}
                </TooltipTrigger>
                <TooltipPopup side="top">{parentThreadLink.title}</TooltipPopup>
              </Tooltip>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
          {titleEditor ||
            (isServerThread ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Thread actions for ${activeThreadTitle}`}
                      aria-haspopup="menu"
                      onClick={openMenuFromTitle}
                      onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                      className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                    <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                  </h2>
                  <ChevronDownIcon
                    aria-hidden
                    data-thread-title-chevron
                    className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100"
                  />
                </TooltipTrigger>
                <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <h2
                      aria-label={activeThreadTitle}
                      className="min-w-0 flex-1"
                      dir={textDirection(activeThreadTitle)}
                    />
                  }
                >
                  <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                </TooltipTrigger>
                <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
              </Tooltip>
            ))}
          {renamingTitle === null && activeThreadLinkOrigin ? (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="info" size="sm" />}>
                From {activeThreadLinkOrigin}
              </TooltipTrigger>
              <TooltipPopup side="top">
                Started by an agent on {activeThreadLinkOrigin} through a linked environment.
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {renamingTitle === null && isServerThread ? (
            <span className={cn("me-1.5 flex shrink-0", CHAT_HEADER_NARROWEST_HIDDEN_CLASS)}>
              <PromptModeControl threadRef={activeThreadRef} />
            </span>
          ) : null}
          {renamingTitle === null ? (
            <ThreadRunningAgents
              threadRef={isServerThread ? activeThreadRef : null}
              threadRunning={activeThreadRunning}
            />
          ) : null}
          {renamingTitle === null && activeThreadTotalTokens ? (
            <ThreadTokenTotal tokens={activeThreadTotalTokens} />
          ) : null}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {splitWorkspaceHasTitlebar ? (
        <WorkspaceChromeHideButton />
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <span className={cn("flex", CHAT_HEADER_NARROWEST_HIDDEN_CLASS)}>
            <SplitThreadButton labelClassName={CHAT_HEADER_HIDE_SPLIT_LABEL_CLASS} />
          </span>
          <span className={cn("flex items-center gap-1", CHAT_HEADER_HIDE_APPEARANCE_CLASS)}>
            <AppearanceToggleButton />
            <WorkspaceChromeHideButton />
          </span>
          <SplitPaneChromeOverflowButton />
        </div>
      )}
      {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}
    </div>
  );
});
