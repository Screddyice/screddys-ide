import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn, newMessageId } from "~/lib/utils";
import {
  parseScopedThreadKey,
  scopedProjectKey,
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { ArrowUpRightIcon, MessageSquareIcon, PlusIcon, XIcon } from "lucide-react";
import {
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate } from "@tanstack/react-router";

import { ComposerHandleContext } from "../../composerHandleContext";
import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import {
  type DesktopSplitPane,
  type DesktopSplitWorkspaceRoute,
  readDesktopSplitWorkspace,
  sameDesktopSplitWorkspaceRoute,
  saveDesktopSplitWorkspace,
} from "../../desktopSplitWorkspace";
import { isElectron } from "../../env";
import { useEnsureProjectFolder } from "../../hooks/useEnsureProjectFolder";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useWorkspaceChromeHidden } from "../../workspaceChromeHidden";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import {
  readThreadShell,
  useAnyEnvironmentHiding,
  useProjects,
  useHiddenThreadKeys,
  useQuietThreadShell,
  useVisibleThreadShells,
} from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useEnvironmentShellStatus } from "../../state/shell";
import { useEnvironmentThread, useOpenThreadFamily } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveWorkingStartedAt } from "../Sidebar.logic";
import ChatView from "../ChatView";
import { WorkspaceChromeHideButton } from "../WorkspaceChromeHideButton";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { AppearanceToggleButton } from "./AppearanceToggleButton";
import {
  PrimarySplitPaneMoveContext,
  SplitPaneMoveHandle,
  type SplitPaneMove,
} from "./SplitPaneMoveHandle";
import { SplitPaneResizeHandle } from "./SplitPaneResizeHandle";
import {
  PrimarySplitPaneSelectorContext,
  SplitPaneThreadSelector,
  splitPaneChromeAttrs,
  splitPaneChromeClass,
  splitPaneHeaderClass,
} from "./SplitPaneThreadSelector";
import { buildProjectPickerChoices, type ProjectPickerChoice } from "./projectPickerChoices";
import { SplitContext, SplitThreadButton, type SplitPaneCount } from "./SplitThreadButton";
import { groupSplitPickerThreads, splitPickerWorkingLabel } from "./splitThreadPicker";
import { PRIMARY_PANE_ID, planSplitThreadOpen, type SplitSlotModel } from "./splitPaneSelection";
import {
  dropZonePlacesSourceFirst,
  orientationForDropZone,
  readSplitPaneOrientation,
  saveSplitPaneOrientation,
  splitDropZoneAt,
  type SplitPaneDropZone,
  type SplitPaneOrientation,
} from "./splitPaneOrientation";
import { registerSplitWorkspaceOpenHandler } from "./splitWorkspaceOpen";
import {
  FOLD_HIDE_BELOW_APPEARANCE_CLASS,
  FOLD_HIDE_BELOW_SPLIT_CLASS,
} from "./splitPaneChromeFold";
import { SplitPaneChromeOverflowButton } from "./SplitPaneChromeOverflowButton";
import {
  threadContextDropTargetProps,
  threadContextSnapAreaProps,
  threadContextSnapTargetProps,
  useThreadContextDrop,
  type ThreadContextSnapEdge,
} from "./threadContextDrag";

const gridClasses = {
  1: "grid-rows-[minmax(0,1fr)]",
  2: "@min-[36rem]/split-workspace:grid-rows-[minmax(0,1fr)]",
  3: "@min-[36rem]/split-workspace:min-h-[34rem] @min-[36rem]/split-workspace:grid-rows-[var(--split-rows,repeat(2,minmax(0,1fr)))]",
  4: "@min-[36rem]/split-workspace:min-h-[34rem] @min-[36rem]/split-workspace:grid-rows-[var(--split-rows,repeat(2,minmax(0,1fr)))]",
} satisfies Record<SplitPaneCount, string>;
const stackedRowBoundaries = [0, 1, 2];

/**
 * Split and light/dark controls at the top-left of the first pane. They live inside that pane so
 * they follow its width: the light/dark toggle folds into the pane's "..." menu below
 * `PANE_FOLD_APPEARANCE_REM`, and the split picker below `PANE_FOLD_SPLIT_REM`.
 */
