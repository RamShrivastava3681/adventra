import { useQuery } from "@tanstack/react-query";
import api from "@/lib/api-client";

export function useCommandSummary(opts?: { area?: string; limit?: number }) {
  return useQuery({
    queryKey: ["command-summary", opts?.area ?? "all", opts?.limit ?? 50],
    queryFn: () => api.commandSummary.get(opts),
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}
