import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { MissionActivity } from "./MissionActivity";
import { ScreemMode } from "./ScreemMode";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { MissionOrbitView } from "./MissionOrbitView";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { missionContext, type ContextInput } from "./buildMissionContext";
import { DesktopContext } from "./DesktopContext";
import type { DesktopSnapshot } from "./desktopSnapshot";
import { MissionBackdrop } from "./MissionBackdrop";

const pageSize = 6;
const muted = { color: "#c6d4e5", fontSize: 12 };
const heading = { color: "white", fontWeight: "600", fontSize: 16 } as const;
const action = { minHeight: 44, justifyContent: "center", paddingHorizontal: 12 } as const;
const mint = "#71edbb";
type Project = ReturnType<typeof missionContext>["projects"][number];
type Node = { id: string; title: string; caption: string; color: string; project?: Project };
export function MissionContext(
  props: ContextInput & {
    coverPortrait?: boolean;
    snapshot?: DesktopSnapshot | null;
    onRunningThread: (thread: EnvironmentThreadShell) => void;
    onProjectChange: (key: string | null) => void;
    onThread: (thread: ContextInput["threads"][number]) => void;
    selectedKey: string | null;
  },
) {
  const {
    coverPortrait: cover,
    environments,
    selectedEnvironmentId,
    scopes,
    threads,
    snapshot,
  } = props;
  const { connected, projects } = useMemo(
    () => missionContext({ environments, selectedEnvironmentId, scopes, threads }),
    [environments, selectedEnvironmentId, scopes, threads],
  );
  const [voice, setVoice] = useState(false);
  const [page, setPage] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const nodes: Node[] = [];
  if (snapshot) {
    const total = (snapshot.priorities?.length ?? 0) + (snapshot.tasks?.length ?? 0);
    nodes.push({
      id: "priorities",
      title: "Priorities",
      caption:
        snapshot.priorities === null && snapshot.tasks === null ? "Unavailable" : total + " open",
      color: "#ffce85",
    });
    nodes.push({
      id: "health",
      title: "Health",
      caption: snapshot.health === null ? "Unavailable" : snapshot.health.length + " days",
      color: "#fba6ca",
    });
  }
  for (const project of projects) {
    if (props.selectedKey !== null && project.key !== props.selectedKey) continue;
    const count = project.threads.length;
    nodes.push({
      id: "project:" + project.key,
      title: project.title,
      caption: count + (count === 1 ? " thread" : " threads"),
      color: mint,
      project,
    });
  }
  const activity = connected.length ? (
    <MissionActivity
      connected={connected}
      selectedEnvironmentId={selectedEnvironmentId}
      onThread={props.onRunningThread}
    />
  ) : null;
  if (!nodes.length) return activity;
  const pages = Math.ceil(nodes.length / pageSize);
  const current = Math.min(page, pages - 1);
  const shown = nodes.slice(current * pageSize, (current + 1) * pageSize);
  const selected = shown.find((n) => n.id === focus);
  const project = selected?.project;
  const host = (id: string) => connected.find((e) => e.environmentId === id)?.label;
  const hosts = project
    ? scopes
        .find((s) => s.key === project.key)
        ?.projectRefs.map((r) => host(r.environmentId))
        .filter(Boolean)
    : connected.map((e) => e.label);
  const changePage = (by: number) => {
    setFocus(null);
    setPage(current + by);
  };
  const totalThreads = nodes.reduce((n, item) => n + (item.project?.threads.length ?? 0), 0);
  const projectCount = nodes.filter((n) => n.project).length;
  return (
    <View
      style={{
        backgroundColor: "#080e1b",
        borderRadius: 24,
        overflow: "hidden",
        marginHorizontal: 10,
        marginVertical: cover ? 6 : 10,
        paddingVertical: cover ? 10 : 16,
        borderWidth: 1,
        borderColor: "#ffffff30",
      }}
    >
      <MissionBackdrop opacity={0.68} />
      <View
        style={
          cover
            ? { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 8 }
            : { paddingHorizontal: 16, gap: 4 }
        }
      >
        <Text style={{ ...heading, fontSize: cover ? 18 : 20 }}>Mission Control</Text>
        <Text
          style={cover ? { ...muted, flex: 1, textAlign: "right" } : muted}
          numberOfLines={cover ? 1 : undefined}
          accessibilityLabel={connected.map((e) => e.label).join(", ") || "Paired Mac"}
        >
          {cover && connected.length > 1
            ? connected.length + " connected"
            : connected.map((e) => e.label).join("  ·  ") || "Paired Mac"}
        </Text>
      </View>
      {voice ? (
        <ScreemMode
          environments={connected}
          snapshot={snapshot ?? null}
          close={() => setVoice(false)}
          onThread={props.onThread}
        />
      ) : null}
      <MissionOrbitView
        onScreem={() => setVoice(true)}
        shown={shown}
        selected={selected}
        onFocus={setFocus}
      />
      {activity}
      {pages > 1 ? (
        <View
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
        >
          <Pressable
            accessibilityRole="button"
            disabled={!current}
            style={action}
            onPress={() => changePage(-1)}
          >
            <Text style={{ color: current ? mint : "#94a3b8" }}>Previous</Text>
          </Pressable>
          <Text style={muted}>
            {current + 1} / {pages}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={current === pages - 1}
            style={action}
            onPress={() => changePage(1)}
          >
            <Text style={{ color: current === pages - 1 ? "#94a3b8" : mint }}>Next</Text>
          </Pressable>
        </View>
      ) : null}
      {!selected ? (
        <View style={{ alignItems: "center", gap: 4 }}>
          {projectCount ? (
            <Text style={{ color: "white" }}>
              {projectCount} {projectCount === 1 ? "project" : "projects"} · {totalThreads} recent{" "}
              {totalThreads === 1 ? "thread" : "threads"}
            </Text>
          ) : null}
          <Text style={muted}>Drag to spin · Tap the parrot for Screem</Text>
        </View>
      ) : null}
      {selected ? (
        <View
          style={{
            marginHorizontal: 10,
            padding: 12,
            paddingBottom: cover && project ? 6 : 12,
            gap: cover && project ? 0 : 6,
            backgroundColor: "#081425eb",
            borderRadius: 16,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text numberOfLines={cover ? 2 : undefined} style={{ ...heading, flex: 1 }}>
              {selected.title}
            </Text>
            <Pressable accessibilityRole="button" style={action} onPress={() => setFocus(null)}>
              <Text style={muted}>Close</Text>
            </Pressable>
          </View>
          {project ? (
            <>
              <Text style={muted}>
                {[...new Set(hosts)].join(" · ")} · {selected.caption}
              </Text>
              {project.threads.length === 0 ? <Text style={muted}>No recent threads</Text> : null}
              {project.threads.slice(0, 5).map((t) => (
                <Pressable
                  key={scopedThreadKey(t.environmentId, t.id)}
                  accessibilityRole="button"
                  onPress={() => props.onThread(t)}
                  style={{
                    minHeight: cover ? 44 : 52,
                    justifyContent: "center",
                    paddingVertical: cover ? 5 : 6,
                    gap: 3,
                    borderTopWidth: 1,
                    borderColor: "#ffffff20",
                  }}
                >
                  <Text numberOfLines={2} style={{ color: "white", fontSize: 15 }}>
                    {t.title || "Untitled thread"}
                  </Text>
                  <Text style={muted}>
                    {host(t.environmentId)} · {new Date(t.updatedAt).toLocaleString()}
                  </Text>
                </Pressable>
              ))}
              <Pressable
                accessibilityRole="button"
                style={action}
                onPress={() => {
                  setFocus(null);
                  setPage(0);
                  props.onProjectChange(props.selectedKey === project.key ? null : project.key);
                }}
              >
                <Text style={{ color: mint }}>
                  {props.selectedKey === project.key
                    ? "Show all projects"
                    : "Filter threads by project"}
                </Text>
              </Pressable>
            </>
          ) : null}
        </View>
      ) : null}
      {snapshot && !project ? (
        <DesktopContext
          key={selected?.id ?? "overview"}
          data={snapshot}
          section={selected?.id === "health" ? "health" : "priorities"}
        />
      ) : null}
    </View>
  );
}
