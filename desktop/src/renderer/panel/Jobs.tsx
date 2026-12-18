import { useLayoutEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from "react";
import { AudioLines, CalendarCheck, CalendarClock, ChevronDown, ChevronRight, ChevronUp, ChevronsUpDown, CircleAlert, CircleCheck, CircleDashed, CirclePause, Clock3, FolderInput, Mail, MailQuestionMark, Pencil, Play, Plus, Repeat2, Trash2, Webhook } from "lucide-react";
import { JOB_RUN, WEEK, WEEKDAYS, plainText, scheduleWords, type Job, type WebhookKey } from "@server/contract.ts";
import { DAYS, ENDS, KINDS, ORDINALS, PAUSED_ARRIVALS_NOTE, TRIGGERS, WEBHOOK_WORDS, WEEKENDS, agenda, arrives, clock, conditionWords, draftChecks, jobChanges, jobDraft, localDate, nextWords, openWords, pickTrigger, repeatUnits, schedulePreview, shiftWeekends, startChange, startMonth, toggleDay, zoneNote, type CustomDraft, type JobDraft, type RepeatChoice, type Trigger } from "@client/jobs.ts";
import { confirmDeleteJob, confirmReplaceKey, problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { useActiveComputer } from "../lib/computers.ts";
import { makeWebhookKey, runJob, saveJob } from "../lib/store.ts";
import { useToday } from "../lib/window.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { CopyLine } from "../ui/CopyLine.tsx";
import { Input } from "../ui/Input.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Switch } from "../ui/Switch.tsx";
import { Choices, EditorBar, Section, SectionTitle } from "./Section.tsx";

type JobsProps = { jobs: Job[] | undefined; note?: string; children?: ReactNode; onEdit: (job: Job | "new") => void };

export function JobsSection({ jobs, note, children, onEdit }: JobsProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const today = useToday();
  return (
    <Section
      title="Schedule"
      action={
        <Button size="sm" variant="ghost" className="-mr-2 gap-1 px-2 text-tint-ink" onClick={() => onEdit("new")} data-testid="new-job">
          <Plus aria-hidden className="size-4" />
          New job
        </Button>
      }
      note={note ?? (jobs && !jobs.length ? "None. Make one here, or ask the agent to remind you of something or keep an eye on something." : undefined)}
      testId="agent-jobs"
    >
      {children}
      {agenda(jobs ?? [], today).map((group) => (
        <section key={group.title} aria-label={group.title} className="pt-3.5">
          <SectionTitle>{group.title}</SectionTitle>
          {group.jobs.map((job, index) => (
            <JobRow
              key={job.id}
              job={job}
              timed={group.timed}
              before={index > 0 && group.jobs[index - 1].id !== expanded}
              after={index < group.jobs.length - 1 && job.id !== expanded}
              expanded={job.id === expanded}
              onToggle={() => setExpanded(job.id === expanded ? null : job.id)}
              onEdit={() => onEdit(job)}
            />
          ))}
        </section>
      ))}
    </Section>
  );
}

type RowProps = { job: Job; timed: boolean; before: boolean; after: boolean; expanded: boolean; onToggle: () => void; onEdit: () => void };

function JobRow({ job, timed, before, after, expanded, onToggle, onEdit }: RowProps) {
  const row = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const status = job.last_run_status;
  const running = status === "running";
  const failed = status === "failed";
  const Icon = !job.enabled ? CirclePause : { failed: CircleAlert, running: AudioLines, succeeded: CircleCheck, never: CircleDashed }[status];
  const Chevron = expanded ? ChevronUp : ChevronRight;
  const schedule = scheduleWords(job.schedule);
  const cadence = job.schedule.type === "once" ? "Once" : schedule.split(" at ")[0];
  const error = failed ? job.last_run_error || JOB_RUN.failed : null;
  // What waits for the job shows beside its schedule once the row is open.
  const condition = conditionWords(job) ?? (expanded ? null : openWords(job));
  useLayoutEffect(() => {
    if (!expanded) return;
    if (document.activeElement === document.body) summary.current?.focus({ preventScroll: true });
    row.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  const act = async (action: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    await action().catch((failure) => problem(failed, failure));
    setBusy(false);
  };
  return (
    <div ref={row} data-testid="job">
      <button ref={summary} type="button" aria-expanded={expanded} onClick={onToggle} className="group flex w-full items-center gap-3 text-left">
        {timed && job.next_at !== null ? (
          <>
            <time className="w-10 shrink-0 font-medium text-ink2 tabular-nums" dateTime={new Date(job.next_at).toISOString()}>
              {clock(new Date(job.next_at))}
            </time>
            <span aria-hidden className="relative grid w-3 shrink-0 place-items-center self-stretch">
              {before ? <span className="absolute top-0 bottom-[calc(50%+8px)] w-px bg-line-strong" /> : null}
              <span className={cn("size-[7px] rounded-full", running ? "bg-tint-ink ring-4 ring-tint/15" : "bg-ink3")} />
              {after ? <span className="absolute top-[calc(50%+8px)] bottom-0 w-px bg-line-strong" /> : null}
            </span>
          </>
        ) : (
          <Icon aria-hidden className={cn("size-[17px] shrink-0 text-ink2", job.enabled && failed && "text-danger", running && "text-tint-ink", job.enabled && status === "succeeded" && "text-ok")} />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-3 wrap-anywhere">
          <span className={cn("text-base font-medium tracking-[-0.15px] group-hover:text-tint-ink", !expanded && "line-clamp-2")} data-testid="job-title">
            {job.title}
          </span>
          <span className={cn("text-xs text-ink2", error && job.enabled && "text-danger", !expanded && "line-clamp-2")}>
            {error && job.enabled ? error : timed ? cadence : schedule}
          </span>
          {condition ? <span className={cn("text-xs text-ink2", !expanded && "truncate")}>{condition}</span> : null}
        </span>
        {running ? <span className="text-xs font-medium text-tint-ink">{JOB_RUN.running}</span> : <Chevron aria-hidden className="size-4 shrink-0 text-ink2" />}
      </button>
      {expanded ? (
        <div className="flex flex-col gap-1 pt-1.5 pb-4 leading-5 wrap-anywhere text-ink2">
          <p data-selectable className="text-ink">{plainText(job.what)}</p>
          <p data-testid="job-when" className="text-xs">
            {schedule} · {nextWords(job)}
          </p>
          {running ? null : <p className={cn("text-xs", failed && "text-danger", status === "succeeded" && "text-ok")}>{JOB_RUN[status]}</p>}
          {error && !job.enabled ? <p className="text-xs text-danger">{error}</p> : null}
          <div className="-ml-1 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <Button size="sm" variant="ghost" className="px-1 text-tint-ink" onClick={onEdit} disabled={busy}>
              <Pencil aria-hidden className="size-3.5" /> Edit
            </Button>
            <Button size="sm" variant="ghost" className="px-1" disabled={running || busy} onClick={() => void act(() => runJob(job.agent_id, job.id), "Couldn't run it")}>
              <Play aria-hidden className="size-3.5" /> Run now
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="px-1"
              disabled={busy}
              onClick={() => void act(() => saveJob(job.agent_id, { enabled: !job.enabled }, job.id), job.enabled ? "Couldn't pause it" : "Couldn't turn it on")}
            >
              {job.enabled ? "Pause" : "Resume"}
            </Button>
            <IconButton icon={Trash2} size="sm" className="text-danger hover:text-danger" label="Delete" disabled={busy} onClick={() => void confirmDeleteJob(job)} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

const SCHEDULES = { ...KINDS, every: "Every interval" };
// How often a job can look for what starts it.
const { once: _, ...CHECKS } = SCHEDULES;

const TRIGGER_ICONS: Record<Trigger, ComponentType<{ className?: string; strokeWidth?: number }>> = { schedule: Clock3, gmail: Mail, unanswered: MailQuestionMark, meeting: CalendarClock, ended: CalendarCheck, folder: FolderInput, webhook: Webhook };

/** What starts the job: its name and when that is, on a field as wide as the form, which opens the list of the others. */
function TriggerMenu({ value, onChange }: { value: Trigger; onChange: (trigger: Trigger) => void }) {
  const { name, when } = TRIGGERS[value];
  const Icon = TRIGGER_ICONS[value];
  return (
    <Menu
      trigger={
        <button
          type="button"
          aria-label={`Starts, ${name}`}
          data-testid="job-trigger"
          className="my-1 flex w-full items-center gap-3 rounded-md bg-raised px-3 py-2 text-left shadow-control transition-colors hover:bg-[color-mix(in_srgb,var(--raised),var(--ink)_4%)] data-[popup-open]:bg-[color-mix(in_srgb,var(--raised),var(--ink)_8%)]"
        >
          <Icon aria-hidden className="size-4 shrink-0 text-tint-ink" strokeWidth={2} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-base font-medium">{name}</span>
            <span className="text-xs text-ink2">{when}</span>
          </span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-ink2" />
        </button>
      }
      entries={(Object.keys(TRIGGERS) as Trigger[]).map((id) => ({ label: TRIGGERS[id].name, note: TRIGGERS[id].when, icon: TRIGGER_ICONS[id], onSelect: () => onChange(id) }))}
    />
  );
}

/** What the picked trigger needs said: the search, the minutes or days, the folder or the filter, with what it does under it. Another computer's folder is typed, since the folder picker shows only this one's. */
function TriggerFields({ draft, change }: { draft: JobDraft; change: (patch: Partial<JobDraft>) => void }) {
  const computer = useActiveComputer();
  const { note } = TRIGGERS[draft.trigger];
  const line = "flex-1 border-b border-line bg-transparent pt-1.5 pb-3 outline-none placeholder:text-ink3 focus:border-tint-ink min-w-0";
  const number = (words: string, label: string, value: string, unit: string, onChange: (value: string) => void, testId: string) => (
    <div className="flex flex-wrap items-center gap-2 py-2 text-base">
      <span className="mr-auto">{words}</span>
      <Input type="number" min={1} step={1} value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} aria-describedby="job-trigger-note" className="w-20" data-testid={testId} />
      <span>{value === "1" ? unit : `${unit}s`}</span>
    </div>
  );
  const text = (label: string, value: string, placeholder: string, onChange: (value: string) => void, testId: string) => (
    <input className={line} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} spellCheck={false} aria-label={label} aria-describedby="job-trigger-note" data-testid={testId} />
  );
  const choose = () =>
    void window.desktop.chooseFolder().then(
      (folder) => folder && change({ folder }),
      (failure) => problem("Couldn't open the folders", failure),
    );
  return (
    <>
      {draft.trigger === "gmail" ? (
        <div className="flex">{text("Gmail search", draft.gmailQuery, "e.g. from:billing@example.com", (gmailQuery) => change({ gmailQuery }), "job-gmail-field")}</div>
      ) : draft.trigger === "unanswered" ? (
        number("No reply for", "Days without a reply", draft.unansweredDays, "day", (unansweredDays) => change({ unansweredDays }), "job-unanswered-days-field")
      ) : draft.trigger === "meeting" ? (
        number("Before each meeting by", "Minutes before each meeting", draft.meetingMinutes, "minute", (meetingMinutes) => change({ meetingMinutes }), "job-meeting-minutes-field")
      ) : draft.trigger === "ended" ? (
        number("After each meeting by", "Minutes after each meeting", draft.endedMinutes, "minute", (endedMinutes) => change({ endedMinutes }), "job-ended-minutes-field")
      ) : draft.trigger === "folder" ? (
        <div className="flex items-center gap-3">
          {text("Folder", draft.folder, "e.g. ~/Receipts", (folder) => change({ folder }), "job-folder-field")}
          {computer?.host ? null : <Button size="sm" onClick={choose}>Choose…</Button>}
        </div>
      ) : draft.trigger === "webhook" ? (
        <div className="flex">{text("Filter", draft.webhookFilter, "Every call", (webhookFilter) => change({ webhookFilter }), "job-filter-field")}</div>
      ) : null}
      {note ? (
        <p id="job-trigger-note" className="text-xs text-pretty text-ink2">
          {draft.trigger === "folder" && computer?.host ? `Type the folder's path on ${computer.machine}, where this job runs. ` : null}
          {note}
        </p>
      ) : null}
    </>
  );
}

/** A job's webhook, for the service that calls it: its address, and its key as it is made, which shows this one time. `made` is a key made as the job was saved. */
function WebhookSetup({ job, made = null }: { job: Job; made?: WebhookKey | null }) {
  const [key, setKey] = useState(made);
  const [busy, setBusy] = useState(false);
  const address = key?.url ?? job.webhook_url;
  const make = async () => {
    if (address && !(await confirmReplaceKey())) return;
    setBusy(true);
    await makeWebhookKey(job.agent_id, job.id).then(setKey, (failure) => problem("Couldn't make a key", failure));
    setBusy(false);
  };
  return (
    <div className="mt-2 flex flex-col gap-1.5" data-testid="webhook-setup">
      {address ? (
        <>
          <SectionTitle>Address</SectionTitle>
          <CopyLine text={address} what="the address" testId="webhook-address" />
        </>
      ) : (
        <p className="text-sm text-pretty">{WEBHOOK_WORDS.noKey}</p>
      )}
      {key ? (
        <>
          <div className="mt-2">
            <SectionTitle>Key</SectionTitle>
          </div>
          <CopyLine text={key.key} what="the key" testId="webhook-key" />
          <p role="status" className="text-xs font-medium text-pretty text-ink">{WEBHOOK_WORDS.once}</p>
        </>
      ) : null}
      {address ? <p className="text-xs text-pretty text-ink2">{WEBHOOK_WORDS.sender}</p> : null}
      {key ? null : (
        <Button size="sm" className="mt-1 self-start" busy={busy} onClick={() => void make()} data-testid="make-webhook-key">
          {address ? "Replace key" : "Make key"}
        </Button>
      )}
    </div>
  );
}

function Weekdays({ weekdays, onChange }: { weekdays: number[]; onChange: (days: number[]) => void }) {
  return (
    <div role="group" aria-label="Days to run" className="flex justify-between gap-1">
      {WEEK.map((day) => (
        <button
          key={day}
          type="button"
          aria-pressed={weekdays.includes(day)}
          onClick={() => onChange(toggleDay({ weekdays }, day))}
          className="size-9 rounded-full text-xs font-semibold text-ink2 transition-colors hover:bg-hover aria-pressed:bg-tint/12 aria-pressed:text-tint-ink"
        >
          {WEEKDAYS[day]}
        </button>
      ))}
    </div>
  );
}

function RepeatMenu<T extends string | number>({ label, options, value, onChange }: RepeatChoice<T>) {
  const selected = options.find(([id]) => id === value)?.[1];
  return (
    <Menu
      align="end"
      trigger={<Button className="rounded-md" aria-label={`${label}, ${selected}`}>{selected}<ChevronDown aria-hidden className="size-3.5 text-ink2" /></Button>}
      entries={options.map(([id, label]) => ({ label, onSelect: () => onChange(id) }))}
    />
  );
}

function CustomRepeat({ custom, change }: { custom: CustomDraft; change: (patch: Partial<CustomDraft>) => void }) {
  const row = "flex flex-wrap items-center gap-2 py-1 text-base";
  return (
    <>
      <div className={row}>
        <span className="mr-auto">Repeat every</span>
        <Input type="number" min={1} step={1} value={custom.interval} onChange={(event) => change({ interval: event.target.value })} aria-label="Repeat interval" className="w-16" />
        <RepeatMenu label="Repeat unit" options={repeatUnits(custom.interval)} value={custom.unit} onChange={(unit) => change({ unit })} />
      </div>
      <label className={row}>
        <span className="mr-auto">{custom.unit === "year" ? "Starts (sets the month)" : "Starts"}</span>
        <Input type="date" value={custom.start} onChange={(event) => change(startChange(custom, event.target.value))} className="w-40" />
      </label>
      {custom.unit === "week" ? <Weekdays weekdays={custom.weekdays} onChange={(weekdays) => change({ weekdays })} /> : null}
      {custom.unit === "month" || custom.unit === "year" ? (
        <div className={row}>
          <span className="mr-auto">On</span>
          <RepeatMenu label="Day of month" options={ORDINALS} value={custom.ordinal} onChange={(ordinal) => change({ ordinal })} />
          {custom.ordinal === "date" ? (
            <Input type="number" min={1} max={31} step={1} value={custom.day} onChange={(event) => change({ day: event.target.value })} aria-label="Day number" className="w-16" />
          ) : (
            <RepeatMenu label="Day" options={DAYS} value={custom.weekday} onChange={(weekday) => change({ weekday })} />
          )}
          {custom.unit === "year" && startMonth(custom) ? <span>in {startMonth(custom)}</span> : null}
        </div>
      ) : null}
      {shiftWeekends(custom) ? (
        <div className={row}>
          <span className="mr-auto">On weekends</span>
          <RepeatMenu label="On weekends" options={WEEKENDS} value={custom.weekend} onChange={(weekend) => change({ weekend })} />
        </div>
      ) : null}
      <label className={row}>
        <span className="mr-auto">Time</span>
        <Input type="time" value={custom.time} onChange={(event) => change({ time: event.target.value })} className="w-32" />
      </label>
      <div className={row}>
        <span className="mr-auto">Ends</span>
        <RepeatMenu label="Ends" options={ENDS} value={custom.ends} onChange={(ends) => change({ ends })} />
        {custom.ends === "until" ? (
          <Input type="date" min={custom.start} value={custom.until} onChange={(event) => change({ until: event.target.value })} aria-label="End date (inclusive)" className="w-40" />
        ) : custom.ends === "count" ? (
          <>
            <Input type="number" min={1} step={1} value={custom.count} onChange={(event) => change({ count: event.target.value })} aria-label="Scheduled runs" className="w-16" />
            <span>{custom.count === "1" ? "run" : "runs"}</span>
          </>
        ) : null}
      </div>
    </>
  );
}

/** What follows saving a job with a new webhook: the address and the key to give the service that calls it. */
function ConnectService({ job, made, onDone }: { job: Job; made: WebhookKey | null; onDone: () => void }) {
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => page.current?.focus(), []);
  return (
    <div ref={page} tabIndex={-1} onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && onDone()} className="flex min-h-0 flex-1 flex-col outline-none" data-testid="job-webhook">
      <EditorBar title="Connect the service" onClose={onDone} />
      <div className="mx-auto min-h-0 w-full max-w-[560px] flex-1 overflow-y-auto px-[22px] pt-4 pb-3">
        <p className="text-message text-pretty wrap-anywhere">
          <span className="font-medium">{job.title}</span> is saved. Give the service this address and key, and it can start the job.
        </p>
        <WebhookSetup job={job} made={made} />
      </div>
      <footer className="mx-auto w-full max-w-[560px] shrink-0 px-[22px] py-4">
        <Button variant="primary" onClick={onDone}>Done</Button>
      </footer>
    </div>
  );
}

/** A time as a date and time field holds it, by this computer's clock. */
export const localValue = (time: number) => {
  const at = new Date(time);
  return `${localDate(at)}T${clock(at)}`;
};

/**
 * A job's form: its name, what the agent does on each run, when it runs, and
 * whether it runs. `job` is the job as the form opened on it, and saving
 * sends what changed of it, so a change made elsewhere meanwhile stays, and
 * a schedule it still had the same is left as it was, so its next run stays.
 * A job saved with a new webhook stays to show its address and its key.
 * Times of day are the computer's, in `zone`.
 */
export function JobEditor({ agentId, job, zone, onDone }: { agentId: string; job: Job | null; zone?: string; onDone: () => void }) {
  const [draft, setDraft] = useState(() => jobDraft(job, Date.now(), zone));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [hooked, setHooked] = useState<{ job: Job; made: WebhookKey | null } | null>(null);
  const change = (patch: Partial<JobDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const preview = draft.kind === "custom" && !arrives(draft.trigger) ? schedulePreview(draft, job, zone) : null;
  const note = draft.kind === "daily" || draft.kind === "custom" ? zoneNote(zone) : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || preview?.problem) return;
    setSaving(true);
    try {
      const saved = await saveJob(agentId, jobChanges(draft, job), job?.id);
      if (saved.webhook_url !== null) return onDone();
      // Without a key yet, the webhook's own Make key asks for it again.
      const made = await makeWebhookKey(agentId, saved.id).catch(() => null);
      setHooked({ job: saved, made });
      setSaving(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setSaving(false);
    }
  }

  const field = "w-full border-b border-line bg-transparent pt-1.5 pb-3 outline-none placeholder:text-ink3 focus:border-tint-ink";
  const label = "text-xs font-semibold text-ink2";
  const action = draftChecks(draft) ? "Check" : "Run";
  if (hooked) return <ConnectService {...hooked} onDone={onDone} />;
  return (
    <form
      onSubmit={save}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        if (!saving) onDone();
      }}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="job-editor"
    >
      <EditorBar title={job ? "Edit job" : "New job"} onClose={onDone} disabled={saving} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5 px-[22px] pt-4 pb-3">
          <label className="flex flex-col gap-1.5">
            <span className={label}>Name</span>
            <input
              autoFocus
              className={cn(field, "text-xl font-semibold")}
              value={draft.title}
              onChange={(event) => change({ title: event.target.value })}
              placeholder="e.g. Morning brief"
              data-testid="job-title-field"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={label}>Instructions</span>
            <textarea
              className={cn(field, "field-sizing-content min-h-[6lh] resize-none text-message")}
              value={draft.what}
              onChange={(event) => change({ what: event.target.value })}
              placeholder="What should the agent do each time this runs?"
              data-testid="job-what-field"
            />
          </label>
          <div className="flex flex-col gap-1.5">
            <SectionTitle>Starts</SectionTitle>
            <TriggerMenu value={draft.trigger} onChange={(trigger) => change(pickTrigger(draft, trigger, job))} />
            <TriggerFields draft={draft} change={change} />
            {draft.trigger !== "webhook" ? null : job?.schedule.type === "webhook" ? <WebhookSetup job={job} /> : <p className="text-xs text-pretty text-ink2">{WEBHOOK_WORDS.unsaved}</p>}
          </div>
          {arrives(draft.trigger) ? null : (
            <div className="flex flex-col gap-1.5">
              <SectionTitle>Schedule</SectionTitle>
              <Choices label="Schedule" options={draft.trigger === "schedule" ? SCHEDULES : CHECKS} value={draft.kind} onChange={(kind) => change({ kind })} />
              {draft.kind === "custom" ? (
                <CustomRepeat custom={draft.custom} change={(patch) => change({ custom: { ...draft.custom, ...patch } })} />
              ) : (
                <div className="flex flex-wrap items-center gap-2 py-2 text-base">
                  {draft.kind === "every" ? (
                    <>
                      <Repeat2 aria-hidden className="size-4 text-ink2" />
                      <span className="mr-auto">{action} every</span>
                      <Input type="number" min={1} step={1} value={draft.minutes} onChange={(event) => change({ minutes: event.target.value })} aria-label="Minutes" className="w-20" data-testid="job-minutes-field" />
                      <span>{draft.minutes === "1" ? "minute" : "minutes"}</span>
                    </>
                  ) : (
                    <>
                      <Clock3 aria-hidden className="size-4 text-ink2" />
                      <span className="mr-auto">{draft.kind === "daily" ? `${action} at` : "Run on"}</span>
                      {draft.kind === "daily" ? (
                        <Input type="time" value={draft.time} onChange={(event) => change({ time: event.target.value })} aria-label="Time of day" className="w-32" data-testid="job-time-field" />
                      ) : (
                        <Input type="datetime-local" value={localValue(draft.at)} onChange={(event) => event.target.value && change({ at: new Date(event.target.value).getTime() })} aria-label="Date and time" className="w-56 max-w-full" data-testid="job-at-field" />
                      )}
                    </>
                  )}
                </div>
              )}
              {draft.kind === "daily" ? (
                <Weekdays weekdays={draft.weekdays} onChange={(weekdays) => change({ weekdays })} />
              ) : null}
              {note ? <p className="text-xs text-pretty text-ink2">{note}</p> : null}
              {preview ? (
                <div aria-live="polite" className="mt-1 text-xs leading-5 text-ink2 tabular-nums">
                  {preview.problem ? <p className="text-danger">{preview.problem}</p> : (
                    <>
                      <SectionTitle>{preview.title}</SectionTitle>
                      {preview.dates.length ? preview.dates.map((date) => <p key={date}>{date}</p>) : "None remaining"}
                      {preview.remaining ? <p className="mt-1 text-pretty">{preview.remaining}</p> : null}
                    </>
                  )}
                </div>
              ) : null}
            </div>
          )}
          <label className="flex items-center justify-between gap-4 py-2">
            <span className="flex flex-col gap-1">
              <span className="text-base font-medium">Enabled</span>
              <span className="text-xs text-ink2">A paused job stays saved but doesn't run.{arrives(draft.trigger) ? ` ${PAUSED_ARRIVALS_NOTE}` : ""}</span>
            </span>
            <Switch checked={draft.enabled} onChange={(enabled) => change({ enabled })} label="Enabled" />
          </label>
          <p className="text-xs text-pretty text-ink2">Each run starts a separate session and posts the result in your chat.</p>
        </div>
      </div>
      <footer className="mx-auto flex w-full max-w-[560px] shrink-0 flex-col gap-2 px-[22px] py-4">
        {error ? (
          <p role="alert" className="text-xs wrap-anywhere text-danger" data-testid="job-error">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" busy={saving} disabled={!!preview?.problem} data-testid="save-job">
            {job ? "Save job" : "Create job"}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onDone}>
            Cancel
          </Button>
        </div>
      </footer>
    </form>
  );
}
