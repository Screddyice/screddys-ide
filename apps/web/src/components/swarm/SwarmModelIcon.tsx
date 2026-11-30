import type { SwarmModelFamily } from "@t3tools/contracts";

import { cn } from "../../lib/utils";
import {
  ClaudeAI,
  CursorIcon,
  DevinIcon,
  GeminiIcon,
  GrokIcon,
  MonogramIcon,
  OpenAI,
} from "../Icons";

/** The maker's mark for a running model; brand marks where the IDE has them, a monogram otherwise. */
export function SwarmModelIcon({
  family,
  className,
}: {
  readonly family: SwarmModelFamily;
  readonly className?: string;
}) {
  const size = cn("size-4 shrink-0", className);
  switch (family) {
    case "claude":
      return <ClaudeAI className={size} aria-hidden="true" />;
    case "openai":
      return <OpenAI className={cn(size, "text-foreground")} aria-hidden="true" />;
    case "cursor":
      return <CursorIcon className={size} aria-hidden="true" />;
    case "grok":
      return <GrokIcon className={size} aria-hidden="true" />;
    case "gemini":
      return <GeminiIcon className={size} aria-hidden="true" />;
    case "devin":
      return <DevinIcon className={size} aria-hidden="true" />;
    default:
      return (
        <MonogramIcon letter="?" className={cn(size, "text-muted-foreground")} aria-hidden="true" />
      );
  }
}
