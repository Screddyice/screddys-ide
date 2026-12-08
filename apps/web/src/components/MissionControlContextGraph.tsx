import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MissionControlItem } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

import {
  contextBlurtModeStatus,
  buildContextGraph,
  type ContextGraph,
  type ContextGraphInput,
  type ContextNode,
  iconEdgeOffset,
  memoryDate,
  stepHoverLevels,
} from "./MissionControlContextGraph.logic";
import {
  type ContextOrganizeProject,
  MissionControlContextOrganize,
} from "./MissionControlContextOrganize";
import { ContextTopicCard, ContextTopicList } from "./MissionControlContextTopicCard";
import blurtLogoUrl from "./mcp/logos/blurt.png";
import type { MissionControlThreadStatus } from "./MissionControl.logic";
import {
  contextTopicDetail,
  contextTopics,
  contextVoiceTurn,
  facingView,
} from "./MissionControlContextTopics.logic";
import { useAssistantBlurtMode } from "./voice/useAssistantVoice";
import { buildCoreGraph } from "./voice/jarvisCoreGeometry";

// Screddy's green, as on the Jarvis core.
const GREEN = "74, 222, 128";
const AMBIENT = buildCoreGraph(150, 3, 23);
const HIT_RADIUS = 14;
const CLICK_SLOP = 4;
const ZOOM_RANGE = [0.8, 3] as const;
const NODE_SIZE = [0.02, 0.011, 0.0075, 0.0045] as const;
// Each connection's mark on a dated memory chip.
const SOURCE_TINT: Readonly<Record<string, string>> = {
  email: "96, 165, 250",
  slack: "192, 132, 252",
  linear: "129, 140, 248",
  nebos: "45, 212, 191",
  srcos: "236, 186, 98",
  tasks: "74, 222, 128",
  context: "148, 163, 184",
  lessons: "251, 191, 36",
  health: "248, 113, 113",
  thread: "236, 254, 250",
};
// Memories further back than this face are dots, so the chips you can read stay legible.
const CHIP_DEPTH = 0.4;
// Blurt's logo marks the centre, where Blurt mode starts. One decoded copy serves every repaint.
const BLURT_LOGO =
  typeof Image === "undefined" ? null : Object.assign(new Image(), { src: blurtLogoUrl });
const LOGO_SCALE = 1.8;
// The logo file has a clear margin around its tile; these place the glass over the tile itself.
const LOGO_TILE_INSET = 8 / 192;
const LOGO_TILE_CORNER = 0.2;
/** The logo at full strength under glass: a gloss across the top, with no outline. */
function drawGlassLogo(
  context: CanvasRenderingContext2D,
  logo: HTMLImageElement,
  x: number,
  y: number,
  side: number,
) {
  context.save();
  context.drawImage(logo, x, y, side, side);
  context.shadowBlur = 0;
  const inset = side * LOGO_TILE_INSET;
  const tile = side - inset * 2;
  const left = x + inset;
  const top = y + inset;
  context.beginPath();
  context.roundRect(left, top, tile, tile, tile * LOGO_TILE_CORNER);
  context.save();
  context.clip();
  // The gloss: light falling on the upper half, fading before the middle.
  const gloss = context.createLinearGradient(0, top, 0, top + tile * 0.55);
  gloss.addColorStop(0, "rgba(255, 255, 255, 0.42)");
  gloss.addColorStop(0.5, "rgba(255, 255, 255, 0.12)");
  gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
  context.fillStyle = gloss;
  context.beginPath();
  context.ellipse(left + tile / 2, top, tile * 0.85, tile * 0.52, 0, 0, Math.PI * 2);
  context.fill();
  context.restore();
  context.restore();
}

type Projected = { readonly sx: number; readonly sy: number; readonly depth: number };
type View = { yaw: number; pitch: number; zoom: number };

const FOCUS_ZOOM = 1.9;
const TURN_MS = 700;
const HOME_PITCH = 0.35;

