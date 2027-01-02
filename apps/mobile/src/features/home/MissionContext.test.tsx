import { makeThreadShellFixture } from "../../test-fixtures";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  ProviderThreadId,
  ProviderInstanceId,
  RunId,
  type SwarmAgent,
  type SessionGrantInput,
  AuthDiagnosticsReadScope,
  type SwarmSnapshot,
} from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { MissionContext } from "./MissionContext";

const feed = vi.hoisted(() => ({
  visible: true,
  active: true,
  threads: vi.fn((): readonly ReturnType<typeof makeThreadShellFixture>[] => []),
  snapshot: vi.fn(),
}));
vi.mock("./home-route-visibility", () => ({
  useHomeRouteVisible: () => feed.visible,
  useAtomValueWhileVisible: feed.threads,
}));
vi.mock("../../state/threads", () => ({ environmentThreadShells: { threadShellsAtom: {} } }));
vi.mock("../../state/server", () => ({ serverEnvironment: { swarmSnapshot: feed.snapshot } }));
const access = Atom.make<AsyncResult.AsyncResult<SessionGrantInput>>(AsyncResult.initial());
const granted = AsyncResult.success<SessionGrantInput>({
  authenticated: true,
  scopes: [AuthDiagnosticsReadScope],
});
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => access },
}));
vi.mock("../../state/preferences", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(
      AsyncResult.success({ handoffPair: { mac: "mac", src: "cloud" } }),
    ),
  };
});
vi.mock("../../state/entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("../../lib/appState", () => ({ useAppActive: () => feed.active }));
vi.mock("./ScreemMode", () => ({ ScreemMode: () => <div>Screem voice</div> }));
vi.mock("./MissionBackdrop", () => ({
  MissionBackdrop: () => <div data-testid="mission-cover" />,
}));
vi.mock("expo-constants", () => ({ default: {} }));
vi.mock("expo-file-system", () => ({
  File: class {
    write() {}
  },
  Paths: { cache: "cache" },
}));
vi.mock("../../components/brandAssets", () => ({ SCREEM_MARK_SOURCE: 1 }));
vi.mock("react-native", () => ({
  View: "div",
  Text: "span",
  Image: () => null,
  ScrollView: "div",
  Pressable: ({ onPress, children }: { onPress: () => void; children: string }) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: import("react").ReactNode }) => <>{children}</>,
  Gesture: {
    Pan: () => {
      const pan = {
        runOnJS: () => pan,
        activeOffsetX: () => pan,
        failOffsetY: () => pan,
        onStart: () => pan,
        onUpdate: () => pan,
      };
      return pan;
    },
  },
}));
vi.mock("react-native-svg", () => ({
  default: "svg",
  Line: "line",
  G: "g",
  Path: "path",
  Circle: "circle",
  Text: "text",
}));

it("filters by project on tap and clears the graph when the connection drops", async () => {
  const environmentId = EnvironmentId.make("mac");
  const projectId = ProjectId.make("app");
  const onProjectChange = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (connectionState: string, cover = false) =>
    act(async () =>
      root.render(
        <MissionContext
          onRunningThread={vi.fn()}
          onThread={vi.fn()}
          coverPortrait={cover}
          environments={[
            { environmentId, label: "Mac", connectionState },
            { environmentId: EnvironmentId.make("cloud"), label: "Cloud", connectionState },
          ]}
          selectedEnvironmentId={null}
          selectedKey={null}
          threads={[]}
          scopes={[{ key: "group", title: "App", projectRefs: [{ environmentId, projectId }] }]}
          onProjectChange={onProjectChange}
        />,
      ),
    );
  try {
    await render("connected");
    expect(container.textContent).toContain("Mac  ·  Cloud");
    await render("connected", true);
    expect(container.textContent).toContain("2 connected");
    expect(container.querySelector('[data-testid="mission-cover"]')).not.toBeNull();
    expect(container.textContent).toContain("1 project · 0 recent threads");
    await act(async () => {
      container.querySelector("button")?.click();
    });
    expect(container.textContent).toContain("Screem voice");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.startsWith("App"))
        ?.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "Filter threads by project")
        ?.click();
    });
    expect(onProjectChange).toHaveBeenCalledWith("group");
    await render("disconnected");
    expect(container.childElementCount).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows real source counts without projects and expands five tasks at a time and health on request", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const tasks = Array.from({ length: 6 }, (_, i) => ({ title: "Example " + i, source: "CMEM" }));
  try {
    await act(async () =>
      root.render(
        <MissionContext
          onRunningThread={vi.fn()}
          onThread={vi.fn()}
          environments={[]}
          scopes={[]}
          threads={[]}
          selectedEnvironmentId={null}
          selectedKey={null}
          onProjectChange={() => {}}
          snapshot={{
            mac: "mac",
            synced: 1000,
            tasks,
            priorities: [],
            unavailable: [],
            health: [{ source: "2026-12-01", title: "100 steps" }],
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("6 CMEM tasks");
    expect(container.textContent).not.toContain("Example 5");
    expect(container.textContent).not.toContain("100 steps");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("Show 1 more"))
        ?.click();
    });
    expect(container.textContent).toContain("Example 5");
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.startsWith("Health"))
        ?.click();
    });
    expect(container.textContent).toContain("100 steps");
    expect(container.textContent).not.toContain("Example 5");
  } finally {
    await act(async () => root.unmount());
  }
});

