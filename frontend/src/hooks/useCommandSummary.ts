import { useQuery } from "@tanstack/react-query";
import api from "@/lib/api-client";

export function useCommandSummary(opts?: { area?: string; limit?: number; enabled?: boolean }) {
  return useQuery({
    queryKey: ["command-summary", opts?.area ?? "all", opts?.limit ?? 50],
    queryFn: () => api.commandSummary.get(opts),
    enabled: opts?.enabled ?? true,
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}