function SplitWorkspaceLeadingControls() {
  const [chromeHidden] = useWorkspaceChromeHidden();
  if (chromeHidden) return null;
  return (
    <div
      data-split-workspace-controls
      className={cn(
        "pointer-events-none absolute top-0 left-0 z-20 flex h-[var(--workspace-topbar-height)] items-center pl-1.5",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      <div className="pointer-events-auto flex items-center gap-0.5 [-webkit-app-region:no-drag]">
        <span className={cn("flex", FOLD_HIDE_BELOW_SPLIT_CLASS)}>
          <SplitThreadButton compact />
        </span>
        <span className={cn("flex", FOLD_HIDE_BELOW_APPEARANCE_CLASS)}>
          <AppearanceToggleButton />
        </span>
      </div>
    </div>
  );
}

function splitThreadKey(thread: EnvironmentThreadShell) {
  return scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
}

interface Pane {
  readonly id: string;
  readonly primary?: false;
  readonly selection: string;
  readonly draftId?: DraftId | undefined;
}

const primarySlot = { id: "primary", primary: true } as const;
type PaneSlot = Pane | typeof primarySlot;

type SplitLayoutElement = HTMLDivElement & {
  startViewTransition?: (update: () => void) => ViewTransition;
};

function createPane(): Pane {
  return { id: newMessageId(), selection: "" };
}

function restoreSlots(
  route: DesktopSplitWorkspaceRoute,
  currentThread: ScopedThreadRef | null,
): readonly PaneSlot[] | null {
  const saved = readDesktopSplitWorkspace();
  if (!saved || !sameDesktopSplitWorkspaceRoute(saved.route, route)) return null;
  const seen = new Set(currentThread ? [scopedThreadKey(currentThread)] : []);
  const drafts = useComposerDraftStore.getState();
  return saved.panes.map((entry) => {
    if (entry.kind === "primary") return primarySlot;
    const pane = createPane();
    if (entry.kind === "draft") {
      const draft = drafts.getDraftSession(entry.draftId);
      const promoted = drafts.getPromotedDraftRedirect(entry.draftId);
      const ref = promoted ?? draft?.promotedTo ?? draft;
      if (!ref) return pane;
      const key = scopedThreadKey(ref);
      if (seen.has(key)) return pane;
      seen.add(key);
      return promoted ? { ...pane, selection: key } : { ...pane, draftId: entry.draftId };
    }
    if (entry.kind === "thread") {
      const key = scopedThreadKey(entry.threadRef);
      if (seen.has(key)) return pane;
      seen.add(key);
      return { ...pane, selection: key };
    }
    return pane;
  });
}

export function SplitThreadWorkspace({
  children,
  currentThread = null,
  initialPaneCount = 1,
  standalone = false,
  persistenceRoute,
}: {
  readonly children?: ReactNode;
  readonly currentThread?: ScopedThreadRef | null;
  readonly initialPaneCount?: SplitPaneCount;
  readonly standalone?: boolean;
  readonly persistenceRoute?: DesktopSplitWorkspaceRoute;
}) {
  const primaryPaneCount = standalone ? 0 : 1;
  const [slots, setSlots] = useState<readonly PaneSlot[]>(
    () =>
      (persistenceRoute && restoreSlots(persistenceRoute, currentThread)) ?? [
        ...(standalone ? [] : [primarySlot]),
        ...Array.from({ length: initialPaneCount - primaryPaneCount }, createPane),
      ],
  );
  const panes = slots.filter((slot): slot is Pane => !slot.primary);
  const [openPickerId, setOpenPickerId] = useState<string | null>(null);
  const [chromeHidden] = useWorkspaceChromeHidden();
  if (chromeHidden && openPickerId !== null) setOpenPickerId(null);
  const visiblePickerId = chromeHidden ? null : openPickerId;
  const primaryPickerId = useId();
  const primarySelectorRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const layoutRef = useRef<SplitLayoutElement>(null);
  const paneCount = slots.length as SplitPaneCount;
  const [orientation, setOrientationState] =
    useState<SplitPaneOrientation>(readSplitPaneOrientation);
  const setOrientation = (next: SplitPaneOrientation) => {
    saveSplitPaneOrientation(next);
    if (next !== orientation) transitionLayout(() => setOrientationState(next));
  };
  // Stacking by drag applies to the two-pane split; other counts keep their fixed grids.
  const stackable = paneCount === 2;
  const stackedByChoice = stackable && orientation === "rows";
  const stackedTracks = `--split-stack-${paneCount}` as const;
  const primaryKey = currentThread ? scopedThreadKey(currentThread) : null;
  const primaryPickerOpen = visiblePickerId === primarySlot.id;
  const snapEnabled = !standalone && paneCount === 1 && primaryKey !== null;
  const promotions = useComposerDraftStore((store) => store.promotedDraftRedirects);
  const drafts = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps desktop storage in sync with committed pane order and draft promotion before quit
  useLayoutEffect(() => {
    if (!persistenceRoute) return;
    if (slots.length < 2) {
      saveDesktopSplitWorkspace(null);
      return;
    }
    const savedPanes = slots.map((slot): DesktopSplitPane => {
      if (slot.primary) return { kind: "primary" };
      if (slot.draftId) {
        const promoted = promotions[slot.draftId];
        return promoted
          ? { kind: "thread", threadRef: promoted }
          : { kind: "draft", draftId: slot.draftId };
      }
      const ref = parseScopedThreadKey(slot.selection);
      return ref ? { kind: "thread", threadRef: ref } : { kind: "blank" };
    });
    saveDesktopSplitWorkspace({ route: persistenceRoute, panes: savedPanes });
  }, [persistenceRoute, promotions, slots]);
  const selectedThreadKey = (pane: Pane) => {
    const promoted = pane.draftId ? promotions[pane.draftId] : undefined;
    const draft = pane.draftId ? drafts[pane.draftId] : undefined;
    if (promoted) return scopedThreadKey(promoted);
    if (draft) return scopedThreadKey(draft.promotedTo ?? draft);
    return pane.selection;
  };
  const slotModels = (
    currentSlots: readonly PaneSlot[],
    routeKey: string | null,
  ): SplitSlotModel[] =>
    currentSlots.map((slot) =>
      slot.primary
        ? {
            id: PRIMARY_PANE_ID,
            primary: true,
            threadKey: routeKey,
            selection: "",
          }
        : {
            id: slot.id,
            primary: false,
            threadKey: selectedThreadKey(slot) || null,
            selection: slot.selection,
            ...(slot.draftId ? { draftId: slot.draftId } : {}),
          },
    );
  const slotsFromModels = (models: readonly SplitSlotModel[]): PaneSlot[] =>
    models.map((model) =>
      model.primary
        ? primarySlot
        : {
            id: model.id,
            selection: model.selection,
            ...(model.draftId ? { draftId: model.draftId as DraftId } : {}),
          },
    );
  const [focusedPaneId, setFocusedPaneId] = useState<string>(
    () => slots.find((slot) => slot.primary)?.id ?? slots[0]?.id ?? PRIMARY_PANE_ID,
  );
  const [previousPrimaryKey, setPreviousPrimaryKey] = useState(primaryKey);
  if (previousPrimaryKey !== primaryKey) {
    setPreviousPrimaryKey(primaryKey);
    if (primaryPickerOpen) setOpenPickerId(null);
    if (primaryKey) {
      const plan = planSplitThreadOpen({
        slots: slotModels(slots, previousPrimaryKey),
        focusedPaneId,
        primaryThreadKey: previousPrimaryKey,
        requestedKey: primaryKey,
        source: "route",
      });
      if (plan.action === "apply") {
        setSlots(slotsFromModels(plan.slots));
        setFocusedPaneId(plan.focusedPaneId);
      }
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this workspace's sidebar click handler for the mounted split layout
  useEffect(
    () =>
      registerSplitWorkspaceOpenHandler((threadRef) => {
        const plan = planSplitThreadOpen({
          slots: slotModels(slots, primaryKey),
          focusedPaneId,
          primaryThreadKey: primaryKey,
          requestedKey: scopedThreadKey(threadRef),
          source: "sidebar",
        });
        if (plan.action !== "apply") return false;
        setSlots(slotsFromModels(plan.slots));
        setFocusedPaneId(plan.focusedPaneId);
        setOpenPickerId(null);
        return true;
      }),
    [focusedPaneId, primaryKey, slotModels, slots, slotsFromModels],
  );
  const allThreads = useVisibleThreadShells(panes.length > 0);
  const threads = sortThreads(
    allThreads.filter(
      (thread) =>
        !thread.lineage.sideChat &&
        thread.deletedAt === null &&
        thread.archivedAt === null &&
        splitThreadKey(thread) !== primaryKey,
    ),
    "updated_at",
  );
  function transitionLayout(update: () => void) {
    const layout = layoutRef.current;
    if (
      !layout?.startViewTransition ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      update();
      return;
    }
    const transition = layout.startViewTransition(() => flushSync(update));
    void transition.finished.catch(() => undefined);
    void transition.ready.catch(() => undefined);
  }

  function setPaneCount(count: SplitPaneCount) {
    if (count === paneCount) {
      setOpenPickerId(null);
      return;
    }
    const nextLength = count - primaryPaneCount;
    const newPanes = Array.from({ length: nextLength }, createPane);
    transitionLayout(() => {
      setSlots((previous) => {
        const retained = previous.filter((slot) => !slot.primary).slice(0, nextLength);
        return [
          ...previous.filter((slot) => slot.primary || retained.includes(slot)),
          ...newPanes.slice(retained.length),
        ];
      });
      setOpenPickerId(null);
    });
  }

  function snapThread(edge: ThreadContextSnapEdge, refs: ReadonlyArray<ScopedThreadRef>) {
    if (!snapEnabled) return;
    const nextThread = refs.find((ref) => {
      if (scopedThreadKey(ref) === primaryKey) return false;
      const thread = readThreadShell(ref);
      return thread && !thread.lineage.sideChat && !thread.deletedAt && !thread.archivedAt;
    });
    if (!nextThread) return;
    const nextPane = { ...createPane(), selection: scopedThreadKey(nextThread) };
    transitionLayout(() =>
      setSlots((previous) =>
        previous.length !== 1
          ? previous
          : edge === "left"
            ? [nextPane, ...previous]
            : [...previous, nextPane],
      ),
    );
  }

  function moveInfo(id: string, index: number): SplitPaneMove | null {
    const destinations = slots.flatMap((slot, slotIndex) =>
      slot.id === id || (slot.primary && !primaryKey)
        ? []
        : [
            {
              id: slot.id,
              number: slotIndex + 1,
              empty: !slot.primary && !slot.selection && !slot.draftId,
            },
          ],
    );
    if (destinations.length === 0) return null;
    return {
      number: index + 1,
      destinations,
      findTarget: ({ x, y }) => {
        const pane = document
          .elementFromPoint(x, y)
          ?.closest<HTMLElement>("[data-split-move-target]");
        if (!pane || pane.parentElement !== layoutRef.current) return null;
        const targetId = pane.dataset.splitMoveTarget;
        if (!targetId || !destinations.some((destination) => destination.id === targetId)) {
          return null;
        }
        const zone: SplitPaneDropZone = stackable
          ? splitDropZoneAt(pane.getBoundingClientRect(), { x, y })
          : "center";
        const preview =
          zone === "center"
            ? pane.querySelector<HTMLElement>(":scope > [data-split-move-preview]")
            : pane.querySelector<HTMLElement>(`:scope > [data-split-drop-zone="${zone}"]`);
        return preview ? { id: targetId, preview, zone } : null;
      },
      moveTo: (targetId, zone = "center") => {
        if (!destinations.some((destination) => destination.id === targetId)) return;
        const nextOrientation =
          stackable && zone !== "center" ? orientationForDropZone(zone, orientation) : orientation;
        if (nextOrientation !== orientation) saveSplitPaneOrientation(nextOrientation);
        transitionLayout(() => {
          if (nextOrientation !== orientation) setOrientationState(nextOrientation);
          setSlots((previous) => {
            const sourceIndex = previous.findIndex((slot) => slot.id === id);
            const targetIndex = previous.findIndex((slot) => slot.id === targetId);
            if (sourceIndex < 0 || targetIndex < 0) return previous;
            const source = previous[sourceIndex]!;
            const target = previous[targetIndex]!;
            if (zone === "center" || !stackable) {
              return previous.map((slot) =>
                slot === source ? target : slot === target ? source : slot,
              );
            }
            const rest = previous.filter((slot) => slot !== source);
            const at = rest.indexOf(target);
            const insertAt = dropZonePlacesSourceFirst(zone) ? at : at + 1;
            return [...rest.slice(0, insertAt), source, ...rest.slice(insertAt)];
          });
          setOpenPickerId(null);
        });
      },
      ...(stackable ? { orientation, setOrientation } : {}),
    };
  }

  function closePrimaryPicker() {
    setOpenPickerId((current) => (current === primarySlot.id ? null : current));
  }

  const primaryPane = (index: number) => (
    <div
      key={primarySlot.id}
      data-split-layout-pane
      data-split-pane-focused={focusedPaneId === primarySlot.id || undefined}
      onMouseDown={() => setFocusedPaneId(primarySlot.id)}
      data-split-move-target={paneCount > 1 && primaryKey ? primarySlot.id : undefined}
      {...(snapEnabled ? threadContextSnapAreaProps(primaryKey) : {})}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-background",
        paneCount > 1 && "@container/chat-pane",
        paneCount > 1 && focusedPaneId === primarySlot.id && "z-[1] ring-1 ring-inset ring-ring/70",
        paneCount === 3 && index === 0 && "@min-[36rem]/split-workspace:col-span-2",
      )}
    >
      <PrimarySplitPaneMoveContext value={primaryKey ? moveInfo(primarySlot.id, index) : null}>
        <PrimarySplitPaneSelectorContext
          value={
            paneCount > 1 && primaryKey
              ? {
                  controls: {
                    ref: primarySelectorRef,
                    paneNumber: index + 1,
                    pickerId: primaryPickerId,
                    open: primaryPickerOpen,
                    onToggle: () => setOpenPickerId(primaryPickerOpen ? null : primarySlot.id),
                  },
                  headerClassName: cn(
                    splitPaneChromeClass(index, paneCount, stackedByChoice),
                    isElectron && "drag-region",
                    index === 0 && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
                  ),
                  headerAttrs: splitPaneChromeAttrs(index, paneCount, {
                    leadingControls: index === 0,
                    stacked: stackedByChoice,
                  }),
                  picker: primaryPickerOpen && (
                    <SplitThreadPicker
                      id={primaryPickerId}
                      paneNumber={index + 1}
                      threads={threads}
                      otherSelections={panes.map(selectedThreadKey)}
                      onDismiss={() => {
                        closePrimaryPicker();
                        primarySelectorRef.current?.focus();
                      }}
                      onChoose={(key) => {
                        const ref = parseScopedThreadKey(key);
                        if (!ref) return;
                        closePrimaryPicker();
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(ref),
                        });
                      }}
                      onDraft={(draftId) => {
                        closePrimaryPicker();
                        void navigate({ to: "/draft/$draftId", params: { draftId } });
                      }}
                    />
                  ),
                }
              : null
          }
        >
          {children}
        </PrimarySplitPaneSelectorContext>
      </PrimarySplitPaneMoveContext>
      {paneCount > 1 && index === 0 ? <SplitWorkspaceLeadingControls /> : null}
      {paneCount > 1 && primaryKey && <SplitMovePreview />}
      {stackable && primaryKey && <SplitDropZones />}
      {snapEnabled && (
        <>
          <SplitSnapPreview edge="left" onDrop={snapThread} />
          <SplitSnapPreview edge="right" onDrop={snapThread} />
        </>
      )}
    </div>
  );

  return (
    <SplitContext value={{ paneCount, setPaneCount, stacked: stackedByChoice }}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="@container/split-workspace min-h-0 min-w-0 flex-1 overflow-auto">
          <div
            ref={layoutRef}
            data-split-layout-active={paneCount > 1 || undefined}
            data-split-pane-count={paneCount}
            data-split-orientation={stackable ? orientation : undefined}
            className={cn(
              "split-thread-layout relative grid h-full grid-cols-[minmax(0,1fr)]",
              gridClasses[paneCount],
              paneCount > 1 &&
                "gap-px bg-border @max-[36rem]/split-workspace:min-h-(--split-stack-height) @max-[36rem]/split-workspace:grid-rows-(--split-stack-template) @min-[36rem]/split-workspace:grid-cols-[var(--split-columns,repeat(2,minmax(0,1fr)))]",
            )}
            style={
              {
                "--split-stack-height": `${paneCount * 17}rem`,
                "--split-stack-template": `var(${stackedTracks},repeat(${paneCount},minmax(0,1fr)))`,
              } as CSSProperties
            }
          >
            {slots.map((pane, index) =>
              pane.primary ? (
                primaryPane(index)
              ) : (
                <SplitPane
                  key={pane.id}
                  id={pane.id}
                  index={index}
                  focused={paneCount > 1 && focusedPaneId === pane.id}
                  onFocusPane={() => setFocusedPaneId(pane.id)}
                  fillsRow={paneCount === 3 && index === 0}
                  move={moveInfo(pane.id, index)}
                  threads={threads}
                  pickerOpen={visiblePickerId === pane.id}
                  onPickerOpenChange={(open) =>
                    setOpenPickerId((current) =>
                      open ? pane.id : current === pane.id ? null : current,
                    )
                  }
                  selection={selectedThreadKey(pane)}
                  draftId={pane.draftId}
                  setSelection={(value, onlyIfBlank) =>
                    setSlots((previous) => {
                      const target = previous.find((other) => other.id === pane.id);
                      if (
                        !target ||
                        target.primary ||
                        (onlyIfBlank && (selectedThreadKey(target) || target.draftId))
                      ) {
                        return previous;
                      }
                      if (
                        value &&
                        (value === primaryKey ||
                          previous.some(
                            (other) =>
                              !other.primary &&
                              other.id !== pane.id &&
                              selectedThreadKey(other) === value,
                          ))
                      ) {
                        return previous;
                      }
                      return previous.map((other) =>
                        !other.primary && other.id === pane.id
                          ? { ...other, selection: value, draftId: undefined }
                          : other,
                      );
                    })
                  }
                  setDraft={(draftId) =>
                    setSlots((previous) =>
                      previous.map((other) =>
                        !other.primary && other.id === pane.id
                          ? { ...other, selection: "", draftId }
                          : other,
                      ),
                    )
                  }
                  otherSelections={panes
                    .filter((other) => other.id !== pane.id)
                    .map(selectedThreadKey)}
                  close={
                    paneCount > 1
                      ? () => {
                          transitionLayout(() => {
                            setSlots((previous) =>
                              previous.filter((other) => other.id !== pane.id),
                            );
                            setOpenPickerId((current) => (current === pane.id ? null : current));
                            setFocusedPaneId((current) =>
                              current === pane.id ? PRIMARY_PANE_ID : current,
                            );
                          });
                        }
                      : undefined
                  }
                  standalone={standalone}
                />
              ),
            )}
            {paneCount > 1 && (
              <SplitPaneResizeHandle
                axis="columns"
                index={0}
                trackProperty="--split-columns"
                className={cn(
                  "hidden @min-[36rem]/split-workspace:block",
                  stackedByChoice && "@min-[36rem]/split-workspace:hidden",
                )}
                style={{ gridColumn: "1 / 2", gridRow: paneCount === 3 ? "2 / 3" : "1 / -1" }}
              />
            )}
            {paneCount > 2 && (
              <SplitPaneResizeHandle
                axis="rows"
                index={0}
                trackProperty="--split-rows"
                className="hidden @min-[36rem]/split-workspace:block"
                style={{ gridColumn: "1 / -1", gridRow: "1 / 2" }}
              />
            )}
            {stackedRowBoundaries.slice(0, paneCount - 1).map((index) => (
              <SplitPaneResizeHandle
                key={`${paneCount}:${index}`}
                axis="rows"
                index={index}
                trackProperty={stackedTracks}
                className={cn(
                  "@min-[36rem]/split-workspace:hidden",
                  stackedByChoice && "@min-[36rem]/split-workspace:block",
                )}
                style={{ gridColumn: "1 / 2", gridRow: `${index + 1} / ${index + 2}` }}
              />
            ))}
          </div>
        </div>
      </div>
    </SplitContext>
  );
}

