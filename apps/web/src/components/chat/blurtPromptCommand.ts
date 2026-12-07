export type BlurtPromptCommand = "write" | "send";

const COMMAND =
  /^(?:(?:ok(?:ay)?|hey|alright|so|now)[, ]+)*(?:(?:please|just|can you|could you|will you|go ahead and|you can)[, ]+)*(write|draft|type|compose|suggest|send|submit|run)(?: me| up| out| in)* (?:the|my|a|your) (?:next|suggested|follow-?up) (?:prompt|message|step)(?: for me| here| now| please)*$/i;

/** "Write the next prompt" is for the IDE itself; anything else is for the agent. */
export function blurtPromptCommand(said: string): BlurtPromptCommand | null {
  const verb = COMMAND.exec(said.trim().replace(/[.!?,]+$/, ""))?.[1]?.toLowerCase();
  if (!verb) return null;
  return verb === "send" || verb === "submit" || verb === "run" ? "send" : "write";
}
