import { useEffect } from "react";

import { isElectron } from "../env";
import {
  batteryTrigger,
  memoryCwd,
  THREAD_NAMES_MEMORY_LIST,
  threadNameFields,
} from "../lib/lowBatteryThreadNames";
import { readProjects, readThreadShells, useServerConfigs } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

// ClaudeMem's local worker; its default port, since the app cannot read ClaudeMem's settings.
const MEMORY_ENDPOINT = "http://127.0.0.1:37701/api/work-state/entries";

interface Battery extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

/**
 * On the machine that hosts the threads, saves their names to ClaudeMem when its battery is about
 * to run out, so they can be read from another device after it switches off.
 */
export function LowBatteryThreadNames() {
  const environmentId = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  const config = environmentId ? configs.get(environmentId) : undefined;
  const cwd = config ? memoryCwd(config) : null;
  const hub =
    useEnvironments().environments.find((entry) => entry.environmentId === environmentId)?.label ??
    null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the browser's battery events, which live outside React
  useEffect(() => {
    const getBattery = (navigator as { getBattery?: () => Promise<Battery> }).getBattery;
    if (!isElectron || environmentId === null || cwd === null || getBattery === undefined) return;
    let armed = true;
    let battery: Battery | null = null;
    let stopped = false;
    const check = () => {
      if (battery === null) return;
      const next = batteryTrigger(armed, battery);
      armed = next.armed;
      if (!next.fire) return;
      const fields = threadNameFields(
        readThreadShells().filter((thread) => thread.environmentId === environmentId),
        new Map(
          readProjects()
            .filter((project) => project.environmentId === environmentId)
            .map((project) => [project.id, project.title]),
        ),
        { hub: hub ?? "this machine", now: new Date().toISOString() },
      );
      // Best effort: with ClaudeMem not running there is nowhere to save, and nothing to show.
      void fetch(MEMORY_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd, list: THREAD_NAMES_MEMORY_LIST, fields }),
      }).catch(() => undefined);
    };
    void getBattery.call(navigator).then((manager) => {
      if (stopped) return;
      battery = manager;
      manager.addEventListener("levelchange", check);
      manager.addEventListener("chargingchange", check);
      check();
    });
    return () => {
      stopped = true;
      battery?.removeEventListener("levelchange", check);
      battery?.removeEventListener("chargingchange", check);
    };
  }, [environmentId, cwd, hub]);

  return null;
}
