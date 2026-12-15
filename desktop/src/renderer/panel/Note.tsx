import { useEffect, useState, type FormEvent } from "react";
import { ChevronLeft } from "lucide-react";
import { INSTRUCTIONS_CHARS } from "@server/contract.ts";
import { ApiError } from "@client/api.ts";
import { Markdown } from "../chat/Markdown.tsx";
import { loadAbout, saveInstructions, useAbout, useAgent } from "../lib/store.ts";
import { openPanel } from "../lib/view.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Spinner } from "../ui/Spinner.tsx";

type NoteView = { agentId: string; note: { kind: "instructions" } | { kind: "memory"; name: string } };

/** The panel's top bar over a note: a button back to the agent's page, and the agent's name, where it goes back to. */
export function NoteTitle({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  return (
    <span className="flex min-w-0 items-center gap-1">
      <IconButton icon={ChevronLeft} label={agent ? `Back to ${agent.name}` : "Back"} className="-ml-1.5 focus-visible:-outline-offset-2" onClick={() => openPanel({ kind: "agent", agentId })} data-testid="note-back" />
      <span className="truncate">{agent?.name}</span>
    </span>
  );
}

/**
 * Something an agent wrote for itself, to read in full: the instructions it
 * follows, or one of the things it remembers. Instructions can also be edited
 * here directly.
 */
export function Note({ view }: { view: NoteView }) {
  const about = useAbout(view.agentId);
  const { note } = view;
  const [editing, setEditing] = useState(false);
  // The agent's page has fetched the note by the time it opens. One opened without the page fetches it here.
  useEffect(() => {
    if (!about) loadAbout(view.agentId).catch(() => undefined);
  }, [about, view.agentId]);
  const memory = note.kind === "memory" ? about?.memories.find((each) => each.name === note.name) : undefined;
  const title = note.kind === "memory" ? memory?.description || note.name : "Instructions";
  const body = note.kind === "memory" ? memory?.body : about?.instructions.trim();
  const editable = note.kind === "instructions" && about !== undefined;
  return (
    <article className="mx-auto flex w-full max-w-[640px] flex-col gap-3 px-5 pt-2 pb-8" data-testid="note">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xl font-bold text-pretty" data-selectable>
          {title}
        </h3>
        {editable && !editing ? (
          <Button size="sm" variant="ghost" className="text-tint-ink" onClick={() => setEditing(true)} data-testid="edit-instructions">
            Edit
          </Button>
        ) : null}
      </div>
      {!about ? (
        <Spinner className="text-ink3" />
      ) : editable && editing ? (
        <InstructionsEditor agentId={view.agentId} kept={body ?? ""} onDone={() => setEditing(false)} />
      ) : body ? (
        <Markdown text={body} />
      ) : (
        <p className="text-sm text-ink2">Nothing yet.</p>
      )}
    </article>
  );
}

function InstructionsEditor({ agentId, kept, onDone }: { agentId: string; kept: string; onDone: () => void }) {
  const [draft, setDraft] = useState({ text: kept, base: kept });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (draft.text === draft.base && draft.base !== kept) setDraft({ text: kept, base: kept });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const { text, base } = draft;
    setSaving(true);
    try {
      await saveInstructions(agentId, text, base);
      onDone();
    } catch (failure) {
      const current = failure instanceof ApiError ? failure.data.text : undefined;
      if (typeof current === "string") setDraft((now) => ({ ...now, base: current }));
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        if (!saving) onDone();
      }}
      className="flex flex-col gap-3"
      data-testid="instructions-editor"
    >
      <textarea
        autoFocus
        className="field-sizing-content min-h-[10lh] w-full resize-none border-b border-line bg-transparent pt-1.5 pb-3 text-message outline-none placeholder:text-ink3 focus:border-tint-ink"
        value={draft.text}
        onChange={(event) => {
          const text = event.target.value;
          setDraft((now) => ({ ...now, text }));
        }}
        maxLength={INSTRUCTIONS_CHARS}
        placeholder="What this agent is for, what to watch, and how you want it to help."
        aria-label="Instructions"
        data-testid="instructions-field"
      />
      <p className={error ? "text-xs text-danger" : "text-xs text-ink2"} data-testid={error ? "instructions-error" : undefined}>
        {error ?? "Only this agent follows these, from its next reply or job on."}
      </p>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={saving} onClick={onDone} data-testid="cancel-instructions">
          Cancel
        </Button>
        <Button type="submit" size="sm" variant="primary" busy={saving} disabled={draft.text.trim() === kept} data-testid="save-instructions">
          Save
        </Button>
      </div>
    </form>
  );
}
