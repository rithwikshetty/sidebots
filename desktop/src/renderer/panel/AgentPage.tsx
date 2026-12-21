import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { AudioLines, ChevronRight, CircleAlert, CircleCheck, Clock3, NotebookText, X } from "lucide-react";
import { APPROVAL_MODES, selectionWords, SHARED_MEMORY_CHARS, USAGE_DAYS, plainText, type About, type AgentWithLatest, type ApprovalMode, type Fact, type Job, type Message, type Catalogs } from "@server/contract.ts";
import { ApiError } from "@client/api.ts";
import { accessNote, startingAccess, withAccess } from "@client/connections.ts";
import { WORK } from "@client/suggestions.ts";
import { listTime } from "@client/time.ts";
import { COST_NOTE, KINDS, dollars, usedBy } from "@client/usage.ts";
import { changeOrSay, confirmDelete, problem } from "../lib/alerts.ts";
import { answerAsk, loadAbout, loadConnections, loadFacts, loadUsage, saveSharedMemory, useAbout, useAgent, useChatColor, useCatalogs, useConnections, useFacts, useOnline, useUsage, type AgentChanges } from "../lib/store.ts";
import { closePanel, openChat, openPanel, type AgentTab } from "../lib/view.ts";
import { mac, useToday } from "../lib/window.ts";
import { TopBar } from "../shell/TopBar.tsx";
import { AvatarPicker } from "../ui/AvatarPicker.tsx";
import { Avatar } from "../ui/Avatar.tsx";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { confirm } from "../ui/Confirm.tsx";
import { Switch } from "../ui/Switch.tsx";
import { ColorPicker } from "./ColorPicker.tsx";
import { FactEditor, FactsSection } from "./Facts.tsx";
import { JobEditor, JobsSection } from "./Jobs.tsx";
import { Choices, EditorBar, LoadingRow, Row, RowButton, RowText, Section, SectionTitle } from "./Section.tsx";

const TABS: Record<AgentTab, string> = { jobs: "Jobs", work: "Work", memory: "Memory", settings: "Settings" };

const scrolls = new Map<string, number>();

/** Scrolls the panel to where the agent's page was when it was last left, and keeps where it is as it is left. */
function useKeptScroll(page: { current: HTMLElement | null }, key: string): void {
  useLayoutEffect(() => {
    const scroller = page.current;
    if (!scroller) return;
    scroller.scrollTop = scrolls.get(key) ?? 0;
    return () => void scrolls.set(key, scroller.scrollTop);
  }, [page, key]);
}

/** Whether what the page fetches is on its way, came, or couldn't come, with the reason. */
type Loading = { state: "loading" } | { state: "loaded" } | { state: "failed"; reason: string };

/**
 * Fetches what `load` fetches as the page opens, and again each time `key`
 * changes, and says how that went. What the store already has shows
 * meanwhile, so only a page with nothing yet waits.
 */
function useLoading(load: () => Promise<void>, key: string): Loading {
  const [loading, setLoading] = useState<Loading>({ state: "loading" });
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let current = true;
    setLoading({ state: "loading" });
    latest.current().then(
      () => current && setLoading({ state: "loaded" }),
      (failure) => current && setLoading({ state: "failed", reason: failure instanceof Error ? failure.message : "Something went wrong." }),
    );
    return () => {
      current = false;
    };
  }, [key]);
  return loading;
}

export function AgentPage({ agentId, tab, jobId, factId }: { agentId: string; tab?: AgentTab; jobId?: string; factId?: string }) {
  const agent = useAgent(agentId);
  return agent ? <AgentAbout key={JSON.stringify([agentId, jobId, factId])} agent={agent} tab={tab ?? "settings"} jobId={jobId} factId={factId} /> : null;
}

