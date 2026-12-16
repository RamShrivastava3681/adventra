import { createFileRoute } from "@tanstack/react-router";
import { ExecutiveDashboard } from "@/components/executive-dashboard/ExecutiveDashboard";

export const Route = createFileRoute("/app/dashboard")({
  component: ExecutiveDashboard,
});
