import { createFileRoute, redirect } from "@tanstack/react-router";

// Telegram moved under Settings › Messages; keep old links working.
export const Route = createFileRoute("/_chat/settings/telegram")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/messages", hash: "telegram", replace: true });
  },
});
