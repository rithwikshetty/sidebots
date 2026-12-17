import { useEffect, useRef, useState } from "react";
import { checkDiagnostics, type DiagnosticAction, type DiagnosticsView } from "@client/diagnostics.ts";
import { problem } from "../lib/alerts.ts";
import { request } from "../lib/store.ts";
import { Button } from "../ui/Button.tsx";
import { confirm } from "../ui/Confirm.tsx";
import { Fact, Failure, Group, Groups, Loading, SectionTitle } from "./Group.tsx";

export function Diagnostics() {
  const [data, setData] = useState<DiagnosticsView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const compact = data?.compact;
  const pending = useRef(false);

  function load(action?: DiagnosticAction) {
    if (pending.current) return;
    pending.current = true;
    checkDiagnostics(request, action).then(
      (view) => {
        setData(view);
        setFailure(null);
      },
      (reason) => {
        if (action) problem(action.failed, reason);
        else setFailure(reason instanceof Error ? reason.message : "Couldn't load diagnostics.");
      },
    ).finally(() => {
      pending.current = false;
      setBusy(false);
    });
  }
  useEffect(() => load(), []);

  async function refresh(action?: DiagnosticAction) {
    if (action && !(await confirm(action))) return;
    setBusy(true);
    load(action);
  }

  return (
    <>
      <SectionTitle>Diagnostics</SectionTitle>
      <Groups>
        <Group title={data?.checked} action={<Button size="sm" busy={busy} onClick={() => void refresh()}>Refresh</Button>}>
          {failure && <Failure>{failure}</Failure>}
        </Group>
        {data ? (
          <>
            <Group title="Active work" note={data.active.length ? undefined : "Nothing is running."}>
              {data.active.map(({ id, agent, detail, stop }) => (
                <div key={id} className="flex items-center gap-3 px-0.5 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{agent}</p>
                    <p className="text-xs text-ink2">{detail}</p>
                  </div>
                  {stop && <Button size="sm" variant="ghost" className="text-danger" disabled={busy} aria-label={`Stop ${agent}’s run`} onClick={() => void refresh(stop)}>Stop</Button>}
                </div>
              ))}
            </Group>
            <Group title="Server and storage" action={compact && <Button size="sm" disabled={busy} onClick={() => void refresh(compact)}>Compact</Button>}>
              <dl className="text-sm">
                {Object.entries(data.facts).map(([label, value]) => <Fact key={label} label={label}>{value}</Fact>)}
              </dl>
            </Group>
            <Group title="Recent failures" note={data.failures.length ? undefined : "No recent failures."}>
              {data.failures.map(({ id, agent, when, reason }) => (
                <div key={id} className="px-0.5 py-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium">{agent}</span>
                    <span className="shrink-0 text-xs text-ink2">{when}</span>
                  </div>
                  <p data-selectable className="mt-1 text-sm wrap-anywhere text-ink2">{reason}</p>
                </div>
              ))}
            </Group>
          </>
        ) : !failure && <Loading label="Loading diagnostics" />}
      </Groups>
    </>
  );
}
