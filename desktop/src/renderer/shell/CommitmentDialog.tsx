import { useRef, useState, type FormEvent, type RefObject } from "react";
import { Ellipsis } from "lucide-react";
import type { Commitment, CommitmentOwner, CommitmentPatch } from "@server/contract.ts";
import { snoozeOptions } from "@client/commitments.ts";
import { commitmentActions } from "../lib/commitments.ts";
import { addCommitment, updateCommitment, useAgents } from "../lib/store.ts";
import { closeCommitment, useOpenCommitment } from "../lib/view.ts";
import { useMinute } from "../lib/window.ts";
import { localValue } from "../panel/Jobs.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { Dialog, DialogClose, DialogFooter, DialogHeader } from "../ui/Dialog.tsx";
import { Input, Textarea } from "../ui/Input.tsx";
import { Menu, type MenuEntry } from "../ui/Menu.tsx";
import { Segmented } from "../ui/Segmented.tsx";

const OWNERS: Record<CommitmentOwner, string> = { me: "I owe this", other: "I'm waiting on it" };

/** The dialog for a commitment, new or kept, which starts afresh each time it opens. */
export function CommitmentDialog() {
  const open = useOpenCommitment();
  const title = useRef<HTMLInputElement>(null);
  // Each opening is a new form, which stays as it is while the dialog fades out.
  const [shown, setShown] = useState({ target: open, times: 0 });
  if (open && open !== shown.target) setShown({ target: open, times: shown.times + 1 });
  return (
    <Dialog open={open !== null} onOpenChange={(next) => !next && closeCommitment()} initialFocus={title} testId="commitment">
      <CommitmentForm key={shown.times} commitment={shown.target?.commitment} title={title} />
    </Dialog>
  );
}

/**
 * A commitment: what it is, whether the person owes it or waits on it, who it
 * is with, when it is due, and notes. Saving sends only what changed since the
 * form opened, so a change an agent made meanwhile stays.
 */
function CommitmentForm({ commitment, title }: { commitment?: Commitment; title: RefObject<HTMLInputElement | null> }) {
  const agents = useAgents();
  const now = useMinute();
  const [opened] = useState(() => ({
    title: commitment?.title ?? "",
    owner: commitment?.owner ?? ("me" as CommitmentOwner),
    counterparty: commitment?.counterparty ?? "",
    due_at: commitment?.due_at ?? null,
    notes: commitment?.notes ?? "",
  }));
  const [draft, setDraft] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const trimmed = draft.title.trim();

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || busy) return;
    const fields = { ...draft, title: trimmed, counterparty: draft.counterparty.trim() || null, notes: draft.notes.trim() || null };
    setBusy(true);
    setError(null);
    try {
      if (commitment) {
        const patch = Object.fromEntries(Object.entries(fields).filter(([field]) => draft[field as keyof typeof draft] !== opened[field as keyof typeof draft])) as CommitmentPatch;
        if (Object.keys(patch).length) await updateCommitment(commitment.id, patch);
      } else await addCommitment(fields);
      closeCommitment();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  }

  // What the menu does to the commitment is the end of the dialog.
  const closing = (entries: MenuEntry[]): MenuEntry[] =>
    entries.map((entry) => {
      if (entry === "separator") return entry;
      if ("entries" in entry) return { ...entry, entries: closing(entry.entries) };
      return {
        ...entry,
        onSelect: () => {
          closeCommitment();
          entry.onSelect();
        },
      };
    });

  const label = "text-xs font-semibold text-ink2";
  return (
    <form onSubmit={save} className="flex min-h-0 flex-col">
      <DialogHeader title={commitment ? "Commitment" : "New commitment"} />
      <div className="flex flex-col gap-4 overflow-y-auto px-5 pt-1 pb-3">
        <input
          ref={title}
          value={draft.title}
          onChange={(event) => change({ title: event.target.value })}
          placeholder={draft.owner === "me" ? "Send Priya the final numbers" : "Signed lease back from the agent"}
          aria-label="What it is"
          maxLength={200}
          data-testid="commitment-title"
          className="border-b border-line bg-transparent pt-1.5 pb-3 text-lg font-semibold text-ink transition-colors outline-none placeholder:font-normal placeholder:text-ink3 focus:border-tint-ink"
        />
        <Segmented label="Whose it is" options={OWNERS} value={draft.owner} onChange={(owner) => change({ owner })} />
        <label className="flex items-center gap-3">
          <span className={`${label} w-20 shrink-0`}>{draft.owner === "me" ? "For" : "Waiting on"}</span>
          <Input value={draft.counterparty} onChange={(event) => change({ counterparty: event.target.value })} placeholder="Name" maxLength={120} className="flex-1" data-testid="commitment-who" />
        </label>
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-3">
            <span className={`${label} w-20 shrink-0`}>Due</span>
            <Input
              type="datetime-local"
              value={draft.due_at === null ? "" : localValue(draft.due_at)}
              onChange={(event) => change({ due_at: event.target.value ? new Date(event.target.value).getTime() : null })}
              className="flex-1"
              data-testid="commitment-due"
            />
          </label>
          <div className="flex gap-1 pl-[82px]">
            {draft.due_at === null ? (
              snoozeOptions(now).filter((option) => option.id !== "later").map((option) => (
                <Button key={option.id} size="sm" variant="ghost" className="text-tint-ink" onClick={() => change({ due_at: option.at })}>
                  {option.label}
                </Button>
              ))
            ) : (
              <Button size="sm" variant="ghost" className="text-tint-ink" onClick={() => change({ due_at: null })}>
                No due time
              </Button>
            )}
          </div>
        </div>
        <label className="flex flex-col gap-1.5">
          <span className={label}>Notes</span>
          <Textarea value={draft.notes} onChange={(event) => change({ notes: event.target.value })} maxLength={500} className="min-h-16" data-testid="commitment-notes" />
        </label>
        {error ? (
          <p role="alert" className="text-sm wrap-anywhere text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        {commitment ? (
          <span className="mr-auto -ml-1.5">
            <Menu entries={closing(commitmentActions(commitment, agents, now))} trigger={<IconButton icon={Ellipsis} label="More" data-testid="commitment-more" />} />
          </span>
        ) : null}
        <DialogClose render={<Button>Cancel</Button>} />
        <Button type="submit" variant="primary" busy={busy} disabled={!trimmed} data-testid="save-commitment">
          {commitment ? "Save" : "Add commitment"}
        </Button>
      </DialogFooter>
    </form>
  );
}
