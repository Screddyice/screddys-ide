// macOS can stop the Agent Swarm poll and sidebar paints when a window is covered or on another Space.
// Returning from preview capture must restore the same policy as the first reveal.
export function mainWindowBackgroundThrottling(platform: NodeJS.Platform): boolean {
  return platform !== "darwin";
}
