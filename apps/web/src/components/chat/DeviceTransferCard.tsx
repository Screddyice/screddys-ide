import { parseDeviceTransferPrompt } from "../../lib/deviceTransfer";

// A still frame of the Jarvis core's node network, in the theme's green. Static on purpose.
const NODES = [
  [20, 6],
  [34, 14],
  [30, 30],
  [10, 30],
  [6, 14],
  [20, 20],
] as const;
const LINKS = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 0],
  [0, 5],
  [1, 5],
  [2, 5],
  [3, 5],
  [4, 5],
] as const;

/** Marks the first message of a thread that was carried over from another machine. */
export function DeviceTransferCard(props: {
  readonly text: string;
  /** Whether the message carries an attached thread; a pasted copy of the wording does not. */
  readonly hasAttachedThread: boolean;
}) {
  const transfer = props.hasAttachedThread ? parseDeviceTransferPrompt(props.text) : null;
  if (transfer === null) return null;
  return (
    <div
      role="status"
      className="my-2 flex min-w-0 items-center gap-3 rounded-xl border border-success/30 bg-success/5 px-3.5 py-3"
    >
      <svg aria-hidden="true" viewBox="0 0 40 36" className="size-9 shrink-0 text-success">
        {LINKS.map(([from, to]) => (
          <line
            key={`${from}-${to}`}
            x1={NODES[from][0]}
            y1={NODES[from][1]}
            x2={NODES[to][0]}
            y2={NODES[to][1]}
            stroke="currentColor"
            strokeOpacity="0.45"
            strokeWidth="1"
          />
        ))}
        {NODES.map(([x, y], index) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={index === 5 ? 3 : 2} fill="currentColor" />
        ))}
      </svg>
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">The Device Transfer is complete</p>
        <p className="truncate text-xs text-muted-foreground">
          {`From ${transfer.sourceLabel}`}
          {transfer.branch ? ` · ${transfer.branch}` : ""}
          {` · ${transfer.title}`}
        </p>
      </div>
    </div>
  );
}
