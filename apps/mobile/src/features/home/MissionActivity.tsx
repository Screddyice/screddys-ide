import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { runningSwarmThreads } from "@t3tools/client-runtime/state/swarm";
import { buildSwarmView } from "@t3tools/shared/agentSwarm";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { ContextInput } from "./buildMissionContext";
import { useMissionSwarm } from "./useMissionSwarm";

const muted = { color: "#c6d4e5", fontSize: 13 };
const row = { minHeight: 46, justifyContent: "center", gap: 3 } as const;

export function MissionActivity(props: {
  connected: ContextInput["environments"];
  selectedEnvironmentId: ContextInput["selectedEnvironmentId"];
  onThread: (thread: EnvironmentThreadShell) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { environmentId, threads, snapshot, status } = useMissionSwarm(
    props.connected,
    props.selectedEnvironmentId,
  );
  const hosts = new Map(props.connected.map((e) => [e.environmentId, e.label]));
  const scoped = threads.filter((thread) => hosts.has(thread.environmentId));
  const view = buildSwarmView(snapshot, runningSwarmThreads(scoped));
  const count =
    status === "ready"
      ? view.running
      : view.running
        ? view.running + "+"
        : status === "loading"
          ? "…"
          : "N/A";

  return (
    <View
      style={{
        marginHorizontal: 12,
        paddingHorizontal: 14,
        backgroundColor: "#142033e6",
        borderRadius: 16,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={{ minHeight: 46, flexDirection: "row", alignItems: "center", gap: 8 }}
      >
        <Text style={{ color: "white", fontSize: 16, fontWeight: "600", flex: 1 }}>Activity</Text>
        <Text style={{ color: "#71edbb" }}>{count} running</Text>
        <Text style={muted}>{expanded ? "Hide" : "Show"}</Text>
      </Pressable>
      {expanded && status !== "ready" ? (
        <Text style={{ ...muted, paddingBottom: 12 }}>
          {status === "loading"
            ? "Checking Agent Swarm…"
            : status === "partial"
              ? "Agent Sync unavailable. External agents may be missing."
              : "Agent Swarm unavailable. Showing connected threads only."}
        </Text>
      ) : null}
      {expanded && status === "ready" && !view.running ? (
        <Text style={{ ...muted, paddingBottom: 12 }}>No agents running</Text>
      ) : null}
      {expanded &&
        view.agents.map((agent) => {
          if (agent.finishing) return null;
          const ref = agent.thread;
          const thread =
            ref &&
            scoped.find((t) => t.id === ref.threadId && t.environmentId === ref.environmentId);
          const content = (
            <>
              <Text style={{ color: "white" }} numberOfLines={2}>
                {agent.label}
              </Text>
              <Text style={muted} numberOfLines={1}>
                {thread
                  ? hosts.get(thread.environmentId)
                  : environmentId && hosts.get(environmentId)}{" "}
                · {agent.harness}
                {agent.isSubagent ? " · Subagent" : ""}
                {thread ? "" : " · Agent Swarm"}
              </Text>
            </>
          );
          return thread ? (
            <Pressable
              key={agent.key}
              accessibilityRole="button"
              onPress={() => props.onThread(thread)}
              style={row}
            >
              {content}
            </Pressable>
          ) : (
            <View key={agent.key} style={row}>
              {content}
            </View>
          );
        })}
    </View>
  );
}
