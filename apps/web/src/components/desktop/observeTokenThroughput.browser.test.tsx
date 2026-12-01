import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { EnvironmentUsageStatus } from "../../state/usage";
import { clearRetainedThroughputSamples, retainedThroughputSamples } from "../MissionControl.logic";
import { useTokenThroughput } from "./observeTokenThroughput";

function Rate(props: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly tokens: number;
  readonly tick: number;
}) {
  const rate = useTokenThroughput(props.environments, props.tokens);
  return <p data-tick={props.tick}>{rate === null ? "measuring" : `${rate}/min`}</p>;
}

it("records one sample per usage read, however often the screen re-renders", async () => {
  clearRetainedThroughputSamples();
  let now = Date.parse("2026-12-01T09:00:00Z");
  using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
  const firstRead: EnvironmentUsageStatus[] = [];
  await using screen = await render(<Rate environments={firstRead} tokens={1_000} tick={0} />, {
    router: false, // a bare hook harness has no routes
  });
  for (const tick of [1, 2, 3]) {
    now += 60_000;
    await screen.rerender(<Rate environments={firstRead} tokens={1_000} tick={tick} />);
  }
  expect(retainedThroughputSamples()).toHaveLength(1);
  await expect.element(screen.getByText("measuring")).toBeVisible();

  now += 60_000;
  await screen.rerender(<Rate environments={[]} tokens={4_000} tick={4} />);
  await expect.element(screen.getByText("750/min")).toBeVisible();
  expect(retainedThroughputSamples()).toHaveLength(2);
  clearRetainedThroughputSamples();
});