const splitDropPreviewClass =
  "split-thread-drop-preview pointer-events-none absolute z-30 grid place-items-center rounded-lg bg-primary/15 opacity-0 ring-2 ring-primary/60 ring-inset data-[thread-context-over=true]:opacity-100";

const dropZoneLabels: Record<Exclude<SplitPaneDropZone, "center">, string> = {
  top: "Stack on top",
  bottom: "Stack underneath",
  left: "Place on the left",
  right: "Place on the right",
};

/** Edge highlights shown while a pane is dragged over another pane in a two-pane split. */
function SplitDropZones() {
  return (
    <>
      {(["top", "bottom", "left", "right"] as const).map((zone) => (
        <div
          key={zone}
          data-split-drop-zone={zone}
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute z-30 grid place-items-center rounded-lg bg-primary/15 opacity-0 ring-2 ring-primary/60 ring-inset data-[split-drop-active=true]:opacity-100",
            zone === "top" && "inset-x-0 top-0 h-[30%]",
            zone === "bottom" && "inset-x-0 bottom-0 h-[30%]",
            zone === "left" && "inset-y-0 left-0 w-[30%]",
            zone === "right" && "inset-y-0 right-0 w-[30%]",
          )}
        >
          <span className="rounded-md bg-background px-3 py-2 text-sm font-medium shadow">
            {dropZoneLabels[zone]}
          </span>
        </div>
      ))}
    </>
  );
}

