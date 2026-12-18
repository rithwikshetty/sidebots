import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Share, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View, type TextInputInstance } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { CalendarCheck, CalendarClock, ChevronDown, ChevronsUpDown, Clock3, FolderInput, Mail, MailQuestionMark, Repeat2, Webhook } from "lucide-react-native";
import { WEEK, WEEKDAYS, type Job, type WebhookKey } from "@server/contract";
import { DAYS, ENDS, KINDS, ORDINALS, PAUSED_ARRIVALS_NOTE, TRIGGERS, WEBHOOK_WORDS, WEEKENDS, arrives, clock, draftChecks, jobChanges, jobDraft, localDate, pickTrigger, repeatUnits, schedulePreview, shiftWeekends, startChange, startMonth, toggleDay, zoneNote, type CustomDraft, type JobDraft, type RepeatChoice, type Trigger } from "@client/jobs";
import { MessageMenuView } from "../../modules/message-menu/src";
import { Choices } from "@/components/Choices";
import { FadingText } from "@/components/FadingText";
import { SectionTitle } from "@/components/Section";
import { SheetDone, SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { TextButton } from "@/components/TextButton";
import { confirmDeleteJob, confirmReplaceKey, problem } from "@/lib/alerts";
import { loadAbout, makeWebhookKey, runJob, saveJob, useAbout } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/** A time of day as a picker holds it: today at that time. */
const timeValue = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  const at = new Date();
  at.setHours(hours, minutes, 0, 0);
  return at;
};

/**
 * A job opened from chat or the agent's page, or a new one with no `job`: its
 * name, what the agent does on each run, when it runs and whether it runs.
 * Save sends what changed since the form opened, so a change made elsewhere
 * meanwhile stays, and leaves a schedule it still has as it was, so its next
 * run stays. A job saved with a new webhook shows its address and its key
 * before the sheet closes. Times of day are the computer's, in its time zone. A job that
 * is saved can also be run now, beside its schedule, or deleted.
 */
export default function JobSheet() {
  const { agent, job } = useLocalSearchParams<{ agent: string; job?: string }>();
  return job === undefined && agent ? <JobForm key={agent} agentId={agent} job={null} /> : <ExistingJob key={`${agent}/${job}`} agentId={agent} jobId={job} />;
}

function ExistingJob({ agentId, jobId }: { agentId: string; jobId?: string }) {
  const theme = useTheme();
  const job = useAbout(agentId)?.jobs.find((each) => each.id === jobId && each.agent_id === agentId);
  const [state, setState] = useState<"loading" | "failed" | "loaded">(agentId && jobId ? "loading" : "loaded");
  useEffect(() => {
    if (state !== "loading") return;
    loadAbout(agentId).then(() => setState("loaded"), () => setState("failed"));
  }, [agentId, state]);
  if (state === "loaded" && job) return <JobForm agentId={agentId} job={job} />;
  return (
    <>
      <SheetEdits />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.page, styles.message]}>
        <Text style={[styles.label, { color: theme.ink }]}>
          {state === "loading" ? "Loading job…" : state === "failed" ? "Couldn’t load this job." : "This job is no longer available."}
        </Text>
        {state === "failed" ? <TextButton label="Try again" onPress={() => setState("loading")} /> : null}
      </ScrollView>
    </>
  );
}

