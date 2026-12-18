import { useEffect, useState, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { AlarmClock, Check, ChevronRight, Ellipsis, PenLine, Plus } from "lucide-react";
import type { AgentWithLatest, Commitment } from "@server/contract.ts";
import { groupCommitments, type CommitmentBucket } from "@client/commitments.ts";
import { cn } from "../lib/cn.ts";
import { askAbout, commitmentActions, commitmentWords, complete, helpLabel, helperFor, reopen, snoozeEntries } from "../lib/commitments.ts";
import { loadCommitments, useCommitments, useOnline } from "../lib/store.ts";
import { openCommitment } from "../lib/view.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { ContextMenu, Menu } from "../ui/Menu.tsx";

// How long a row that is ticked takes to show its tick and close up, before the commitment moves to Done.
const LEAVE_MS = 380;

/**
 * What the person has promised and what they wait on, in Today: the overdue
 * first, then what others owe them, then the rest. Those snoozed and those
 * done each wait under a line, which a click opens.
 */
export function Commitments({ agents, now }: { agents: AgentWithLatest[]; now: number }) {
  const commitments = useCommitments();
  const online = useOnline();
  useEffect(() => {
    if (online) loadCommitments().catch(() => undefined);
  }, [online]);
  if (!commitments) return null;
  const groups = groupCommitments(commitments, now, true);
  const of = (...ids: CommitmentBucket[]) => ids.flatMap((id) => groups.find((group) => group.id === id)?.items ?? []);
  const open = of("overdue", "waiting", "upcoming");
  const row = (commitment: Commitment) => <CommitmentRow key={commitment.id} commitment={commitment} agents={agents} now={now} />;
  return (
    <section aria-label="Commitments" data-testid="today-commitments" className="flex flex-col gap-0.5">
      <header className="mb-1 flex items-center gap-1.5 px-3">
        <h2 className="flex flex-1 items-center gap-1.5 text-xs font-semibold text-ink2">
          Commitments
          {open.length ? <span className="text-ink3 tabular-nums">{open.length}</span> : null}
        </h2>
        <Button size="sm" variant="ghost" className="-mr-2 gap-1 px-2 text-tint-ink" onClick={() => openCommitment()} data-testid="new-commitment">
          <Plus aria-hidden className="size-4" />
          Add
        </Button>
      </header>
      {open.map(row)}
      {open.length === 0 ? (
        <p className="px-3 pb-1 text-sm text-pretty text-ink2">
          {commitments.length ? "Nothing open." : "Keep track of what you've promised and what you're waiting on. Your agents add what comes up as you talk."}
        </p>
      ) : null}
      <Put title="Snoozed" items={of("snoozed")}>
        {row}
      </Put>
      <Put title="Done" items={of("done").sort((a, b) => b.updated_at - a.updated_at)}>
        {row}
      </Put>
    </section>
  );
}

/** Commitments put away under a line with their count, which a click opens. */
function Put({ title, items, children }: { title: string; items: Commitment[]; children: (commitment: Commitment) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <Collapsible.Root>
      <Collapsible.Trigger
        className="group/put flex h-8 items-center gap-1 rounded-md px-3 text-sm text-ink2 transition-colors hover:bg-hover hover:text-ink focus-visible:-outline-offset-2 active:bg-press"
        data-testid={`commitments-${title.toLowerCase()}`}
      >
        {title} · {items.length}
        <ChevronRight aria-hidden className="size-3.5 transition-transform duration-200 ease-out group-data-panel-open/put:rotate-90" strokeWidth={2.25} />
      </Collapsible.Trigger>
      <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
        {items.map(children)}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

/**
 * A commitment as a row: a circle that ticks it done, or opens it again, its
 * title, and a line of who it is between and when it is due. A click on its
 * words opens it. A nudge, Snooze and the rest show as the pointer or focus is
 * on it, and a right-click offers the same.
 */
function CommitmentRow({ commitment, agents, now }: { commitment: Commitment; agents: AgentWithLatest[]; now: number }) {
  const [leaving, setLeaving] = useState(false);
  const done = commitment.status === "done";
  const { who, when, late } = commitmentWords(commitment, now);
  const helper = done ? undefined : helperFor(commitment, agents);
  const entries = commitmentActions(commitment, agents, now, () => openCommitment(commitment));
  const tick = () => {
    if (done) return reopen(commitment);
    setLeaving(true);
    setTimeout(() => void complete(commitment).finally(() => setLeaving(false)), LEAVE_MS);
  };
  return (
    <div
      inert={leaving}
      className={cn("grid transition-[grid-template-rows,opacity] duration-200 ease-out", leaving ? "grid-rows-[0fr] opacity-0 delay-180" : "grid-rows-[1fr]")}
      data-testid={`commitment-${commitment.id}`}
    >
      <div className="min-h-0 overflow-hidden">
        <ContextMenu entries={entries} className="group/row relative flex items-start gap-3 rounded-lg px-3 transition-colors duration-150 ease-out hover:bg-hover">
          <button
            type="button"
            role="checkbox"
            aria-checked={done || leaving}
            aria-label={done ? `Reopen ${commitment.title}` : `Mark ${commitment.title} done`}
            onClick={tick}
            className="group/tick mt-2 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full focus-visible:-outline-offset-2"
          >
            <span
              className={cn(
                "grid size-5 place-items-center rounded-full border-[1.5px] transition-[background-color,border-color,scale] duration-150 ease-out group-active/tick:scale-90",
                done || leaving ? "border-ok bg-ok text-on-tint" : "border-line-strong text-transparent group-hover/tick:border-ok group-hover/tick:text-ok",
              )}
            >
              <Check aria-hidden className="size-3" strokeWidth={3} />
            </span>
          </button>
          <button type="button" onClick={() => openCommitment(commitment)} className="flex min-h-12 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md py-2.5 text-left focus-visible:-outline-offset-2">
            <span className={cn("line-clamp-2 text-base font-medium wrap-anywhere transition-colors duration-150", done || leaving ? "text-ink2 line-through decoration-ink3" : "text-ink")}>{commitment.title}</span>
            {who || when ? (
              <span className="truncate text-sm text-ink2">
                {who}
                {who && when ? " · " : null}
                {when ? <span className={cn("tabular-nums", late && "font-medium text-danger")}>{when}</span> : null}
              </span>
            ) : null}
          </button>
          <span className="flex shrink-0 items-center gap-0.5 self-center opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 has-[[data-popup-open]]:opacity-100">
            {helper ? <IconButton icon={PenLine} label={`${helpLabel(commitment)} with ${helper.name}`} onClick={() => askAbout(commitment, helper)} data-testid="commitment-help" /> : null}
            {done ? null : <Menu align="end" entries={snoozeEntries(commitment, now)} trigger={<IconButton icon={AlarmClock} label="Snooze" data-testid="commitment-snooze" />} />}
            <Menu align="end" entries={entries} trigger={<IconButton icon={Ellipsis} label={`More for ${commitment.title}`} />} />
          </span>
        </ContextMenu>
      </div>
    </div>
  );
}
