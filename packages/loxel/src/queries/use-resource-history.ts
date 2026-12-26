/** Data for the Resource Monitor's history. The hooks poll while they are mounted and enabled. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import { HISTORY_SAMPLE_MS } from "@/api/resource-history-model";

import { queryKeys } from "./query-keys";

/** A stretch of time, in ms since the epoch. */
export interface TimeRange {
  from: number;
  to: number;
}

const POLLING = {
  refetchInterval: HISTORY_SAMPLE_MS,
  // Do not show old numbers when the history is opened again.
  gcTime: 0,
  staleTime: 0,
} as const;

export function useResourceHistory(enabled: boolean) {
  const server = localServerId();
  return useQuery({
    queryKey: queryKeys.resourceHistory(server),
    queryFn: () => api.getResourceHistory(server),
    enabled,
    ...POLLING,
  });
}

/** What used the most in `range`. */
export function useResourceHistoryUsage({ from, to }: TimeRange, enabled: boolean) {
  const server = localServerId();
  return useQuery({
    queryKey: queryKeys.resourceHistoryUsage(server, from, to),
    queryFn: () => api.getResourceHistoryUsage(server, from, to),
    enabled,
    placeholderData: keepPreviousData,
    ...POLLING,
  });
}
