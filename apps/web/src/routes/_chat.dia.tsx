import { createFileRoute } from "@tanstack/react-router";
import { DiaPage } from "../components/DiaPage";
export const Route = createFileRoute("/_chat/dia")({ component: DiaPage });