function JobForm({ agentId, job }: { agentId: string; job: Job | null }) {
  const theme = useTheme();
  const router = useRouter();
  const instructions = useRef<TextInputInstance>(null);
  const about = useAbout(agentId);
  const zone = about?.timezone;
  const [opened] = useState(job);
  const [draft, setDraft] = useState(() => jobDraft(job, Date.now(), zone));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hooked, setHooked] = useState<{ job: Job; made: WebhookKey | null } | null>(null);
  const change = (patch: Partial<JobDraft>) => setDraft((current) => ({ ...current, ...patch }));

  useEffect(() => {
    if (!about) loadAbout(agentId).catch(() => {});
  }, [about, agentId]);

  const preview = draft.kind === "custom" && !arrives(draft.trigger) ? schedulePreview(draft, opened, zone) : null;
  const note = draft.kind === "daily" || draft.kind === "custom" ? zoneNote(zone) : null;
  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      const saved = await saveJob(agentId, jobChanges(draft, opened), job?.id);
      if (saved.webhook_url !== null) return router.back();
      // Without a key yet, the webhook's own Make key asks for it again.
      const made = await makeWebhookKey(agentId, saved.id).catch(() => null);
      setHooked({ job: saved, made });
      setBusy(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  };
  const runNow = () => {
    if (!job || busy || job.last_run_status === "running") return;
    setBusy(true);
    runJob(agentId, job.id).then(
      () => router.back(),
      (failure) => {
        setBusy(false);
        problem("Couldn't run it", failure);
      },
    );
  };
  const remove = () => job && confirmDeleteJob(job, () => router.back());

  const running = job?.last_run_status === "running";
  const field = [styles.field, { color: theme.ink, borderBottomColor: theme.line }];
  const title = [styles.title, { color: theme.ink2 }];
  const action = draftChecks(draft) ? "Check" : "Run";
  if (hooked) {
    return (
      <>
        <Stack.Title>Connect the service</Stack.Title>
        <SheetDone />
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.page, styles.connect]}>
          <Text style={[styles.lead, { color: theme.ink }]}>
            <Text style={styles.strong}>{hooked.job.title}</Text> is saved. Give the service this address and key, and it can start the job.
          </Text>
          <WebhookSetup job={hooked.job} made={hooked.made} />
        </ScrollView>
      </>
    );
  }
  return (
    <>
      <Stack.Title>{job ? "Edit job" : "New job"}</Stack.Title>
      <SheetEdits busy={busy} canSave={!preview?.problem} onSave={() => void save()} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        <SectionTitle style={title}>Name</SectionTitle>
        <TextInput
          value={draft.title}
          onChangeText={(title) => change({ title })}
          placeholder="Morning brief"
          placeholderTextColor={theme.ink2}
          selectionColor={theme.tintInk}
          autoFocus={!job}
          returnKeyType="next"
          onSubmitEditing={() => instructions.current?.focus()}
          accessibilityLabel="Name"
          style={[field, styles.name]}
        />
        <SectionTitle style={title}>Instructions</SectionTitle>
        <TextInput
          ref={instructions}
          value={draft.what}
          onChangeText={(what) => change({ what })}
          placeholder="What should the agent do each time?"
          placeholderTextColor={theme.ink2}
          selectionColor={theme.tintInk}
          multiline
          scrollEnabled={false}
          accessibilityLabel="Instructions"
          style={[field, styles.instructions]}
        />
        <SectionTitle style={title}>Starts</SectionTitle>
        <TriggerMenu value={draft.trigger} onChange={(trigger) => change(pickTrigger(draft, trigger, opened))} />
        <TriggerFields draft={draft} change={change} />
        {draft.trigger !== "webhook" ? null : opened?.schedule.type === "webhook" ? (
          <WebhookSetup job={opened} />
        ) : (
          <Text style={[styles.note, { color: theme.ink2, marginTop: 6 }]}>{WEBHOOK_WORDS.unsaved}</Text>
        )}
        {arrives(draft.trigger) ? null : (
          <>
            <SectionTitle style={title}>Schedule</SectionTitle>
            <Choices options={draft.trigger === "schedule" ? KINDS : CHECKS} value={draft.kind} onChange={(kind) => change({ kind })} />
            {draft.kind === "custom" ? (
              <CustomRepeat custom={draft.custom} change={(patch) => change({ custom: { ...draft.custom, ...patch } })} />
            ) : draft.kind === "daily" ? (
              <>
                <View style={styles.row}>
                  <Clock3 size={18} color={theme.ink2} />
                  <Text style={[styles.label, { color: theme.ink }]}>{action} at</Text>
                  <DateTimePicker
                    value={timeValue(draft.time)}
                    mode="time"
                    display="compact"
                    accentColor={theme.tint}
                    onValueChange={(_, picked) => change({ time: clock(picked) })}
                  />
                </View>
                <Weekdays weekdays={draft.weekdays} onChange={(weekdays) => change({ weekdays })} />
              </>
            ) : draft.kind === "once" ? (
              <View style={styles.row}>
                <Clock3 size={18} color={theme.ink2} />
                <Text style={[styles.label, { color: theme.ink }]}>Run on</Text>
                <DateTimePicker value={new Date(draft.at)} mode="datetime" display="compact" minimumDate={new Date()} accentColor={theme.tint} onValueChange={(_, picked) => change({ at: picked.getTime() })} />
              </View>
            ) : (
              <View style={styles.row}>
                <Repeat2 size={18} color={theme.ink2} />
                <Text style={[styles.label, { color: theme.ink }]}>{action} every</Text>
                <NumberField label="Minutes" value={draft.minutes} onChange={(minutes) => change({ minutes })} />
                <Text style={[styles.unit, { color: theme.ink2 }]}>{draft.minutes === "1" ? "minute" : "minutes"}</Text>
              </View>
            )}
            {note ? <Text style={[styles.note, { color: theme.ink2 }]}>{note}</Text> : null}
            {preview ? (
              preview.problem ? <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>{preview.problem}</Text> : (
                <>
                  <SectionTitle style={title}>{preview.title}</SectionTitle>
                  <Text style={[styles.note, { color: theme.ink2 }]}>{preview.dates.join("\n") || "None remaining"}</Text>
                  {preview.remaining ? <Text style={[styles.note, { color: theme.ink2, marginTop: 6 }]}>{preview.remaining}</Text> : null}
                </>
              )
            ) : null}
          </>
        )}
        <View style={styles.row}>
          <Text style={[styles.label, { color: theme.ink }]}>Enabled</Text>
          <Switch value={draft.enabled} onValueChange={(enabled) => change({ enabled })} trackColor={{ true: theme.tint }} accessibilityLabel="Enabled" />
        </View>
        <Text style={[styles.note, { color: theme.ink2 }]}>
          {draft.enabled ? "Each run starts a separate session and posts the result in your chat." : arrives(draft.trigger) ? `A paused job stays saved but doesn’t run. ${PAUSED_ARRIVALS_NOTE}` : "A paused job stays saved but doesn’t run on schedule."}
        </Text>
        {error ? <FadingText accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>{error}</FadingText> : null}
        {job ? (
          <View style={styles.actions}>
            <Pressable onPress={runNow} disabled={busy || running} accessibilityRole="button" style={({ pressed }) => [styles.action, (pressed || busy || running) && styles.pressed]}>
              <Text style={[styles.label, { color: theme.tintInk }]}>{running ? "Running" : "Run now"}</Text>
            </Pressable>
            <Pressable onPress={remove} disabled={busy} accessibilityRole="button" style={({ pressed }) => [styles.action, (pressed || busy) && styles.pressed]}>
              <Text style={[styles.label, { color: theme.danger }]}>Delete job</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </>
  );
}

// How often a job can look for what starts it.
const { once: _, ...CHECKS } = KINDS;

const TRIGGER_ICONS = { schedule: [Clock3, "clock"], gmail: [Mail, "envelope"], unanswered: [MailQuestionMark, "envelope.badge"], meeting: [CalendarClock, "calendar.badge.clock"], ended: [CalendarCheck, "calendar"], folder: [FolderInput, "folder.badge.plus"], webhook: [Webhook, "link"] } as const;

/** What starts the job: its name and when that is, across the page, which opens the system's menu of the others. */
function TriggerMenu({ value, onChange }: { value: Trigger; onChange: (trigger: Trigger) => void }) {
  const theme = useTheme();
  const { name, when } = TRIGGERS[value];
  const [Icon] = TRIGGER_ICONS[value];
  return (
    <MessageMenuView
      opensOnTap
      label={`Starts, ${name}. ${when}`}
      actions={(Object.keys(TRIGGERS) as Trigger[]).map((id) => ({ id, title: TRIGGERS[id].name, subtitle: TRIGGERS[id].when, systemImage: TRIGGER_ICONS[id][1], checked: id === value }))}
      onAction={({ nativeEvent }) => onChange(nativeEvent.id as Trigger)}
    >
      <View style={[styles.trigger, { backgroundColor: theme.field }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Icon size={20} color={theme.tintInk} />
        <View style={styles.triggerWords}>
          <Text style={[styles.strong, { color: theme.ink }]}>{name}</Text>
          <Text style={[styles.note, { color: theme.ink2 }]}>{when}</Text>
        </View>
        <ChevronsUpDown size={16} color={theme.ink2} />
      </View>
    </MessageMenuView>
  );
}

/** What the picked trigger needs said: the search, the minutes or days, the folder or the filter, with what it does under it. */
function TriggerFields({ draft, change }: { draft: JobDraft; change: (patch: Partial<JobDraft>) => void }) {
  const theme = useTheme();
  const { note } = TRIGGERS[draft.trigger];
  const number = (words: string, label: string, value: string, unit: string, onChange: (value: string) => void) => (
    <View style={styles.row}>
      <Text style={[styles.label, { color: theme.ink }]}>{words}</Text>
      <NumberField label={label} value={value} onChange={onChange} />
      <Text style={[styles.unit, { color: theme.ink2 }]}>{value === "1" ? unit : `${unit}s`}</Text>
    </View>
  );
  const text = (label: string, value: string, placeholder: string, onChange: (value: string) => void) => (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={theme.ink2}
      selectionColor={theme.tintInk}
      autoCapitalize="none"
      autoCorrect={false}
      clearButtonMode="while-editing"
      accessibilityLabel={label}
      style={[styles.field, styles.condition, { color: theme.ink, borderBottomColor: theme.line }]}
    />
  );
  return (
    <>
      {draft.trigger === "gmail" ? text("Gmail search", draft.gmailQuery, "from:billing@example.com", (gmailQuery) => change({ gmailQuery }))
        : draft.trigger === "unanswered" ? number("No reply for", "Days without a reply", draft.unansweredDays, "day", (unansweredDays) => change({ unansweredDays }))
        : draft.trigger === "meeting" ? number("Before each meeting by", "Minutes before each meeting", draft.meetingMinutes, "minute", (meetingMinutes) => change({ meetingMinutes }))
        : draft.trigger === "ended" ? number("After each meeting by", "Minutes after each meeting", draft.endedMinutes, "minute", (endedMinutes) => change({ endedMinutes }))
        : draft.trigger === "folder" ? text("Folder on your computer", draft.folder, "~/Receipts", (folder) => change({ folder }))
        : draft.trigger === "webhook" ? text("Filter", draft.webhookFilter, "Every call", (webhookFilter) => change({ webhookFilter }))
        : null}
      {note ? <Text style={[styles.note, { color: theme.ink2, marginTop: 6 }]}>{note}</Text> : null}
    </>
  );
}

/** Text to hand to a service, whole and selectable, with a way to send it on or copy it from the system's share sheet. */
function Handed({ label, text }: { label: string; text: string }) {
  const theme = useTheme();
  return (
    <>
      <SectionTitle style={[styles.title, { color: theme.ink2 }]}>{label}</SectionTitle>
      <View style={[styles.handed, { backgroundColor: theme.field }]}>
        <Text selectable accessibilityLabel={`${label}, ${text}`} style={[styles.code, { color: theme.ink }]}>{text}</Text>
        <Pressable onPress={() => void Share.share({ message: text }).catch(() => undefined)} accessibilityRole="button" accessibilityLabel={`Share ${label.toLowerCase()}`} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Text style={[styles.unit, { color: theme.tintInk }]}>Share</Text>
        </Pressable>
      </View>
    </>
  );
}

/** A job's webhook, for the service that calls it: its address, and its key as it is made, which shows this one time. `made` is a key made as the job was saved. */
function WebhookSetup({ job, made = null }: { job: Job; made?: WebhookKey | null }) {
  const theme = useTheme();
  const [key, setKey] = useState(made);
  const [busy, setBusy] = useState(false);
  const address = key?.url ?? job.webhook_url;
  const make = () => {
    setBusy(true);
    makeWebhookKey(job.agent_id, job.id)
      .then(setKey, (failure) => problem("Couldn’t make a key", failure))
      .finally(() => setBusy(false));
  };
  return (
    <>
      {address ? <Handed label="Address" text={address} /> : <Text style={[styles.label, { color: theme.ink, marginTop: 12 }]}>{WEBHOOK_WORDS.noKey}</Text>}
      {key ? (
        <>
          <Handed label="Key" text={key.key} />
          <Text style={[styles.note, { color: theme.ink, marginTop: 6 }]}>{WEBHOOK_WORDS.once}</Text>
        </>
      ) : null}
      {address ? <Text style={[styles.note, { color: theme.ink2, marginTop: 6 }]}>{WEBHOOK_WORDS.sender}</Text> : null}
      {key ? null : (
        <Pressable onPress={() => (address ? confirmReplaceKey(make) : make())} disabled={busy} accessibilityRole="button" style={({ pressed }) => [styles.action, (pressed || busy) && styles.pressed]}>
          <Text style={[styles.label, { color: theme.tintInk }]}>{address ? "Replace key" : "Make key"}</Text>
        </Pressable>
      )}
    </>
  );
}

function Weekdays({ weekdays, onChange }: { weekdays: number[]; onChange: (days: number[]) => void }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  return (
    <View style={[styles.days, width < 352 && styles.narrowDays]} accessibilityRole="toolbar" accessibilityLabel="Days to run">
      {WEEK.map((day) => {
        const on = weekdays.includes(day);
        return (
          <Pressable
            key={day}
            onPress={() => onChange(toggleDay({ weekdays }, day))}
            accessibilityRole="button"
            accessibilityLabel={WEEKDAYS[day]}
            accessibilityState={{ selected: on }}
            style={({ pressed }) => [styles.day, pressed && styles.pressed]}
          >
            <View style={[styles.dayFill, on && { backgroundColor: theme.tint + (theme.dark ? "44" : "18") }]}>
              <Text style={[styles.dayText, { color: on ? theme.tintInk : theme.ink2 }]}>{WEEKDAYS[day]}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const theme = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={(text) => onChange(text.replace(/\D/g, ""))}
      keyboardType="number-pad"
      selectionColor={theme.tintInk}
      accessibilityLabel={label}
      style={[styles.minutes, { color: theme.ink, backgroundColor: theme.field }]}
    />
  );
}

function RepeatMenu<T extends string | number>({ label, options, value, onChange }: RepeatChoice<T>) {
  const theme = useTheme();
  const selected = options.find(([id]) => id === value)?.[1];
  return (
    <MessageMenuView
      opensOnTap
      label={`${label}, ${selected}`}
      actions={options.map(([id, title]) => ({ id: String(id), title, checked: id === value }))}
      onAction={({ nativeEvent }) => {
        const option = options.find(([id]) => String(id) === nativeEvent.id);
        if (option) onChange(option[0]);
      }}
    >
      <View style={styles.menu} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Text style={[styles.unit, { color: theme.tintInk }]}>{selected}</Text>
        <ChevronDown size={15} color={theme.tintInk} />
      </View>
    </MessageMenuView>
  );
}

function CustomRepeat({ custom, change }: { custom: CustomDraft; change: (patch: Partial<CustomDraft>) => void }) {
  const theme = useTheme();
  const label = [styles.label, { color: theme.ink }];
  return (
    <>
      <View style={styles.row}>
        <Text style={label}>Repeat every</Text>
        <NumberField label="Repeat interval" value={custom.interval} onChange={(interval) => change({ interval })} />
        <RepeatMenu label="Repeat unit" options={repeatUnits(custom.interval)} value={custom.unit} onChange={(unit) => change({ unit })} />
      </View>
      <View style={styles.row}>
        <Text style={label}>{custom.unit === "year" ? "Starts (sets the month)" : "Starts"}</Text>
        <DateTimePicker value={new Date(custom.start + "T12:00")} mode="date" display="compact" accentColor={theme.tint} onValueChange={(_, picked) => change(startChange(custom, localDate(picked)))} />
      </View>
      {custom.unit === "week" ? <Weekdays weekdays={custom.weekdays} onChange={(weekdays) => change({ weekdays })} /> : null}
      {custom.unit === "month" || custom.unit === "year" ? (
        <View style={styles.row}>
          <Text style={label}>On</Text>
          <RepeatMenu label="Day of month" options={ORDINALS} value={custom.ordinal} onChange={(ordinal) => change({ ordinal })} />
          {custom.ordinal === "date" ? (
            <NumberField label="Day number" value={custom.day} onChange={(day) => change({ day })} />
          ) : (
            <RepeatMenu label="Day" options={DAYS} value={custom.weekday} onChange={(weekday) => change({ weekday })} />
          )}
          {custom.unit === "year" && startMonth(custom) ? <Text style={[styles.unit, { color: theme.ink2 }]}>in {startMonth(custom)}</Text> : null}
        </View>
      ) : null}
      {shiftWeekends(custom) ? (
        <View style={styles.row}>
          <Text style={label}>On weekends</Text>
          <RepeatMenu label="On weekends" options={WEEKENDS} value={custom.weekend} onChange={(weekend) => change({ weekend })} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Text style={label}>Time</Text>
        <DateTimePicker value={timeValue(custom.time)} mode="time" display="compact" accentColor={theme.tint} onValueChange={(_, picked) => change({ time: clock(picked) })} />
      </View>
      <View style={styles.row}>
        <Text style={label}>Ends</Text>
        <RepeatMenu label="Ends" options={ENDS} value={custom.ends} onChange={(ends) => change({ ends })} />
        {custom.ends === "until" ? (
          <DateTimePicker value={new Date(custom.until + "T12:00")} mode="date" display="compact" minimumDate={new Date(custom.start + "T00:00")} accentColor={theme.tint} onValueChange={(_, picked) => change({ until: localDate(picked) })} />
        ) : custom.ends === "count" ? (
          <>
            <NumberField label="Scheduled runs" value={custom.count} onChange={(count) => change({ count })} />
            <Text style={[styles.unit, { color: theme.ink2 }]}>{custom.count === "1" ? "run" : "runs"}</Text>
          </>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 22, paddingBottom: 32 },
  message: { paddingTop: 22, gap: 24, alignItems: "flex-start" },
  title: { marginTop: 24, marginBottom: 6, paddingHorizontal: 0, fontSize: 15 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { fontSize: 22, lineHeight: 28, fontWeight: "600" },
  instructions: { minHeight: 88, textAlignVertical: "top" },
  condition: { marginTop: 8 },
  trigger: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 14, borderCurve: "continuous" },
  triggerWords: { flex: 1, gap: 1 },
  strong: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
  connect: { paddingTop: 20 },
  lead: { fontSize: 16, lineHeight: 23 },
  handed: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingVertical: 4, paddingHorizontal: 14, borderRadius: 14, borderCurve: "continuous" },
  code: { flex: 1, fontFamily: "Menlo", fontSize: 13, lineHeight: 19 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, rowGap: 6, paddingVertical: 12, minHeight: 54 },
  label: { flexGrow: 1, flexShrink: 1, fontSize: 16, lineHeight: 21 },
  days: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", paddingVertical: 6 },
  narrowDays: { marginHorizontal: -16 },
  day: { minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center" },
  dayFill: { minWidth: 40, minHeight: 40, paddingHorizontal: 4, borderRadius: 50, justifyContent: "center", alignItems: "center" },
  dayText: { fontSize: 14, fontWeight: "600" },
  minutes: { minWidth: 72, maxWidth: "100%", minHeight: 44, paddingVertical: 6, borderRadius: 10, borderCurve: "continuous", paddingHorizontal: 10, fontSize: 16, textAlign: "right" },
  unit: { fontSize: 16 },
  menu: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, minWidth: 44 },
  note: { fontSize: 14, lineHeight: 19 },
  error: { fontSize: 14, lineHeight: 19, marginTop: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", columnGap: 20, marginTop: 20 },
  action: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  pressed: { opacity: 0.5 },
});
