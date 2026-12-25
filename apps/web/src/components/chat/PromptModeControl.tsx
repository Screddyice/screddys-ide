import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  THREAD_PROMPT_MODES,
  threadPromptMode,
} from "@t3tools/client-runtime/state/thread-prompt-mode";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadPromptMode,
} from "@t3tools/contracts";

import { useServerConfigs, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Badge } from "../ui/badge";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";

/** Says whether Screddy prompts this thread after each turn, and switches it. */
export function PromptModeControl({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useThreadShell(threadRef);
  const capabilities = useServerConfigs().get(threadRef.environmentId)?.environment.capabilities;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setPromptMode = useOrchestrationCommand(threadEnvironment.setPromptMode, {
    reportFailure: false,
  });
  const mode = thread === null ? null : threadPromptMode(thread, capabilities);
  if (mode === null) return null;
  const label = mode === "auto" ? "Auto" : "Standard";
  const variant = mode === "auto" ? "success" : "outline";

  const choose = async (promptMode: ThreadPromptMode) => {
    const result = await setPromptMode({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, promptMode },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Failed to change prompt mode",
        description: error instanceof Error ? error.message : "An error occurred.",
      });
    }
  };

  return (
    <Menu>
      <MenuTrigger
        disabled={!canOperate}
        render={
          <Badge
            variant={variant}
            size="sm"
            render={<button type="button" aria-label={`Prompt mode: ${label}`} />}
          />
        }
      >
        {label}
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>Prompt mode</MenuGroupLabel>
          <MenuRadioGroup
            value={mode}
            onValueChange={(value) => void choose(value as ThreadPromptMode)}
          >
            {THREAD_PROMPT_MODES.map((option) => (
              <MenuRadioItem key={option.mode} value={option.mode} closeOnClick>
                <span className="block">{option.label}</span>
                <span className="block text-muted-foreground text-xs">{option.description}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