function project(
  node: { readonly x: number; readonly y: number; readonly z: number },
  view: View,
  centre: number,
  radius: number,
): Projected {
  const [sinYaw, cosYaw] = [Math.sin(view.yaw), Math.cos(view.yaw)];
  const [sinPitch, cosPitch] = [Math.sin(view.pitch), Math.cos(view.pitch)];
  const x = node.x * cosYaw - node.z * sinYaw;
  const z1 = node.x * sinYaw + node.z * cosYaw;
  const y = node.y * cosPitch - z1 * sinPitch;
  const z = node.y * sinPitch + z1 * cosPitch;
  const scale = (radius * 1.9) / (2.6 - z);
  return { sx: centre + x * scale, sy: centre + y * scale, depth: (z + 1) / 2 };
}

function easeOut(level: number): number {
  return 1 - (1 - level) ** 3;
}

/** Draws one still frame and returns where each real node landed, for hit testing. */
function drawGraph(
  context: CanvasRenderingContext2D,
  size: number,
  graph: ContextGraph,
  view: View,
  hovered: number | null,
  hoverLevels: ReadonlyMap<number, number>,
): Projected[] {
  const centre = size / 2;
  const radius = size * 0.52 * view.zoom;
  context.clearRect(0, 0, size, size);

  // A faint lattice behind the real context gives the sphere its shape.
  context.lineWidth = Math.max(0.5, size / 1100);
  const ambient = AMBIENT.nodes.map((node) => project(node, view, centre, radius));
  for (const [a, b] of AMBIENT.edges) {
    const from = ambient[a]!;
    const to = ambient[b]!;
    context.strokeStyle = `rgba(${GREEN}, ${0.04 + 0.12 * Math.min(from.depth, to.depth)})`;
    context.beginPath();
    context.moveTo(from.sx, from.sy);
    context.lineTo(to.sx, to.sy);
    context.stroke();
  }
  context.fillStyle = `rgba(${GREEN}, 0.35)`;
  for (const node of ambient) {
    context.beginPath();
    context.arc(node.sx, node.sy, size * 0.0018 * (0.5 + node.depth), 0, Math.PI * 2);
    context.fill();
  }

  const projected = graph.nodes.map((node) => project(node, view, centre, radius));
  context.lineWidth = Math.max(1, size / 600);
  const hubIndex = graph.nodes.findIndex((node) => node.tier === 0);
  const hub = hubIndex < 0 ? null : projected[hubIndex]!;
  const hubLogo = BLURT_LOGO?.complete && BLURT_LOGO.naturalWidth > 0;
  // Half the logo tile's side: where a strand meets the icon's edge.
  const hubHalf = hub
    ? size *
      NODE_SIZE[0] *
      (0.75 + hub.depth * 0.5) *
      (1 + 0.6 * easeOut(hoverLevels.get(hubIndex) ?? 0)) *
      LOGO_SCALE *
      (1 - 2 * LOGO_TILE_INSET)
    : 0;
  const ports: { x: number; y: number; alpha: number }[] = [];
  const tethered = new Set<number>();
  const strands: { index: number; alpha: number }[] = [];
  // A strand leaves the icon's edge and bows around the sphere's axis, so the whole set swirls as
  // the map turns instead of meeting in a point hidden behind the icon.
  const strand = (index: number, alpha: number) => {
    const node = graph.nodes[index]!;
    const to = projected[index]!;
    const bend = project(
      { x: node.x * 0.5 - node.z * 0.32, y: node.y * 0.5, z: node.z * 0.5 + node.x * 0.32 },
      view,
      centre,
      radius,
    );
    const [ox, oy] = iconEdgeOffset(bend.sx - hub!.sx, bend.sy - hub!.sy, hubLogo ? hubHalf : 0);
    const [x, y] = [hub!.sx + ox, hub!.sy + oy];
    const fade = context.createLinearGradient(x, y, to.sx, to.sy);
    fade.addColorStop(0, `rgba(236, 254, 250, ${Math.min(1, alpha + 0.35)})`);
    fade.addColorStop(0.3, `rgba(${GREEN}, ${alpha})`);
    fade.addColorStop(1, `rgba(${GREEN}, ${alpha * 0.75})`);
    context.strokeStyle = fade;
    context.beginPath();
    context.moveTo(x, y);
    context.quadraticCurveTo(bend.sx, bend.sy, to.sx, to.sy);
    context.stroke();
    if (hubLogo) ports.push({ x, y, alpha: Math.min(1, alpha + 0.2) });
  };
  for (const [a, b] of graph.edges) {
    const from = projected[a]!;
    const to = projected[b]!;
    const lit = hovered !== null && (a === hovered || b === hovered);
    const alpha = lit ? 1 : 0.26 + 0.6 * Math.min(from.depth, to.depth);
    if (hub && (a === hubIndex || b === hubIndex)) {
      const other = a === hubIndex ? b : a;
      tethered.add(other);
      strands.push({ index: other, alpha });
      continue;
    }
    context.strokeStyle = `rgba(${GREEN}, ${alpha})`;
    context.beginPath();
    context.moveTo(from.sx, from.sy);
    context.lineTo(to.sx, to.sy);
    context.stroke();
  }
  // Named nodes with no direct edge to the centre still hang from the icon, on a fainter strand.
  if (hub) {
    graph.nodes.forEach((node, index) => {
      if (node.tier === 0 || node.tier === 3 || tethered.has(index)) return;
      strands.push({
        index,
        alpha: index === hovered ? 0.95 : 0.16 + 0.4 * projected[index]!.depth,
      });
    });
    if (hubLogo) {
      // Lines that only pass by fade out around the icon, so everything touching it is attached.
      const clear = context.createRadialGradient(
        hub.sx,
        hub.sy,
        hubHalf,
        hub.sx,
        hub.sy,
        hubHalf * 3.4,
      );
      clear.addColorStop(0, "rgba(0, 0, 0, 0.92)");
      clear.addColorStop(1, "rgba(0, 0, 0, 0)");
      context.globalCompositeOperation = "destination-out";
      context.fillStyle = clear;
      context.beginPath();
      context.arc(hub.sx, hub.sy, hubHalf * 3.4, 0, Math.PI * 2);
      context.fill();
      context.globalCompositeOperation = "source-over";
    }
    // Far strands first, so the ones facing you cross over them.
    strands.sort((a, b) => projected[a.index]!.depth - projected[b.index]!.depth);
    for (const { index, alpha } of strands) strand(index, alpha);
  }

  context.shadowColor = `rgba(${GREEN}, 0.9)`;
  graph.nodes.forEach((node, index) => {
    const point = projected[index]!;
    const dot =
      size *
      NODE_SIZE[node.tier] *
      (0.75 + point.depth * 0.5) *
      (1 + 0.6 * easeOut(hoverLevels.get(index) ?? 0));
    const logo =
      node.tier === 0 && BLURT_LOGO?.complete && BLURT_LOGO.naturalWidth > 0 ? BLURT_LOGO : null;
    const radius = logo ? dot * LOGO_SCALE : dot;
    context.shadowBlur = dot * 4;
    if (logo) {
      // The logo keeps its own shape, a square with rounded corners, and the node's glow.
      drawGlassLogo(context, logo, point.sx - radius, point.sy - radius, radius * 2);
      return;
    }
    const day = node.tier === 3 && point.depth >= CHIP_DEPTH ? memoryDate(node.date) : "";
    if (day) {
      drawMemoryChip(context, point, day, node.source, size, index === hovered);
      return;
    }
    // The pale dot also stands in for the logo until it has loaded.
    context.fillStyle =
      node.tier === 0 || index === hovered
        ? "rgba(236, 254, 250, 0.95)"
        : `rgba(${GREEN}, ${0.4 + point.depth * 0.6})`;
    context.beginPath();
    context.arc(point.sx, point.sy, radius, 0, Math.PI * 2);
    context.fill();
  });
  // Each strand ends in a small lit port on the icon's edge.
  context.shadowBlur = size * 0.006;
  for (const port of ports) {
    context.fillStyle = `rgba(236, 254, 250, ${port.alpha})`;
    context.beginPath();
    context.arc(port.x, port.y, Math.max(1.2, size * 0.0028), 0, Math.PI * 2);
    context.fill();
  }
  context.shadowBlur = 0;

  // Name the topics, projects, agents and sources that face you; records are named on hover.
  context.textAlign = "center";
  context.textBaseline = "bottom";
  graph.nodes.forEach((node, index) => {
    const point = projected[index]!;
    if (node.tier !== 2 || point.depth < 0.45) return;
    const fontSize = Math.max(9, size * 0.019);
    context.font = `${node.kind === "Topic" || node.kind === "Focus" ? 600 : 400} ${fontSize}px ui-monospace, monospace`;
    context.fillStyle = `rgba(236, 255, 242, ${0.6 + point.depth * 0.4})`;
    // A dark halo keeps labels readable over the pale parts of a cover.
    context.shadowColor = "rgba(0, 0, 0, 0.9)";
    context.shadowBlur = fontSize * 0.6;
    const text = node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label;
    context.fillText(text, point.sx, point.sy - size * NODE_SIZE[node.tier] * 1.8);
  });
  context.shadowBlur = 0;
  return projected;
}