function SplitMovePreview({ blank = false }: { blank?: boolean }) {
  return (
    <div
      data-split-move-preview
      aria-hidden="true"
      className={cn(splitDropPreviewClass, "inset-0")}
    >
      <span className="rounded-md bg-background px-3 py-2 text-sm font-medium shadow">
        {blank ? "Move thread here" : "Swap panes"}
      </span>
    </div>
  );
}

function SplitSnapPreview({
  edge,
  onDrop,
}: {
  readonly edge: ThreadContextSnapEdge;
  readonly onDrop: (edge: ThreadContextSnapEdge, refs: ReadonlyArray<ScopedThreadRef>) => void;
}) {
  const target = useRef<HTMLDivElement>(null);
  useThreadContextDrop(target, null, edge, (refs) => onDrop(edge, refs));
  return (
    <div
      ref={target}
      {...threadContextSnapTargetProps(edge)}
      aria-hidden="true"
      className={cn(
        splitDropPreviewClass,
        "h-1/2 w-full @min-[36rem]/split-workspace:h-full @min-[36rem]/split-workspace:w-1/2",
        edge === "left" ? "top-0 left-0" : "right-0 bottom-0",
      )}
    >
      <span className="rounded-md bg-background px-3 py-2 text-sm font-medium shadow">
        Open in split pane
      </span>
    </div>
  );
}

