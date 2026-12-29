import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { MissionContext } from "./MissionContext";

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
  const render = (connectionState: string) =>
    act(async () =>
      root.render(
        <MissionContext
          onThread={vi.fn()}
          environments={[{ environmentId, label: "Mac", connectionState }]}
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