it("pages through projects and opens the right thread when machines reuse an id", async () => {
  const mac = EnvironmentId.make("mac"),
    cloud = EnvironmentId.make("cloud");
  const projectId = ProjectId.make("shared");
  const thread = {
    projectId,
    id: ThreadId.make("one"),
    archivedAt: null,
    updatedAt: "2026-01-04T00:00:00Z",
  };
  const threads = [
    { ...thread, environmentId: cloud, title: "Deploy" },
    { ...thread, environmentId: mac, title: "Local copy" },
  ];
  const onThread = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const tap = async (name: string) =>
    act(async () => {
      const button = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.startsWith(name),
      );
      expect(button).toBeDefined();
      button?.click();
    });
  try {
    await act(async () =>
      root.render(
        <MissionContext
          onRunningThread={vi.fn()}
          onThread={onThread}
          onProjectChange={vi.fn()}
          threads={threads}
          selectedKey={null}
          selectedEnvironmentId={null}
          environments={[mac, cloud].map((environmentId) => ({
            environmentId,
            label: environmentId,
            connectionState: "connected",
          }))}
          scopes={[
            {
              key: "all",
              title: "Release",
              projectRefs: [mac, cloud].map((environmentId) => ({ environmentId, projectId })),
            },
            ...Array.from({ length: 6 }, (_, i) => ({
              key: "key" + i,
              title: "Group " + i,
              projectRefs: [{ environmentId: mac, projectId: ProjectId.make("p" + i) }],
            })),
          ]}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Group 5");
    await tap("Release");
    await tap("Deploy");
    expect(onThread).toHaveBeenCalledWith(threads[0]);
    await tap("Next");
    expect(container.textContent).toContain("Group 5");
    expect(container.textContent).not.toContain("Local copy");
    await tap("Previous");
    expect(container.textContent).toContain("Release");
  } finally {
    await act(async () => root.unmount());
  }
});

it("counts shared sessions once, including agents outside the recent thread list", async () => {
  const environmentId = EnvironmentId.make("mac");
  const now = "2027-01-02T09:00:00Z";
  const active = makeThreadShellFixture({
    environmentId,
    id: ThreadId.make("active"),
    title: "Native run",
    activeProviderThreadId: ProviderThreadId.make("shared-session"),
    runtime: {
      status: "running",
      activeRunId: RunId.make("active-run"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: now,
    },
  });
  const agent = (sessionId: string, state: SwarmAgent["state"] = "running"): SwarmAgent => ({
    key: sessionId,
    sessionId,
    kind: "session",
    provider: "codex",
    state,
    cwd: "/projects/" + sessionId,
    model: null,
    parentSessionId: null,
    startedAt: now,
    lastActivityAt: now,
    outputTokensPerSecond: null,
    burnTokensPerSecond: null,
    sessionTokens: null,
  });
  const threads = [
    active,
    { ...active, environmentId: EnvironmentId.make("other"), title: "Off scope" },
  ];
  const snapshot: SwarmSnapshot = {
    readAt: now,
    windowMs: 30000,
    agents: [agent("shared-session"), agent("external"), agent("done", "finishing")],
    routes: [],
    sources: [
      { id: "agentSync", status: "ok", detail: null },
      { id: "routing", status: "unavailable", detail: null },
    ],
    liveRate: null,
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  const open = vi.fn();
  const registry = AtomRegistry.make();
  const inventory = Atom.make<AsyncResult.AsyncResult<SwarmSnapshot>>(AsyncResult.initial());
  const render = async () => {
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <MissionContext
            environments={[{ environmentId, label: "Mac", connectionState: "connected" }]}
            selectedEnvironmentId={environmentId}
            selectedKey={null}
            threads={[]}
            scopes={[]}
            onProjectChange={vi.fn()}
            onRunningThread={open}
            onThread={vi.fn()}
          />
        </RegistryContext.Provider>,
      ),
    );
  };
  try {
    feed.threads.mockReturnValue(threads);
    feed.snapshot.mockReturnValue(inventory);
    await render();
    const running = () =>
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("running"),
      );
    expect(running()?.textContent).toContain("1+ running");
    await act(async () => running()?.click());
    expect(container.textContent).toContain("Checking Agent Swarm");
    await act(async () => registry.set(access, granted));
    await act(async () => registry.set(inventory, AsyncResult.success(snapshot)));
    expect(running()?.textContent).toContain("2 running");
    expect(container.textContent).toContain("Native run");
    expect(container.textContent).toContain("external");
    expect(container.textContent).not.toContain("shared-session");
    expect(container.textContent).not.toContain("Off scope");
    expect(container.textContent).not.toContain("done");
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.includes("Native run"))
        ?.click(),
    );
    expect(open).toHaveBeenCalledWith(active);
    const partial: SwarmSnapshot = {
      ...snapshot,
      agents: [],
      sources: [{ id: "agentSync", status: "unavailable", detail: null }],
    };
    await act(async () => registry.set(inventory, AsyncResult.success(partial)));
    expect(running()?.textContent).toContain("1+ running");
    expect(container.textContent).toContain("Agent Sync unavailable");
    await act(async () => registry.set(inventory, AsyncResult.success(snapshot)));
    feed.visible = false;
    await render();
    expect(running()?.textContent).toContain("1+ running");
    expect(container.textContent).not.toContain("external");
    feed.visible = true;
    feed.threads.mockReturnValue([]);
    await render();
    await act(async () => registry.set(access, AsyncResult.success({ authenticated: false })));
    expect(container.textContent).toContain("Agent Swarm unavailable");
    expect(container.textContent).not.toContain("0 running");
    await act(async () => registry.set(access, granted));
    await act(async () => registry.set(inventory, AsyncResult.initial<SwarmSnapshot>()));
    expect(container.textContent).toContain("Checking Agent Swarm");
    expect(container.textContent).not.toContain("0 running");
    await act(async () => registry.set(inventory, AsyncResult.success(partial)));
    expect(running()?.textContent).toContain("N/A running");
    expect(container.textContent).not.toContain("No agents running");
    await act(async () =>
      registry.set(inventory, AsyncResult.success({ ...snapshot, agents: [] })),
    );
    expect(running()?.textContent).toContain("0 running");
  } finally {
    feed.visible = true;
    feed.threads.mockReset();
    feed.snapshot.mockReset();
    await act(async () => root.unmount());
    registry.dispose();
  }
});

