import { useEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";

import type { Phase } from "../chat/useBlurtVoiceSession";
import { buildCoreGraph, coreMotion } from "./jarvisCoreGeometry";

const NODE_COUNT = 220;
const NEIGHBOURS = 3;
// Screddy's green.
const GREEN = "74, 222, 128";
const GRAPH = buildCoreGraph(NODE_COUNT, NEIGHBOURS);

const phaseText = {
  connecting: "Connecting to Blurt",
  listening: "Listening",
  waiting: "Thinking",
  speaking: "Speaking",
  paused: "Paused",
} satisfies Record<Phase, string>;

/** Draws one frame of the core at time `t` (seconds). */
function drawCore(context: CanvasRenderingContext2D, size: number, t: number, phase: Phase | null) {
  const motion = coreMotion(phase);
  const centre = size / 2;
  const breathe = 1 + Math.sin(t * Math.PI * 2 * motion.pulseRate) * motion.pulse;
  const radius = size * 0.4 * breathe;
  const yaw = t * motion.spin;
  const pitch = 0.35 + Math.sin(t * 0.1) * 0.08;
  const [sinYaw, cosYaw, sinPitch, cosPitch] = [
    Math.sin(yaw),
    Math.cos(yaw),
    Math.sin(pitch),
    Math.cos(pitch),
  ];

  context.clearRect(0, 0, size, size);
  const halo = context.createRadialGradient(centre, centre, 0, centre, centre, radius * 1.15);
  halo.addColorStop(0, `rgba(${GREEN}, ${0.22 * motion.glow})`);
  halo.addColorStop(0.6, `rgba(${GREEN}, ${0.06 * motion.glow})`);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  context.fillStyle = halo;
  context.fillRect(0, 0, size, size);

  const projected = GRAPH.nodes.map((node) => {
    const x = node.x * cosYaw - node.z * sinYaw;
    const z1 = node.x * sinYaw + node.z * cosYaw;
    const y = node.y * cosPitch - z1 * sinPitch;
    const z = node.y * sinPitch + z1 * cosPitch;
    // Speaking sends ripples outward through the network.
    const ripple = motion.ripple ? 1 + Math.sin(t * 6 - Math.hypot(x, y) * 7) * 0.025 : 1;
    const perspective = 1.9 / (2.6 - z);
    return {
      sx: centre + x * radius * perspective * ripple,
      sy: centre + y * radius * perspective * ripple,
      depth: (z + 1) / 2,
      seed: node.seed,
    };
  });

  context.lineWidth = Math.max(0.6, size / 900);
  for (const [a, b] of GRAPH.edges) {
    const from = projected[a]!;
    const to = projected[b]!;
    const alpha = (0.12 + 0.5 * Math.min(from.depth, to.depth)) * motion.glow;
    context.strokeStyle = `rgba(${GREEN}, ${alpha})`;
    context.beginPath();
    context.moveTo(from.sx, from.sy);
    context.lineTo(to.sx, to.sy);
    context.stroke();
  }

  context.shadowColor = `rgba(${GREEN}, 0.9)`;
  for (const node of projected) {
    const twinkle = 0.75 + Math.sin(t * 2 + node.seed * 20) * 0.25;
    const dot = size * (0.003 + node.depth * 0.005) * (0.7 + node.seed * 0.6);
    context.shadowBlur = dot * 4;
    context.fillStyle = `rgba(${GREEN}, ${(0.35 + node.depth * 0.65) * twinkle * motion.glow})`;
    context.beginPath();
    context.arc(node.sx, node.sy, dot, 0, Math.PI * 2);
    context.fill();
  }
  context.shadowBlur = 0;
}

/**
 * The Jarvis core: a glowing green node network that moves with the voice session. The whole
 * core is one button; pressing anywhere on it starts or stops voice mode.
 */
export function JarvisCore({
  phase,
  title,
  subtitle,
  disabled = false,
  onPress,
}: {
  readonly phase: Phase | null;
  /** The agent's name, shown large under the core, for example "GROK". */
  readonly title: string;
  readonly subtitle: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef(phase);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the latest phase to the running animation loop without restarting it
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the canvas animation loop and stops it on unmount
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let frame = 0;
    let size = 0;
    const resize = () => {
      const scale = window.devicePixelRatio || 1;
      size = element.clientWidth;
      element.width = Math.round(size * scale);
      element.height = Math.round(size * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    };
    resize();
    const stopObserving = observeResize(element, resize);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const start = performance.now();
    const tick = (now: number) => {
      drawCore(context, size, still ? 0 : (now - start) / 1000, phaseRef.current);
      if (!still) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stopObserving();
    };
  }, []);

  const label = phase ? "Stop voice mode" : "Start voice mode";
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={phase !== null}
      disabled={disabled}
      onClick={onPress}
      className="group relative flex aspect-square w-full max-w-[min(70vh,640px)] cursor-pointer flex-col items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-60"
    >
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 size-full" />
      <span className="pointer-events-none absolute bottom-[8%] flex flex-col items-center gap-1 text-center">
        <span className="font-mono text-4xl font-light tracking-widest text-foreground drop-shadow-md @xl:text-5xl">
          {title}
        </span>
        <span className="font-mono text-xs tracking-wider text-muted-foreground">
          {phase ? phaseText[phase] : subtitle}
        </span>
      </span>
    </button>
  );
}
