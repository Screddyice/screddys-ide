import { createFileRoute } from "@tanstack/react-router";

import { MissionControlConnectionsPage } from "../components/MissionControlConnectionsPage";

export const Route = createFileRoute("/_chat/connections")({
  component: MissionControlConnectionsPage,
});