function AgentAbout({ agent, tab, jobId, factId }: { agent: AgentWithLatest; tab: AgentTab; jobId?: string; factId?: string }) {
  // The job or fact the page was opened at.
  const openedAt = jobId ?? factId;
  const [editing, setEditing] = useState<Job | { fact: Fact | null } | "opening" | "new" | "agent" | null>(openedAt === undefined ? null : "opening");
  const trigger = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLDivElement>(null);
  useKeptScroll(page, `${agent.id} ${tab}`);
  const turn = `${agent.id} ${agent.latest?.id} ${agent.working} ${agent.work.map((work) => `${work.id}:${work.status}`).join(",")}`;
  const loading = useLoading(() => loadAbout(agent.id), turn);
  const about = useAbout(agent.id);
  const online = useOnline();
  const loadingFacts = useLoading(loadFacts, `${online}`);
  const facts = useFacts();
  const change = (changes: AgentChanges) => changeOrSay(agent.id, changes);
  const pick = (next: AgentTab) => openPanel({ kind: "agent", agentId: agent.id, tab: next });
  const edit = (target: Job | { fact: Fact | null } | "new" | "agent") => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditing(target);
  };
  const done = () => setEditing(null);

  useLayoutEffect(() => {
    if (openedAt === undefined) setEditing(null);
  }, [agent.id, tab, openedAt]);

  useLayoutEffect(() => {
    if (editing === "opening") {
      if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
      const { state } = factId === undefined ? loading : loadingFacts;
      const fact = facts?.find((each) => each.id === factId);
      if (state === "loaded") setEditing(factId === undefined ? (about?.jobs.find((job) => job.id === jobId && job.agent_id === agent.id) ?? null) : fact ? { fact } : null);
      if (state === "failed") setEditing(null);
    } else if (editing === null) {
      if (openedAt !== undefined) openPanel({ kind: "agent", agentId: agent.id, tab: jobId === undefined ? "memory" : "jobs" });
      trigger.current?.focus();
      trigger.current = null;
    } else if (typeof editing === "object" && "id" in editing && about && !about.jobs.some((job) => job.id === editing.id)) {
      setEditing(null);
    }
  }, [editing, loading, loadingFacts, openedAt, jobId, factId, about, facts, agent.id]);

  const navigation = <Choices label="Agent" options={TABS} value={tab} onChange={pick} />;
  const waiting = !about && loading.state === "loading" ? <LoadingRow /> : null;
  const failed = !about && loading.state === "failed" ? loading.reason : undefined;
  return (
    <>
      <div className={editing === null || editing === "opening" ? "flex min-h-0 flex-1 flex-col" : "hidden"} data-testid="agent-page">
        <TopBar className="justify-between">
          {mac ? navigation : <h2 className="truncate text-sm font-semibold">{agent.name}</h2>}
          <IconButton icon={X} label="Close" shortcut={["Esc"]} onClick={closePanel} data-testid="close-panel" />
        </TopBar>
        {mac ? null : <div className="px-[22px]">{navigation}</div>}
        <div ref={page} className="min-h-0 flex-1 scroll-pt-10 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[560px] flex-col gap-6 px-[22px] pt-[18px] pb-8">
            {editing === "opening" ? (
              <LoadingRow />
            ) : tab === "jobs" ? (
              <JobsSection jobs={about?.jobs} note={failed} onEdit={edit}>
                {waiting}
              </JobsSection>
            ) : tab === "work" ? (
              <Section title="Work" note={failed ?? (about && !about.work.length ? "None. What you start from its suggestions shows here." : undefined)} testId="agent-work">
                {waiting}
                {about?.work.map((work) => <WorkRow key={work.id} work={work} />)}
              </Section>
            ) : tab === "memory" ? (
              <MemoryTab agentId={agent.id} about={about} failed={failed} waiting={waiting}>
                <FactsSection failed={loadingFacts.state === "failed" ? loadingFacts.reason : undefined} waiting={<LoadingRow />} onEdit={(fact) => edit({ fact })} />
              </MemoryTab>
            ) : (
              <SettingsTab agent={agent} change={change} edit={() => edit("agent")} turn={turn} />
            )}
          </div>
        </div>
      </div>
      {editing === "agent" ? (
        <EditAgent agent={agent} change={change} onDone={done} />
      ) : editing && typeof editing === "object" && "fact" in editing ? (
        <FactEditor fact={editing.fact} onDone={done} />
      ) : editing && editing !== "opening" ? (
        <JobEditor agentId={agent.id} job={editing === "new" ? null : editing} zone={about?.timezone} onDone={done} />
      ) : null}
    </>
  );
}

/** The top of the page: the agent's avatar, large, in a wash of its chat's colour, over its name and what goes with it. */
function Hero({ avatarId, color, children }: { avatarId: string; color?: string | null; children: ReactNode }) {
  const first = useRef(avatarId);
  return (
    <div className="flex flex-col items-center gap-1 pt-3 text-center" style={color ? ({ "--chat": color } as CSSProperties) : undefined}>
      <div className="mb-3 grid size-30 place-items-center rounded-full bg-chat-wash transition-colors duration-200 ease-out">
        {/* A newly picked avatar pops in where the last one was. */}
        <Avatar key={avatarId} avatarId={avatarId} state="resting" size={80} className={avatarId === first.current ? undefined : "animate-pop-in"} />
      </div>
      {children}
    </div>
  );
}

