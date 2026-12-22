import type { DiaPaneInput } from "@t3tools/contracts";

const maxFrameBytes = 16 * 1024 * 1024;

export function readDiaFrames(emit: (jpeg: Buffer) => void) {
  const header = Buffer.alloc(4);
  let used = 0;
  let frame: Buffer | undefined;

  return (chunk: Buffer): boolean => {
    let offset = 0;
    while (offset < chunk.length) {
      const target = frame ?? header;
      const count = chunk.copy(target, used, offset, offset + target.length - used);
      offset += count;
      used += count;
      if (used !== target.length) continue;
      used = 0;
      if (frame) {
        emit(frame);
        frame = undefined;
      } else {
        const length = header.readUInt32BE();
        if (!length || length > maxFrameBytes) return false;
        frame = Buffer.allocUnsafeSlow(length);
      }
    }
    return true;
  };
}

function within(n: unknown, min: number, max: number): n is number {
  return typeof n === "number" && n >= min && n <= max;
}

export function diaInputCommand(value: unknown): DiaPaneInput | null {
  if (!value || typeof value !== "object") return null;
  const { kind, modifiers, code, key, repeat, x, y, button, clicks, dx, dy } = value as Record<
    string,
    unknown
  >;
  if (!within(modifiers, 0, 15) || !Number.isInteger(modifiers)) return null;
  if (kind === "keyUp" || kind === "keyDown") {
    if (
      typeof code !== "string" ||
      code.length > 64 ||
      !code.length ||
      typeof key !== "string" ||
      key.length > 128 ||
      typeof repeat !== "boolean"
    )
      return null;
    return { kind, modifiers, code, key, repeat };
  }
  if (kind !== "move" && kind !== "down" && kind !== "up" && kind !== "drag" && kind !== "scroll")
    return null;
  if (
    !within(x, 0, 1) ||
    !within(y, 0, 1) ||
    !within(button, 0, 2) ||
    !Number.isInteger(button) ||
    !within(clicks, 0, 255) ||
    !Number.isInteger(clicks) ||
    !within(dx, -32767, 32767) ||
    !within(dy, -32767, 32767)
  )
    return null;
  return { kind, modifiers, x, y, button, clicks, dx, dy };
}
