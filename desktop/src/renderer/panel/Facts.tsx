import { useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { FACT_CATEGORIES, type Fact, type FactCategory } from "@server/contract.ts";
import { groupFacts } from "@client/commitments.ts";
import { listTime } from "@client/time.ts";
import { confirmDeleteFact } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { saveFact, useAgent, useFacts } from "../lib/store.ts";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { EditorBar, RowButton, Section, SectionTitle } from "./Section.tsx";

/** What every agent knows about the person, a fact to a row under what it is about. A click on one edits it. */
export function FactsSection({ failed, waiting, onEdit }: { failed?: string; waiting: ReactNode; onEdit: (fact: Fact | null) => void }) {
  const facts = useFacts();
  return (
    <Section
      title="Facts"
      action={
        <Button size="sm" variant="ghost" className="-mr-2 gap-1 px-2 text-tint-ink" onClick={() => onEdit(null)} data-testid="new-fact">
          <Plus aria-hidden className="size-4" />
          New fact
        </Button>
      }
      note={facts ? (facts.length ? "All your agents know these, and add to them as you talk." : "Nothing yet. Your agents save what they learn about you here, for all of them to use.") : failed}
      testId="agent-facts"
    >
      {facts || failed ? null : waiting}
      {groupFacts(facts ?? []).map((group) => (
        <section key={group.category} aria-label={group.title} className="pb-3.5">
          <SectionTitle>{group.title}</SectionTitle>
          {group.items.map((fact) => (
            <RowButton key={fact.id} onClick={() => onEdit(fact)} className="min-h-9 items-baseline gap-4 py-2" data-testid={`fact-${fact.id}`}>
              <span className="w-[34%] shrink-0 text-sm wrap-anywhere text-ink2">{fact.key}</span>
              <span className="line-clamp-4 min-w-0 flex-1 text-base wrap-anywhere">{fact.value}</span>
            </RowButton>
          ))}
        </section>
      ))}
    </Section>
  );
}

/**
 * A fact's form: what it is, what it says, and what it is about. Two facts of
 * a kind can't share a name: a new one given another's takes its place, which
 * the form says first, and a kept one can't be saved under it.
 */
export function FactEditor({ fact, onDone }: { fact: Fact | null; onDone: () => void }) {
  const facts = useFacts();
  const source = useAgent(fact?.source_agent_id ?? "");
  const [draft, setDraft] = useState({ key: fact?.key ?? "", value: fact?.value ?? "", category: fact?.category ?? ("preference" as FactCategory) });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const fields = { ...draft, key: draft.key.trim(), value: draft.value.trim() };
  const namesake = facts?.find((each) => each.id !== fact?.id && each.category === fields.category && each.key.toLowerCase() === fields.key.toLowerCase());

  const ready = !saving && fields.key !== "" && fields.value !== "" && !(fact && namesake);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      await saveFact(fields, fact?.id);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setSaving(false);
    }
  }

  const field = "w-full border-b border-line bg-transparent pt-1.5 pb-3 outline-none placeholder:text-ink3 focus:border-tint-ink";
  const label = "text-xs font-semibold text-ink2";
  return (
    <form
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        if (!saving) onDone();
      }}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="fact-editor"
    >
      <EditorBar title={fact ? "Edit fact" : "New fact"} onClose={onDone} disabled={saving} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-[22px] pt-4 pb-3">
          <label className="flex flex-col gap-1.5">
            <span className={label}>Name</span>
            <input autoFocus className={cn(field, "text-xl font-semibold")} value={draft.key} onChange={(event) => change({ key: event.target.value })} maxLength={120} placeholder="e.g. Airline" data-testid="fact-key-field" />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={label}>What to remember</span>
            <textarea
              className={cn(field, "field-sizing-content min-h-[3lh] resize-none text-message")}
              value={draft.value}
              onChange={(event) => change({ value: event.target.value })}
              maxLength={500}
              placeholder="Qantas, aisle seat near the front"
              data-testid="fact-value-field"
            />
          </label>
          <div className="flex items-center justify-between gap-4">
            <SectionTitle>About</SectionTitle>
            <Menu
              align="end"
              trigger={
                <Button className="rounded-md" aria-label={`About, ${FACT_CATEGORIES[draft.category]}`} data-testid="fact-category">
                  {FACT_CATEGORIES[draft.category]}
                  <ChevronDown aria-hidden className="size-3.5 text-ink2" />
                </Button>
              }
              entries={(Object.keys(FACT_CATEGORIES) as FactCategory[]).map((category) => ({ label: FACT_CATEGORIES[category], onSelect: () => change({ category }) }))}
            />
          </div>
          <p role="status" className="text-xs text-pretty wrap-anywhere text-ink2">
            {namesake
              ? `You already have "${namesake.key}" there: ${namesake.value}. ${fact ? "Choose another name to save this one." : "Adding this replaces it."}`
              : fact
                ? `${source ? `${source.name} saved this` : "Last changed"} ${listTime(fact.updated_at)}.`
                : "All your agents know it from their next reply or job on."}
          </p>
        </div>
      </div>
      <footer className="mx-auto flex w-full max-w-[560px] shrink-0 flex-col gap-2 px-[22px] py-4">
        {error ? (
          <p role="alert" className="text-xs wrap-anywhere text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={saving} disabled={!ready} data-testid="save-fact">
            {fact ? "Save fact" : "Add fact"}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onDone}>
            Cancel
          </Button>
          {fact ? (
            <Button variant="ghost" disabled={saving} className="ml-auto text-danger" onClick={() => void confirmDeleteFact(fact).then((gone) => gone && onDone())} data-testid="delete-fact">
              Delete
            </Button>
          ) : null}
        </div>
      </footer>
    </form>
  );
}
