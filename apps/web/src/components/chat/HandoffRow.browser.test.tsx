import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { HandoffRow } from "./V2LifecycleRow";

const endpoints = {
  from: [{ instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-5-5" }],
  to: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
};

function row(preparingSinceMs: number | null) {
  return (
    <HandoffRow
      environmentId={EnvironmentId.make("environment")}
      endpoints={endpoints}
      providers={[]}
      pending
      preparingSinceMs={preparingSinceMs}
      onSkip={() => {}}
      onCancel={() => {}}
    />
  );
}

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

it("counts the seconds while the transcript prepares and flags a slow transfer", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  {
    await using screen = await render(row(null));
    expect(screen.container.textContent).toContain(
      "The next message carries this conversation over.",
    );
  }
  {
    await using screen = await render(row(NOW - 4_000));
    expect(screen.container.textContent).toContain("Preparing a transcript of this thread · 4s");
    // The count keeps moving without new props.
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.container.textContent).toContain("Preparing a transcript of this thread · 7s");
  }
  // The clock is 3 seconds on from NOW by this point.
  await using screen = await render(row(NOW - 23_000));
  expect(screen.container.textContent).toContain("Still preparing the transcript after 26s.");
  expect(screen.getByRole("button", { name: "Skip context handoff" }).elements()).toHaveLength(1);
});