/** The line under the agent's name: its model and effort, and whether it is muted or hidden. */
function caption(agent: AgentWithLatest, catalogs: Catalogs): string {
  const [model, effort] = selectionWords(agent, undefined, catalogs);
  return [`${model} · ${effort} effort`, agent.muted ? "Muted" : null, agent.hidden ? "Hidden" : null].filter(Boolean).join(" · ");
}

/**
 * The agent's name as a field, with the avatars and the colours of its chat to
 * choose from. Save sends only what changed, and Cancel, or Esc, leaves it as
 * it was. Enter in the name saves.
 */
function EditAgent({ agent, onDone, change }: { agent: AgentWithLatest; onDone: () => void; change: (changes: AgentChanges) => void }) {
  const [name, setName] = useState(agent.name);
  const [avatarId, setAvatarId] = useState(agent.avatar_id);
  const [color, setColor] = useState(agent.color ?? null);
  // The colour of the avatar being picked, which the chat takes when no colour of its own is picked.
  const avatarColor = useChatColor({ avatar_id: avatarId, color: null });
  const trimmed = name.trim();

  const save = () => {
    if (!trimmed) return;
    const changes: AgentChanges = {};
    if (trimmed !== agent.name) changes.name = trimmed;
    if (avatarId !== agent.avatar_id) changes.avatarId = avatarId;
    if (color !== (agent.color ?? null)) changes.color = color;
    if (Object.keys(changes).length) change(changes);
    onDone();
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // Esc leaves the edit, and the panel stays open.
    event.preventDefault();
    onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={keys}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      data-testid="edit-agent-form"
    >
      <EditorBar title="Edit agent" onClose={onDone} />
      <div className="mx-auto flex min-h-0 w-full max-w-[560px] flex-1 flex-col gap-6 overflow-y-auto px-[22px] pt-2 pb-6">
        <Hero avatarId={avatarId} color={color ?? avatarColor}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name"
            aria-label="Name"
            maxLength={24}
            spellCheck={false}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            data-testid="agent-page-name-field"
            className="h-11 w-full rounded-lg bg-field px-3 text-center text-xl font-semibold text-ink outline-none transition-shadow duration-150 placeholder:font-medium placeholder:text-ink3 focus:shadow-[0_0_0_1px_var(--tint-ink),0_0_0_3.5px_color-mix(in_srgb,var(--tint-ink)_22%,transparent)]"
          />
        </Hero>
        <div className="flex flex-col gap-2">
          <SectionTitle>Avatar</SectionTitle>
          <AvatarPicker value={avatarId} onChange={setAvatarId} />
        </div>
        <div className="flex flex-col gap-2">
          <SectionTitle>Chat colour</SectionTitle>
          <ColorPicker value={color} avatarColor={avatarColor} onChange={setColor} />
        </div>
      </div>
      {/* Cancel and Save stay at the panel's foot while the choices scroll. */}
      <footer className="flex shrink-0 justify-end gap-2 bg-sidebar px-5 py-3">
        <Button onClick={onDone} data-testid="cancel-edit">
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!trimmed} data-testid="save-agent">
          Save
        </Button>
      </footer>
    </form>
  );
}

function SettingsTab({ agent, change, edit, turn }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void; edit: () => void; turn: string }) {
  const usage = useLoading(loadUsage, turn);
  const catalogs = useCatalogs();
  return (
    <>
      <div className="flex flex-col items-center gap-2 text-center">
        <Avatar avatarId={agent.avatar_id} state="resting" size={64} />
        <h2 className="max-w-full truncate text-xl font-semibold tracking-tight" data-selectable data-testid="agent-page-name">
          {agent.name}
        </h2>
        <p className="text-xs text-ink2" data-testid="agent-page-caption">
          {caption(agent, catalogs)}
        </p>
        <Button size="sm" variant="ghost" className="text-tint-ink" onClick={edit} data-testid="edit-agent">
          Edit
        </Button>
      </div>
      <UsedSection agentId={agent.id} loading={usage} />

      <Section>
        <Toggle title="Mute" note="No notifications from it" value={agent.muted} onChange={(muted) => change({ muted })} />
        <Toggle title="Hide" note="Off the list until it next has something to say" value={agent.hidden} onChange={(hidden) => change({ hidden })} />
      </Section>

      <AccessSection agent={agent} change={change} />
      <ApprovalSection agent={agent} change={change} />

      <Section>
        <RowButton onClick={() => void confirmDelete(agent)} className="text-sm font-medium text-danger hover:text-danger" data-testid="delete-agent">
          Delete agent
        </RowButton>
      </Section>
    </>
  );
}