function SplitPane({
  id,
  index,
  focused,
  onFocusPane,
  fillsRow,
  move,
  threads,
  pickerOpen,
  onPickerOpenChange,
  selection,
  draftId,
  setSelection,
  setDraft,
  otherSelections,
  close,
  standalone,
}: {
  readonly id: string;
  readonly index: number;
  readonly focused: boolean;
  readonly onFocusPane: () => void;
  readonly fillsRow: boolean;
  readonly move: SplitPaneMove | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pickerOpen: boolean;
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly selection: string;
  readonly draftId?: DraftId | undefined;
  readonly setSelection: (selection: string, onlyIfBlank?: boolean) => void;
  readonly setDraft: (draftId: DraftId) => void;
  readonly otherSelections: readonly string[];
  readonly close: (() => void) | undefined;
  readonly standalone: boolean;
}) {
  const split = use(SplitContext);
  const paneCount = split?.paneCount ?? 1;
  const stacked = split?.stacked ?? false;
  const paneNumber = index + 1;
  const pickerId = useId();
  const selectorRef = useRef<HTMLButtonElement>(null);
  const dropTarget = useRef<HTMLElement>(null);
  const promoted = useComposerDraftStore((store) =>
    draftId ? store.getPromotedDraftRedirect(draftId) : null,
  );
  const draft = useComposerDraftStore((store) => (draftId ? store.getDraftSession(draftId) : null));
  const selectedRef = promoted ?? (draft ? null : parseScopedThreadKey(selection));
  const selectedShell = useQuietThreadShell(selectedRef);
  const shellStatus = useEnvironmentShellStatus(selectedRef?.environmentId ?? null);
  const hiddenKeys = useHiddenThreadKeys();
  const hidingAnywhere = useAnyEnvironmentHiding();
  const { isReady: environmentsReady, presentationById } = useEnvironments();
  useOpenThreadFamily(selectedRef, shellStatus === "live" && selectedShell === null);
  const thread = draft
    ? null
    : (threads.find((item) => splitThreadKey(item) === selection) ??
      (selectedShell &&
      !selectedShell.archivedAt &&
      !selectedShell.deletedAt &&
      !selectedShell.lineage.sideChat &&
      !hiddenKeys.has(
        threadKey({ environmentId: selectedShell.environmentId, threadId: selectedShell.id }),
      )
        ? selectedShell
        : null));
  const unlistedRef = thread || selectedShell ? null : selectedRef;
  const unlisted = useEnvironmentThread(
    unlistedRef?.environmentId ?? null,
    unlistedRef?.threadId ?? null,
  );
  const unlistedThread = Option.getOrNull(unlisted.data)?.thread;
  const unavailable =
    (selectedRef !== null && hiddenKeys.has(threadKey(selectedRef))) ||
    (selectedShell !== null && !thread) ||
    unlisted.status === "deleted" ||
    (unlistedThread != null &&
      (unlistedThread.archivedAt !== null ||
        unlistedThread.deletedAt !== null ||
        unlistedThread.lineage.sideChat ||
        hidingAnywhere)) ||
    (environmentsReady && selectedRef !== null && !presentationById.has(selectedRef.environmentId));
  const openThreadRef = unavailable
    ? null
    : thread
      ? scopeThreadRef(thread.environmentId, thread.id)
      : unlistedThread
        ? unlistedRef
        : promoted;
  const blank = selection === "" && !draftId;
  const paneTitle =
    thread?.title ??
    (!unavailable ? unlistedThread?.title : undefined) ??
    (promoted || draft ? "New thread" : null);
  const [chromeHidden] = useWorkspaceChromeHidden();
  useThreadContextDrop(dropTarget, null, pickerId, (refs) => {
    if (!blank) return;
    const key = refs
      .map(scopedThreadKey)
      .find(
        (candidate) =>
          !otherSelections.includes(candidate) &&
          threads.some((item) => splitThreadKey(item) === candidate),
      );
    if (!key) return;
    setSelection(key, true);
    onPickerOpenChange(false);
  });

  return (
    <section
      ref={dropTarget}
      {...(blank ? threadContextDropTargetProps() : {})}
      data-side-chat-pane
      data-split-layout-pane
      data-split-pane-focused={focused || undefined}
      onMouseDown={onFocusPane}
      data-split-move-target={move ? id : undefined}
      aria-label={`Pane ${paneNumber}`}
      className={cn(
        "@container/chat-pane relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-background",
        focused && "z-[1] ring-1 ring-inset ring-ring/70",
        blank && "data-[thread-context-over=true]:bg-accent/40",
        fillsRow && "@min-[36rem]/split-workspace:col-span-2",
      )}
    >
      {chromeHidden ? null : (
        <div
          data-split-pane-header
          {...splitPaneChromeAttrs(index, paneCount, {
            leadingControls: (standalone || paneCount > 1) && index === 0,
            stacked,
          })}
          className={cn(
            splitPaneHeaderClass,
            splitPaneChromeClass(index, paneCount, stacked),
            (standalone || isElectron) && "drag-region",
            index === 0 && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {move && !blank && <SplitPaneMoveHandle move={move} title={paneTitle ?? "Thread"} />}
          <SplitPaneThreadSelector
            ref={selectorRef}
            paneNumber={paneNumber}
            title={paneTitle}
            pickerId={pickerId}
            open={pickerOpen}
            onToggle={() => onPickerOpenChange(!pickerOpen)}
          />
          {(standalone && openThreadRef) || (draftId && draft) ? (
            <Button
              size="icon-sm"
              variant="ghost"
              render={
                openThreadRef ? (
                  <Link
                    to="/$environmentId/$threadId"
                    params={{
                      environmentId: openThreadRef.environmentId,
                      threadId: openThreadRef.threadId,
                    }}
                    aria-label={`Open pane ${paneNumber} thread in full view`}
                  />
                ) : draftId ? (
                  <Link
                    to="/draft/$draftId"
                    params={{ draftId }}
                    aria-label={`Open pane ${paneNumber} draft in full view`}
                  />
                ) : undefined
              }
            >
              <ArrowUpRightIcon />
            </Button>
          ) : null}
          {close ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Close pane ${paneNumber}`}
              onClick={close}
            >
              <XIcon />
            </Button>
          ) : null}
          {standalone && index === 0 ? (
            <span className={cn("flex shrink-0", FOLD_HIDE_BELOW_APPEARANCE_CLASS)}>
              <WorkspaceChromeHideButton />
            </span>
          ) : null}
          {index === 0 && (standalone || paneCount > 1) ? <SplitPaneChromeOverflowButton /> : null}
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className={cn("flex min-h-0 flex-1 flex-col", pickerOpen && "invisible")}
          data-split-pane-content={blank ? "blank" : "thread"}
          inert={pickerOpen}
        >
          {openThreadRef || (draftId && draft) ? (
            <ComposerHandleContext value={null}>
              {openThreadRef ? (
                <ChatView
                  key={draftId ?? selection}
                  routeKind="server"
                  environmentId={openThreadRef.environmentId}
                  threadId={openThreadRef.threadId}
                  splitPane
                />
              ) : draftId && draft ? (
                <ChatView
                  key={draftId}
                  routeKind="draft"
                  draftId={draftId}
                  environmentId={draft.environmentId}
                  threadId={draft.threadId}
                  splitPane
                />
              ) : null}
            </ComposerHandleContext>
          ) : blank ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-sm">
              <div className="split-thread-drop-hint flex flex-col items-center gap-2 text-muted-foreground">
                <MessageSquareIcon className="size-5" aria-hidden />
                <span>Drag a thread here</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center px-4 text-center text-sm text-muted-foreground">
              {unavailable ? "Thread unavailable" : "Restoring thread…"}
            </div>
          )}
        </div>
        {pickerOpen ? (
          <SplitThreadPicker
            id={pickerId}
            paneNumber={paneNumber}
            threads={threads}
            otherSelections={otherSelections}
            canClear={!blank}
            onDismiss={() => {
              onPickerOpenChange(false);
              selectorRef.current?.focus();
            }}
            onChoose={(key) => {
              setSelection(key);
              onPickerOpenChange(false);
            }}
            onDraft={(id) => {
              setDraft(id);
              onPickerOpenChange(false);
            }}
          />
        ) : null}
      </div>
      {(standalone || paneCount > 1) && index === 0 && !chromeHidden ? (
        <SplitWorkspaceLeadingControls />
      ) : null}
      {move && <SplitMovePreview blank={blank} />}
      {move?.orientation !== undefined && <SplitDropZones />}
    </section>
  );
}

function SplitThreadPicker({
  id,
  paneNumber,
  threads,
  otherSelections,
  canClear = false,
  onDismiss,
  onChoose,
  onDraft,
}: {
  readonly id: string;
  readonly paneNumber: number;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly otherSelections: readonly string[];
  readonly canClear?: boolean;
  readonly onDismiss: () => void;
  readonly onChoose: (key: string) => void;
  readonly onDraft: (id: DraftId) => void;
}) {
  const [query, setQuery] = useState("");
  const [choosingProject, setChoosingProject] = useState(false);
  const search = query.trim().toLocaleLowerCase();
  const matchingThreads = threads.filter(
    (item) =>
      !otherSelections.includes(splitThreadKey(item)) &&
      item.title.toLocaleLowerCase().includes(search),
  );
  return (
    <div
      id={id}
      role="group"
      aria-label={`Threads for pane ${paneNumber}`}
      className="split-thread-picker absolute inset-0 z-30 flex flex-col bg-background px-2 pb-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onDismiss();
        }
      }}
    >
      {choosingProject ? (
        <SplitDraftProjectPicker onBack={() => setChoosingProject(false)} onOpenDraft={onDraft} />
      ) : (
        <>
          <div className="shrink-0 pt-2">
            <Input
              nativeInput
              autoFocus
              aria-label="Search threads"
              placeholder="Search threads…"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <div className="shrink-0 py-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => setChoosingProject(true)}
            >
              <PlusIcon aria-hidden="true" />
              New thread
            </Button>
          </div>
          <div className="min-h-0 overflow-y-auto">
            {canClear && !search ? (
              <ThreadOption onClick={() => onChoose("")}>
                <span className="min-w-0 truncate">Clear pane</span>
              </ThreadOption>
            ) : null}
            <SplitPickerThreadList threads={matchingThreads} onChoose={onChoose} />
            {matchingThreads.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">No matching threads</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

function SplitDraftProjectPicker({
  onBack,
  onOpenDraft,
}: {
  readonly onBack: () => void;
  readonly onOpenDraft: (draftId: DraftId) => void;
}) {
  const projects = useProjects();
  const { environments } = useEnvironments();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const createDraft = useNewThreadHandler();
  const ensureProjectFolder = useEnsureProjectFolder();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels draft creation if the pane or picker closes while project defaults load
  useEffect(() => () => request.current?.abort(), []);
  const connected = new Set(
    environments
      .filter(({ connection }) => connection.phase === "connected")
      .map(({ environmentId }) => environmentId),
  );
  const choices = buildProjectPickerChoices(
    projects.filter(
      (project) => connected.has(project.environmentId) && operable.has(project.environmentId),
    ),
  );

  async function chooseProject(choice: ProjectPickerChoice<EnvironmentProject>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(false);
    const projectId =
      choice.kind === "project"
        ? choice.project.id
        : await ensureProjectFolder(choice.environmentId, choice.workspaceRoot);
    if (controller.signal.aborted) return;
    if (!projectId) {
      request.current = null;
      setPending(false);
      setError(true);
      return;
    }
    const environmentId =
      choice.kind === "project" ? choice.project.environmentId : choice.environmentId;
    const result = await createDraft(scopeProjectRef(environmentId, projectId), {
      pane: { signal: controller.signal },
    }).catch(() => null);
    request.current = null;
    if (controller.signal.aborted) return;
    setPending(false);
    if (result) onOpenDraft(result.draftId);
    else setError(true);
  }

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 py-2">
        <span className="px-2 text-sm font-medium">
          {pending ? "Opening draft…" : "Choose a project"}
        </span>
        <Button size="sm" variant="ghost" onClick={onBack}>
          Back
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {choices.map((choice) => {
          const environmentId =
            choice.kind === "project" ? choice.project.environmentId : choice.environmentId;
          const key =
            choice.kind === "project"
              ? scopedProjectKey(scopeProjectRef(choice.project.environmentId, choice.project.id))
              : `folder:${choice.workspaceRoot}`;
          return (
            <Button
              key={key}
              variant="ghost"
              size="sm"
              disabled={pending}
              className="w-full justify-start"
              onClick={() => void chooseProject(choice)}
            >
              <span className="min-w-0 truncate">{choice.label}</span>
              {environments.length > 1 ? (
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {
                    environments.find((environment) => environment.environmentId === environmentId)
                      ?.label
                  }
                </span>
              ) : null}
            </Button>
          );
        })}
        {error ? (
          <p role="alert" className="px-2 py-2 text-sm text-error-foreground">
            Couldn’t open the draft. Try again.
          </p>
        ) : null}
        {choices.length === 0 ? (
          <p className="px-2 py-2 text-sm text-muted-foreground">
            Add a project in a connected environment to start a thread.
          </p>
        ) : null}
      </div>
    </>
  );
}

function SplitPickerThreadList({
  threads,
  onChoose,
}: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly onChoose: (key: string) => void;
}) {
  const grouped = groupSplitPickerThreads(threads);
  return (
    <>
      <SplitPickerSection label="Working" threads={grouped.working} onChoose={onChoose} />
      <SplitPickerSection label="Active" threads={grouped.active} onChoose={onChoose} />
      <SplitPickerSection label="Settled" threads={grouped.settled} onChoose={onChoose} />
    </>
  );
}

function SplitPickerSection({
  label,
  threads,
  onChoose,
}: {
  readonly label: "Working" | "Active" | "Settled";
  readonly threads: readonly EnvironmentThreadShell[];
  readonly onChoose: (key: string) => void;
}) {
  const labelId = useId();
  if (threads.length === 0) return null;
  return (
    <section aria-labelledby={labelId}>
      <div
        id={labelId}
        role="heading"
        aria-level={2}
        className="flex h-8 items-center gap-2 px-2 text-xs font-medium text-muted-foreground"
      >
        <span className="min-w-0 truncate">{label}</span>
        <span className="ms-auto font-normal tabular-nums">{threads.length}</span>
      </div>
      {threads.map((thread) => (
        <SplitPickerThreadOption key={splitThreadKey(thread)} thread={thread} onChoose={onChoose} />
      ))}
    </section>
  );
}

function SplitPickerThreadOption({
  thread,
  onChoose,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly onChoose: (key: string) => void;
}) {
  const workingLabel = splitPickerWorkingLabel(thread);
  return (
    <ThreadOption onClick={() => onChoose(splitThreadKey(thread))}>
      {workingLabel ? <WorkingThreadMark /> : null}
      <span className="min-w-0 flex-1 truncate text-start">{thread.title}</span>
      {workingLabel ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-info-foreground">
          {workingLabel}
          <PickerWorkingDuration startedAt={resolveWorkingStartedAt(thread)} />
        </span>
      ) : null}
    </ThreadOption>
  );
}

function WorkingThreadMark() {
  return (
    <span
      aria-hidden
      data-thread-working
      ref={observeVisibleAnimation}
      className="inline-block size-3.5 shrink-0 rounded-full border-2 border-info-foreground/30 border-t-info-foreground border-r-info-foreground motion-safe:visible-animate-spin"
    />
  );
}

function PickerWorkingDuration(props: { readonly startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <PickerWorkingDurationLabel startedMs={startedMs} />;
}

function PickerWorkingDurationLabel(props: { readonly startedMs: number }) {
  const nowMs = useNowSecond();
  return (
    <span className="tabular-nums" aria-hidden>
      {formatWorkingDurationLabel(nowMs - props.startedMs)}
    </span>
  );
}

function ThreadOption({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onClick}>
      {children}
    </Button>
  );
}
