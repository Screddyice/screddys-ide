import type { TokenHubDevice, TokenHubPeriod } from "@t3tools/contracts";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";

import { useTokenHub } from "../../state/tokenHub";

const periodTokens = (period: TokenHubPeriod | undefined): number => period?.totalTokens ?? 0;

function topClients(device: TokenHubDevice): string {
  const clients = device.today?.clients;
  if (clients === undefined) return "None";
  return Object.entries(clients)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([client]) => client)
    .join(", ");
}

/** Live token totals every paired Token Monitor hub reports, one row per device. */
export function TokenHubDevices() {
  const { environments, devices, isPending } = useTokenHub();
  const configured = environments.filter((environment) => environment.configured);
  if (configured.length === 0) return null;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-medium text-foreground">Token hub</h2>
      {devices.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {isPending
            ? "Reading the token hub…"
            : configured.some((environment) => environment.error !== null)
              ? "The token hub could not be reached."
              : "No devices have reported yet."}
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-right text-xs text-muted-foreground">
              <th className="py-2 pr-3 pl-2 text-left font-normal">Device</th>
              <th className="hidden py-2 pl-6 font-normal sm:table-cell">Environment</th>
              <th className="hidden py-2 pl-6 font-normal md:table-cell">Top clients</th>
              <th className="py-2 pl-6 font-normal">Today</th>
              <th className="py-2 pl-6 font-normal">This month</th>
              <th className="py-2 pr-2 pl-6 font-normal">All time</th>
            </tr>
          </thead>
          <tbody>
            {devices.map(({ environmentLabel, device }) => {
              const todayCost = device.today?.costUsd;
              return (
                <tr
                  key={`${environmentLabel}:${device.deviceId}`}
                  className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                >
                  <td className="py-2.5 pr-3 pl-2 text-left">
                    <span className="text-foreground">{device.hostname ?? device.deviceId}</span>
                    {device.hostname !== undefined && device.hostname !== device.deviceId ? (
                      <span className="ml-2 text-xs">{device.deviceId}</span>
                    ) : null}
                  </td>
                  <td className="hidden py-2.5 pl-6 text-left sm:table-cell">{environmentLabel}</td>
                  <td className="hidden py-2.5 pl-6 text-left md:table-cell">
                    {topClients(device)}
                  </td>
                  <td className="py-2.5 pl-6">
                    {formatTokens(periodTokens(device.today))}
                    {todayCost !== undefined ? (
                      <span className="ml-1 text-xs">{formatUsd(todayCost)}</span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pl-6">{formatTokens(periodTokens(device.month))}</td>
                  <td className="py-2.5 pr-2 pl-6">{formatTokens(periodTokens(device.allTime))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