function ApprovalSection({ agent, change }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void }) {
  const mode = agent.approval_mode ?? "auto";
  const choose = async (next: ApprovalMode) => {
    if (next === "full") {
      const yes = await confirm({
        title: `Give ${agent.name} full access?`,
        message: "This bot and its scheduled jobs can send messages, delete files and take other actions without Sidebots asking first. Sensitive browser steps still need you.",
        action: "Give full access",
        destructive: true,
      });
      if (!yes) return;
    }
    change({ approval_mode: next });
  };
  return (
    <Section testId="agent-approvals">
      <SectionTitle>Approvals</SectionTitle>
      <Choices
        label="Approvals"
        options={{ supervised: APPROVAL_MODES.supervised.name, auto: APPROVAL_MODES.auto.name, full: APPROVAL_MODES.full.name }}
        value={mode}
        onChange={choose}
      />
      <p className="mt-1 text-xs text-pretty text-ink2">{APPROVAL_MODES[mode].description}</p>
      {agent.approvals?.length ? (
        <div className="mt-4">
          <SectionTitle>Remembered in Auto</SectionTitle>
          {agent.approvals.map(({ key, label }) => (
            <Row key={key}>
              <RowText title={label} />
              <Button size="sm" variant="ghost" className="text-tint-ink" aria-label={`Revoke ${label}`} onClick={() => change({ revoke_approval: key })}>
                Revoke
              </Button>
            </Row>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

/** The apps the agent may use: every one the person connects, or, with that off, those turned on in the list that opens under it. */
function AccessSection({ agent, change }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void }) {
  const connections = useConnections();
  useEffect(() => {
    loadConnections().catch(() => {});
  }, []);
  if (!connections) return null;
  const allowed = agent.allowed_connections;
  return (
    <Section testId="agent-access">
      <SectionTitle>App access</SectionTitle>
      <Toggle
        title="All connected apps"
        note={allowed ? "Only the apps you turn on here" : "Every app you connect, now or later"}
        value={allowed === null}
        onChange={(all) => change({ allowed_connections: all ? null : startingAccess(connections) })}
      />
      <Collapsible.Root open={allowed !== null}>
        {/* The sides leave room for a switch's focus ring, which the panel would cut off. */}
        <Collapsible.Panel className="-mx-1 h-(--collapsible-panel-height) overflow-hidden px-1 transition-[height,opacity] duration-200 ease-out data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
          {connections.map((connected) => {
            const { connection, name, logo, available } = connected;
            const unavailable = available === false;
            return (
              <label key={connection} className={`flex min-h-11 items-center gap-3 ${unavailable ? "opacity-60" : ""}`} data-testid={`access-${connection}`}>
                <BrandLogo logo={logo} size={20} />
                <span className="min-w-0 flex-1 truncate text-base font-medium">{name}</span>
                <span className="text-xs text-ink2">{accessNote(connected)}</span>
                <Switch
                  label={name}
                  checked={!unavailable && (allowed?.includes(connection) ?? true)}
                  disabled={unavailable}
                  onChange={(on) => change({ allowed_connections: withAccess(allowed ?? startingAccess(connections), connection, on) })}
                />
              </label>
            );
          })}
        </Collapsible.Panel>
      </Collapsible.Root>
    </Section>
  );
}

/** What the agent used in the last days, a kind of turn to a row: how many it ran and what they cost. */
function UsedSection({ agentId, loading }: { agentId: string; loading: Loading }) {
  const usage = useUsage();
  const title = `Usage, last ${USAGE_DAYS} days`;
  if (!usage) {
    return (
      <Section note={loading.state === "failed" ? loading.reason : undefined} testId="agent-usage">
        <SectionTitle>{title}</SectionTitle>
        {loading.state === "loading" ? <LoadingRow /> : null}
      </Section>
    );
  }
  const used = usedBy(usage, agentId);
  return (
    <Section note={used.length ? COST_NOTE : "It hasn't run a turn."} testId="agent-usage">
      <SectionTitle>{title}</SectionTitle>
      {used.map((each) => (
        <Row key={each.kind}>
          <RowText title={KINDS[each.kind]} note={each.turns === 1 ? "1 turn" : `${each.turns} turns`} />
          <span className="text-sm text-ink2 tabular-nums">{dollars(each.cost)}</span>
        </Row>
      ))}
    </Section>
  );
}

/** A setting that is on or off, as a row whose words name it. A click anywhere on the row flips it. */
function Toggle({ title, note, value, onChange }: { title: string; note: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-3 py-3.5">
      <RowText title={title} note={note} />
      <Switch label={title} checked={value} onChange={onChange} />
    </label>
  );
}

/** What the agent works from: its instructions, what all the person's agents know, with `children` the facts among that, and its own memories. */
function MemoryTab({ agentId, about, failed, waiting, children }: { agentId: string; about?: About; failed?: string; waiting: ReactNode; children: ReactNode }) {
  return (
    <>
      <Section title="Instructions" note={failed} testId="agent-instructions">
        {about ? (
          <RowButton onClick={() => openPanel({ kind: "note", agentId, note: { kind: "instructions" } })} className="py-1" data-testid="open-instructions">
            <span className="line-clamp-4 min-w-0 flex-1 text-message whitespace-pre-line wrap-anywhere">{instructionsPreview(about.instructions) || "Nothing yet."}</span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-ink3" strokeWidth={2} />
          </RowButton>
        ) : (
          waiting
        )}
      </Section>

      <Section title="Shared memory" note={failed ?? "What all your agents know, from their next reply or job on. Only you change it."} testId="agent-shared-memory">
        {about ? <SharedMemory kept={about.shared_memory ?? ""} /> : waiting}
      </Section>

      {children}

      <Section title="Memory" note={failed ?? (about && (about.memories.length ? "Only this agent reads these." : "Nothing yet. It saves what it learns as you talk."))} testId="agent-memory">
        {waiting}
        {about?.memories.map((memory) => (
          <RowButton key={memory.name} onClick={() => openPanel({ kind: "note", agentId, note: { kind: "memory", name: memory.name } })} data-testid="memory">
            <NotebookText aria-hidden className="size-4.5 shrink-0 text-ink2" />
            <RowText title={memory.description || memory.name} lines={2} />
            <ChevronRight aria-hidden className="size-4 shrink-0 text-ink3" strokeWidth={2} />
          </RowButton>
        ))}
      </Section>
    </>
  );
}

function SharedMemory({ kept }: { kept: string }) {
  const [draft, setDraft] = useState({ text: kept, base: kept });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (draft.text === draft.base && draft.base !== kept) setDraft({ text: kept, base: kept });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const { text, base } = draft;
    setSaving(true);
    try {
      const saved = await saveSharedMemory(text, base);
      setDraft((now) => ({ text: now.text === text ? saved : now.text, base: saved }));
      setError(null);
    } catch (failure) {
      const current = failure instanceof ApiError ? failure.data.text : undefined;
      if (typeof current === "string") setDraft((now) => ({ ...now, base: current }));
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
    }
    setSaving(false);
  };
  const cancel = () => {
    setDraft({ text: kept, base: kept });
    setError(null);
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-2 pb-2">
      <textarea
        className="field-sizing-content min-h-[4lh] w-full resize-none border-b border-line bg-transparent pt-1.5 pb-3 text-message outline-none placeholder:text-ink3 focus:border-tint-ink"
        value={draft.text}
        onChange={(event) => {
          const text = event.target.value;
          setDraft((now) => ({ ...now, text }));
        }}
        maxLength={SHARED_MEMORY_CHARS}
        placeholder="I live in Melbourne. Call me Sam. Keep replies short."
        aria-label="Shared memory"
        data-testid="shared-memory-field"
      />
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      {draft.text.trim() !== kept ? (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={saving} onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" busy={saving} data-testid="save-shared-memory">
            Save
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** Instructions as plain words, as the phone shows their start: each line of the markdown on a line of its own, so a heading reads apart from what follows it. */
function instructionsPreview(instructions: string): string {
  return instructions.split("\n").map(plainText).filter(Boolean).join("\n");
}

/**
 * Work the person started from one of the agent's suggestions: what it is,
 * where it stands and when the agent offered it. A click opens the chat at
 * the suggestion, and Stop ends it while it waits its turn or runs.
 */
function WorkRow({ work }: { work: Message }) {
  const today = useToday();
  const Icon = { running: AudioLines, done: CircleCheck, failed: CircleAlert, queued: Clock3 }[work.status];
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    setStopping(true);
    answerAsk(work, false)
      .catch((failure) => problem("Couldn't stop it", failure))
      .finally(() => setStopping(false));
  };
  return (
    <div className="flex items-center" data-testid="work">
      <RowButton onClick={() => openChat(work.agent_id, work.id)} className="min-w-0 flex-1">
        <Icon aria-hidden className="size-5 shrink-0 text-ink2" />
        <RowText title={work.question?.what} note={`${WORK[work.status]} · ${listTime(work.created_at, today)}`} lines={2} />
      </RowButton>
      {work.status === "queued" || work.status === "running" ? (
        <Button size="sm" busy={stopping} onClick={stop} variant="ghost" className="text-tint-ink" data-testid="stop-work">
          Stop
        </Button>
      ) : null}
    </div>
  );
}
