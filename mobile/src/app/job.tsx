import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View, type TextInputInstance } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { CalendarClock, ChevronDown, Clock3, Repeat2 } from "lucide-react-native";
import { WEEK, WEEKDAYS, type Job } from "@server/contract";
import { CONDITIONS, DAYS, ENDS, GMAIL_SEARCH_NOTE, KINDS, MEETING_NOTE, ORDINALS, WEEKENDS, clock, draftChecks, jobChanges, jobDraft, localDate, repeatUnits, schedulePreview, shiftWeekends, startChange, startMonth, toggleDay, zoneNote, type CustomDraft, type JobDraft, type RepeatChoice } from "@client/jobs";
import { MessageMenuView } from "../../modules/message-menu/src";
import { Choices } from "@/components/Choices";
import { FadingText } from "@/components/FadingText";
import { SectionTitle } from "@/components/Section";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { TextButton } from "@/components/TextButton";
import { confirmDeleteJob, problem } from "@/lib/alerts";
import { loadAbout, runJob, saveJob, useAbout } from "@/lib/state";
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
 * run stays. Times of day are the computer's, in its time zone. A job that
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
  const change = (patch: Partial<JobDraft>) => setDraft((current) => ({ ...current, ...patch }));

  useEffect(() => {
    if (!about) loadAbout(agentId).catch(() => {});
  }, [about, agentId]);

  const preview = draft.kind === "custom" ? schedulePreview(draft, opened, zone) : null;
  const note = draft.kind === "daily" || draft.kind === "custom" ? zoneNote(zone) : null;
  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      await saveJob(agentId, jobChanges(draft, opened), job?.id);
      router.back();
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
        <SectionTitle style={title}>Schedule</SectionTitle>
        <Choices options={KINDS} value={draft.kind} onChange={(kind) => change({ kind })} />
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
        {draft.kind !== "once" ? (
          <>
            <SectionTitle style={title}>Condition</SectionTitle>
            <Choices options={CONDITIONS} value={draft.condition} onChange={(condition) => change({ condition })} />
            {draft.condition === "gmail" ? (
              <>
                <TextInput
                  value={draft.gmailQuery}
                  onChangeText={(gmailQuery) => change({ gmailQuery })}
                  placeholder="from:billing@example.com"
                  placeholderTextColor={theme.ink2}
                  selectionColor={theme.tintInk}
                  autoCapitalize="none"
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                  accessibilityLabel="Gmail search"
                  style={[field, styles.condition]}
                />
                <Text style={[styles.note, { color: theme.ink2, marginTop: 6 }]}>{GMAIL_SEARCH_NOTE}</Text>
              </>
            ) : draft.condition === "meeting" ? (
              <>
                <View style={styles.row}>
                  <CalendarClock size={18} color={theme.ink2} />
                  <Text style={[styles.label, { color: theme.ink }]}>Before each meeting by</Text>
                  <NumberField label="Minutes before each meeting" value={draft.meetingMinutes} onChange={(meetingMinutes) => change({ meetingMinutes })} />
                  <Text style={[styles.unit, { color: theme.ink2 }]}>{draft.meetingMinutes === "1" ? "minute" : "minutes"}</Text>
                </View>
                <Text style={[styles.note, { color: theme.ink2 }]}>{MEETING_NOTE}</Text>
              </>
            ) : null}
          </>
        ) : null}
        <View style={styles.row}>
          <Text style={[styles.label, { color: theme.ink }]}>Enabled</Text>
          <Switch value={draft.enabled} onValueChange={(enabled) => change({ enabled })} trackColor={{ true: theme.tint }} accessibilityLabel="Enabled" />
        </View>
        <Text style={[styles.note, { color: theme.ink2 }]}>
          {draft.enabled ? "Each run starts a separate session and posts the result in your chat." : "A paused job stays saved but doesn’t run on schedule."}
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
