import { createFileRoute } from "@tanstack/react-router";

import { AgentSwarmPage } from "../components/swarm/AgentSwarmPage";

export const Route = createFileRoute("/_chat/swarm")({
  component: AgentSwarmPage,
});