/** A record as a small dated chip: its connection's colour, then the day, as in "● Dec 7". */
function drawMemoryChip(
  context: CanvasRenderingContext2D,
  point: Projected,
  day: string,
  source: string | undefined,
  size: number,
  hovered: boolean,
) {
  const fontSize = Math.max(8, size * 0.0155) * (hovered ? 1.15 : 1);
  context.font = `500 ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
  const dot = fontSize * 0.32;
  const pad = fontSize * 0.45;
  const width = pad * 2 + dot * 2 + fontSize * 0.35 + context.measureText(day).width;
  const height = fontSize * 1.5;
  const left = point.sx - width / 2;
  const top = point.sy - height / 2;
  const alpha = 0.55 + point.depth * 0.45;
  context.shadowBlur = 0;
  context.fillStyle = hovered ? "rgba(255, 255, 255, 0.98)" : `rgba(250, 250, 252, ${alpha * 0.9})`;
  context.beginPath();
  context.roundRect(left, top, width, height, height / 2);
  context.fill();
  context.fillStyle = `rgba(${SOURCE_TINT[source ?? ""] ?? GREEN}, ${alpha})`;
  context.beginPath();
  context.arc(left + pad + dot, point.sy, dot, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = `rgba(24, 24, 27, ${alpha})`;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText(day, left + pad + dot * 2 + fontSize * 0.35, point.sy);
}

function nearest(points: readonly Projected[], x: number, y: number) {
  const distances = points.map((point) => Math.hypot(point.sx - x, point.sy - y));
  const best = Math.min(HIT_RADIUS, ...distances);
  return best < HIT_RADIUS ? distances.indexOf(best) : null;
}

function usePriorityItems() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const [items, setItems] = useState<readonly MissionControlItem[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop's cached priorities feed once and drops the answer after unmount
  useEffect(() => {
    if (!bridge?.getMissionControl) return;
    let active = true;
    void bridge.getMissionControl({ view: "priorities", refresh: false }).then(
      (data) => {
        if (active) setItems(data.items);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [bridge]);
  return items;
}

/**
 * Everything Mission Control knows about you, drawn as one connected network: projects, agents,
 * threads, machines and priorities. It draws a still frame and repaints only while you hover or
 * drag it, so the home screen never runs a continuous animation.
 */
export function MissionControlContextGraph({
  assistant,
  assistantStatus,
  organizeProject,
  ...props
}: Omit<ContextGraphInput, "items"> & {
  /** Where "Organize with Grok" opens its thread; null when there is no project yet. */
  readonly organizeProject: ContextOrganizeProject | null;
  /** The Texting assistant chat that Blurt mode, started from the map's centre, talks to. */
  readonly assistant: EnvironmentThreadShell | undefined;
  readonly assistantStatus: MissionControlThreadStatus | null;
}) {
  const items = usePriorityItems();
  const input = {
    ...props,
    items: items.map(({ id, title, source, url, activity }) => ({
      id,
      title,
      source,
      url,
      ...(/^\d{4}-\d{2}-\d{2}/.test(activity) && { date: activity.slice(0, 10) }),
    })),
  };
  const graph = buildContextGraph(input);
  // The page rebuilds these arrays on every render; the canvas repaints only when their content does.
  const signature = JSON.stringify(input);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hovered, setHovered] = useState<ContextNode | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusIndex = focusId === null ? -1 : graph.nodes.findIndex((node) => node.id === focusId);
  const detail = focusIndex < 0 ? null : contextTopicDetail(graph, focusIndex);
  const frame = useStableCallback((said: string) => contextVoiceTurn(graph, focusIndex, said));
  const { mode } = useAssistantBlurtMode({ assistant, assistantStatus, frame });
  const state = useRef({
    view: { yaw: 0.6, pitch: HOME_PITCH, zoom: 1 } as View,
    focus: null as number | null,
    focusId: null as string | null,
    tween: 0,
    graph,
    hovered: null as number | null,
    hoverLevels: new Map<number, number>(),
    projected: [] as Projected[],
    drag: null as { x: number; y: number; yaw: number; pitch: number; moved: boolean } | null,
    redraw: () => {},
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes the canvas to its box and repaints it when the graph or box changes
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const shared = state.current;
    const current = buildContextGraph(JSON.parse(signature) as ContextGraphInput);
    shared.graph = current;
    // Node order changes with the data, so the focus follows its id, not its old position.
    const focusAt = current.nodes.findIndex((node) => node.id === shared.focusId);
    shared.focus = focusAt < 0 ? null : focusAt;
    shared.hovered = shared.focus;
    shared.hoverLevels.clear();
    let size = 0;
    let frame = 0;
    let paintedAt = 0;
    const paint = (now: number) => {
      frame = 0;
      // A long gap means the map was idle, so the first frame of a hover takes one normal step.
      const elapsed = Math.min(32, now - paintedAt);
      paintedAt = now;
      const moving = stepHoverLevels(shared.hoverLevels, shared.hovered, elapsed);
      shared.projected = drawGraph(
        context,
        size,
        current,
        shared.view,
        shared.hovered,
        shared.hoverLevels,
      );
      if (moving) redraw();
    };
    const redraw = () => {
      if (frame === 0) frame = requestAnimationFrame(paint);
    };
    const resize = () => {
      const scale = window.devicePixelRatio || 1;
      size = element.clientWidth;
      element.width = Math.round(size * scale);
      element.height = Math.round(size * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      redraw();
    };
    // A trackpad pinch arrives as a wheel event with Ctrl held; plain scrolling scrolls the page.
    // React's wheel listener is passive, so only a native one here can stop the page scrolling.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      shared.view.zoom = Math.min(
        ZOOM_RANGE[1],
        Math.max(ZOOM_RANGE[0], shared.view.zoom * Math.exp(-event.deltaY / 300)),
      );
      redraw();
    };
    shared.redraw = redraw;
    resize();
    const stopObserving = observeResize(element, resize);
    element.addEventListener("wheel", onWheel, { passive: false });
    BLURT_LOGO?.addEventListener("load", redraw);
    return () => {
      BLURT_LOGO?.removeEventListener("load", redraw);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(shared.tween);
      stopObserving();
      element.removeEventListener("wheel", onWheel);
    };
  }, [signature, canvas, state]);

  // One eased turn and zoom per pick; the map is still again once it lands.
  const turnTo = (target: View) => {
    const current = state.current;
    cancelAnimationFrame(current.tween);
    const from = { ...current.view };
    const yawDelta = Math.atan2(Math.sin(target.yaw - from.yaw), Math.cos(target.yaw - from.yaw));
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const start = performance.now();
    const step = (now: number) => {
      const t = still ? 1 : Math.min(1, (now - start) / TURN_MS);
      const eased = 1 - (1 - t) ** 3;
      current.view.yaw = from.yaw + yawDelta * eased;
      current.view.pitch = from.pitch + (target.pitch - from.pitch) * eased;
      current.view.zoom = from.zoom + (target.zoom - from.zoom) * eased;
      current.redraw();
      if (t < 1) current.tween = requestAnimationFrame(step);
    };
    current.tween = requestAnimationFrame(step);
  };

  const focusTopic = (index: number | null) => {
    const current = state.current;
    const node = index === null ? undefined : current.graph.nodes[index];
    current.focus = node ? index : null;
    current.focusId = node?.id ?? null;
    current.hovered = current.focus;
    setFocusId(node?.id ?? null);
    turnTo(
      node
        ? { ...facingView(node), zoom: FOCUS_ZOOM }
        : { yaw: current.view.yaw, pitch: HOME_PITCH, zoom: 1 },
    );
  };

  // A click, not a drag: the centre turns Blurt mode on or off; a point opens its card; empty space zooms out.
  const onPick = (point: { x: number; y: number }, size: number) => {
    const current = state.current;
    const centre = size / 2;
    const index = nearest(current.projected, point.x, point.y);
    if (
      index === 0 ||
      (index === null && Math.hypot(point.x - centre, point.y - centre) < size * 0.08)
    ) {
      if (mode.available) void mode.apply(!mode.on);
      return;
    }
    focusTopic(index);
  };

  const pointAt = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const current = state.current;
    const { x, y } = pointAt(event);
    if (current.drag) {
      if (Math.hypot(x - current.drag.x, y - current.drag.y) < CLICK_SLOP && !current.drag.moved)
        return;
      current.drag.moved = true;
      const size = event.currentTarget.clientWidth || 1;
      current.view.yaw = current.drag.yaw + ((x - current.drag.x) / size) * Math.PI * 1.5;
      current.view.pitch = Math.max(
        -1.2,
        Math.min(1.2, current.drag.pitch + ((y - current.drag.y) / size) * Math.PI),
      );
      current.redraw();
      return;
    }
    const index = nearest(current.projected, x, y) ?? current.focus;
    if (index === current.hovered) return;
    current.hovered = index;
    setHovered(index === null ? null : (current.graph.nodes[index] ?? null));
    current.redraw();
  };

  const onPointerLeave = () => {
    const current = state.current;
    if (current.drag || current.hovered === current.focus) return;
    current.hovered = current.focus;
    setHovered(null);
    current.redraw();
  };

  return (
    <section
      aria-label="Your context"
      className="mission-control-glass relative flex flex-col items-center overflow-hidden rounded-3xl px-4 pt-2 pb-5"
    >
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Your context: ${graph.summary}`}
        className="aspect-square w-full max-w-[min(62vh,600px)] cursor-grab touch-none active:cursor-grabbing"
        // A round fade keeps a zoomed-in map looking like a globe rather than a square crop.
        style={{ maskImage: "radial-gradient(circle, black 58%, transparent 71%)" }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          cancelAnimationFrame(state.current.tween);
          const { x, y } = pointAt(event);
          state.current.drag = { x, y, ...state.current.view, moved: false };
        }}
        onPointerUp={(event) => {
          event.currentTarget.releasePointerCapture(event.pointerId);
          const drag = state.current.drag;
          state.current.drag = null;
          if (drag && !drag.moved) onPick(pointAt(event), event.currentTarget.clientWidth);
        }}
        onPointerCancel={() => {
          state.current.drag = null;
        }}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
      />
      <div aria-hidden="true" className="-mt-6 h-9 @xl:h-10" />
      <p
        role={mode.error ? "alert" : "status"}
        className="mission-control-on-scene mt-0.5 font-mono text-2xs tracking-wider text-white/90"
      >
        {contextBlurtModeStatus(mode)}
      </p>
      <p
        aria-live="polite"
        className="mission-control-on-scene mt-1 max-w-full truncate text-center font-mono text-xs tracking-wider text-white"
        dir="auto"
      >
        {hovered && hovered.tier > 0 ? `${hovered.kind} · ${hovered.label}` : graph.summary}
      </p>
      <ContextTopicList
        topics={contextTopics(graph)}
        selected={focusIndex}
        onSelect={(index) => focusTopic(index === focusIndex ? null : index)}
      />
      <MissionControlContextOrganize input={input} project={organizeProject} />
      {detail ? <ContextTopicCard detail={detail} onClose={() => focusTopic(null)} /> : null}
    </section>
  );
}
