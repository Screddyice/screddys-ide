import { createFileRoute } from "@tanstack/react-router";
import { McpIntegrationsSettings } from "../components/settings/McpIntegrationsSettings";

export const Route = createFileRoute("/_chat/settings/integrations")({
  component: McpIntegrationsSettings,
});
