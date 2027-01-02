import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  ProjectId,
} from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  v2Project,
  v2ThreadShell,
} from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import type { Preferences } from "../persistence/mobile-preferences";
import { pairedMachines } from "./screddy-handoff-pair";
import { useScreddyHandoff } from "./use-screddy-handoff";

const data = vi.hoisted(() => ({
  extra: {} as Record<string, unknown>,
  get: vi.fn(),
  save: vi.fn(),
  hosts: vi.fn(),
  projects: vi.fn(),
  previous: vi.fn(),
  configs: vi.fn(),
  scope: vi.fn(),
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: data.extra } } }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: data.get, useAtomSet: () => data.save }));
vi.mock("./preferences", () => ({ mobilePreferencesAtom: {}, updateMobilePreferencesAtom: {} }));
vi.mock("./session", () => ({ readEnvironmentScope: data.scope }));
vi.mock("./entities", () => ({
  useProjects: data.projects,
  useThreadShell: data.previous,
  useServerConfigs: data.configs,
}));
vi.mock("./use-remote-environment-registry", () => ({ useRemoteConnectionStatus: data.hosts }));

it("keeps only thread identifiers and revision for a round trip, and checks the live destination model and grants", () => {
  const mac = EnvironmentId.make("mac");
  const src = EnvironmentId.make("src");
  const origin = {
    ...v2Project,
    environmentId: mac,
    repositoryIdentity: {
      canonicalKey: "github.com/screddyice/screddys-ide",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:Screddyice/screddys-ide.git",
      },
    },
  };
  const target = { ...origin, environmentId: src, id: ProjectId.make("target") };
  const original = presentThreadShell(mac, v2ThreadShell);
  const continued = presentThreadShell(src, {
    ...v2ThreadShell,
    projectId: target.id,
    id: ThreadId.make("continuation"),
  });
  const selection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "sonnet" };
  const server = (os: string, instanceId: string, model: string) => ({
    environment: { platform: { os } },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [
      {
        instanceId,
        driver: instanceId,
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [{ slug: model }],
      },
    ],
  });
  data.configs.mockReturnValue(
    new Map([
      [mac, server("darwin", "codex", original.modelSelection.model)],
      [src, server("linux", "claudeAgent", "sonnet")],
    ]),
  );
  data.projects.mockReturnValue([origin, target]);
  data.extra.screddyHandoff = { mac, src };
  let prefs: Preferences = {};
  data.get.mockImplementation(() => AsyncResult.success(prefs));
  data.save.mockImplementation(
    ({ transform }: { transform: (prefs: Preferences) => Partial<Preferences> }) => {
      prefs = { ...prefs, ...transform(prefs) };
    },
  );
  data.scope.mockReturnValue(true);
  const connect = (macState: string) =>
    data.hosts.mockReturnValue({
      connectedEnvironments: [
        { environmentId: mac, connectionState: macState, isEnabled: true },
        { environmentId: src, connectionState: "connected", isEnabled: true },
      ],
    });
  connect("offline");
  expect(useScreddyHandoff(origin, original)?.target).toEqual(target);
  // A mapped pair owns the whole send decision, including a decision to stay.
  data.extra.screddyRouting = { mac, src, projects: { local: "remote" }, providers: { a: "b" } };
  expect(useScreddyHandoff(origin, original)).toBeNull();
  expect(pairedMachines({})).toEqual({ mac, cloud: src });
  expect(pairedMachines({ handoffPair: { mac } })).toBeUndefined();
  expect(pairedMachines({ machineSwitch: {} })).toEqual({});
  delete data.extra.screddyRouting;
  // A saved deselection overrides the personal build, even after a restart.
  prefs = { handoffPair: { mac } };
  expect(useScreddyHandoff(origin, original)).toBeNull();
  prefs = { handoffPair: {} };
  expect(useScreddyHandoff(origin, original)).toBeNull();
  prefs = { handoffPair: { mac, src } };
  const outgoing = useScreddyHandoff(origin, original)!;
  expect(outgoing.target).toEqual(target);
  expect(outgoing.check(original.modelSelection)).toContain("unavailable on SRC");
  expect(outgoing.check(selection)).toBeNull();
  const account = {
    ...server("linux", "codex", original.modelSelection.model).providers[0],
    instanceId: "codex_src",
  };
  const remote = data.configs().get(src);
  remote.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      codex_src: { enabled: true, driver: "codex" },
      codex_other: { enabled: true, driver: "codex" },
    },
  };
  remote.providers.push(account);
  const mapped = outgoing.resolveModel(original.modelSelection);
  expect(mapped.instanceId).toBe("codex_src");
  expect(outgoing.check(mapped)).toBeNull();
  remote.providers.push({ ...account, instanceId: "codex_other" });
  expect(outgoing.resolveModel(original.modelSelection)).toEqual(original.modelSelection);
  remote.providers.splice(1);
  data.scope.mockReturnValueOnce(false);
  expect(outgoing.check(selection)).toContain("permission");
  outgoing.remember({ environmentId: src, threadId: continued.id });
  expect(prefs.handoffReturns).toEqual([
    {
      environmentId: mac,
      threadId: original.id,
      fromEnvironmentId: src,
      fromThreadId: continued.id,
      updatedAt: original.updatedAt,
    },
  ]);
  expect(useScreddyHandoff(target, continued)).toBeNull();
  connect("connected");
  data.previous.mockReturnValue(original);
  const incoming = useScreddyHandoff(target, continued)!;
  expect(incoming.resumeId).toBe(original.id);
  expect(incoming.check(original.modelSelection)).toBeNull();
  data.previous.mockReturnValue({ ...original, updatedAt: "changed" });
  expect(useScreddyHandoff(target, continued)?.resumeId).toBeNull();
  prefs = { ...prefs, machineSwitch: { mac, cloud: src } };
  expect(useScreddyHandoff(target, continued)).toBeNull();
  connect("offline");
  expect(useScreddyHandoff(origin, original)).toBeNull();
});
