import { createFileRoute } from "@tanstack/react-router";

import { MessagesSettingsPanel } from "../components/settings/MessagesSettings";

export const Route = createFileRoute("/_chat/settings/messages")({
  component: MessagesSettingsPanel,
});