it("reads the paired Mac inventory on Home when several machines are connected", async () => {
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const snapshot = Atom.make(
    AsyncResult.success<SwarmSnapshot>({
      readAt: "2027-01-02T09:00:00Z",
      windowMs: 30000,
      agents: [],
      routes: [],
      sources: [{ id: "agentSync", status: "ok", detail: null }],
      liveRate: null,
    }),
  );
  const pending = Atom.make(AsyncResult.initial<SwarmSnapshot>());
  feed.snapshot.mockImplementation(({ environmentId }: { environmentId: string }) =>
    environmentId === "mac" ? snapshot : pending,
  );
  try {
    registry.set(access, granted);
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <MissionContext
            environments={["cloud", "mac"].map((id) => ({
              environmentId: EnvironmentId.make(id),
              label: id,
              connectionState: "connected",
            }))}
            selectedEnvironmentId={null}
            selectedKey={null}
            threads={[]}
            scopes={[]}
            onProjectChange={vi.fn()}
            onRunningThread={vi.fn()}
            onThread={vi.fn()}
          />
        </RegistryContext.Provider>,
      ),
    );
    expect(container.textContent).toContain("0 running");
  } finally {
    feed.snapshot.mockReset();
    await act(async () => root.unmount());
    registry.dispose();
  }
});
