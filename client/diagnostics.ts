import { PROVIDERS, type Diagnostics } from "../server/src/contract.ts";
import type { Confirmation } from "./confirmations.ts";
import { formatFileSize } from "./files.ts";
import type { Platform } from "./store.ts";

export type DiagnosticAction = Confirmation & { path: string; destructive?: boolean };

function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours) return `${hours}h ${minutes % 60}m`;
  return minutes ? `${minutes}m ${whole % 60}s` : `${whole}s`;
}

export async function checkDiagnostics(request: Platform<unknown>["request"], action?: DiagnosticAction) {
  const data = await request<Diagnostics>(action?.path ?? "/diagnostics", action ? { method: "POST" } : undefined);
  const compact: DiagnosticAction | null = data.canCompact && data.reclaimable > 0 ? {
    path: "/diagnostics/compact",
    title: "Compact the database?",
    message: `Reclaim up to ${formatFileSize(data.reclaimable)} of unused space without deleting any chats.`,
    action: "Compact",
    failed: "Couldn’t compact the database",
  } : null;
  return {
    checked: `Last checked ${new Date(data.at).toLocaleTimeString()}`,
    active: data.active.map((run) => {
      const status = run.stopping ? "Stopping" : run.waiting ? "Waiting" : "Running";
      const stop: DiagnosticAction | null = run.stopping ? null : {
        path: `/diagnostics/stop/${encodeURIComponent(run.id)}`,
        title: `Stop ${run.agent}’s ${run.kind.toLowerCase()}?`,
        message: "This stops the run and any work it delegated.",
        action: "Stop",
        failed: "Couldn’t stop this run",
        destructive: true,
      };
      return {
        id: run.id,
        agent: run.agent,
        detail: `${run.kind} · ${PROVIDERS[run.provider].name} · ${status} · ${duration((data.at - run.started) / 1000)}`,
        stop,
      };
    }),
    failures: data.failures.map(({ id, agent, at, reason }) => ({
      id, agent, reason, when: new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
    })),
    facts: {
      "Server uptime": duration(data.uptime),
      "Server memory": formatFileSize(data.memory)!,
      "Database size": formatFileSize(data.database)!,
      "Reclaimable space": formatFileSize(data.reclaimable)!,
      "Free disk space": formatFileSize(data.available)!,
    },
    compact,
  };
}

export type DiagnosticsView = Awaited<ReturnType<typeof checkDiagnostics>>;
