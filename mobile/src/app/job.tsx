import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View, type TextInputInstance } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { Clock3, Repeat2 } from "lucide-react-native";
import { WEEK, WEEKDAYS, type Job, type Schedule } from "@server/contract";
import { jobChanges, jobDraft, toggleDay, type JobDraft } from "@client/jobs";
import { BarButton } from "@/components/BarButton";
import { FadingText } from "@/components/FadingText";
import { SectionTabs, SectionTitle } from "@/components/Section";
import { confirmDeleteJob, problem } from "@/lib/alerts";
import { follow } from "@/lib/motion";
import { loadAbout, runJob, saveJob, useAbout } from "@/lib/state";
import { useTheme } from "@/lib/theme";

const KINDS: Record<Schedule["type"], string> = { daily: "At a time", once: "Once", every: "Interval" };

const two = (value: number) => String(value).padStart(2, "0");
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
 * Save keeps it, and leaves a schedule it still has as it was, so its next
 * run stays. A job that is saved can also be run now, beside its schedule,
 * or deleted.
 */
export default function JobSheet() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { agent, job } = useLocalSearchParams<{ agent: string; job?: string }>();
  return (
    <View style={[styles.sheet, { backgroundColor: theme.bg, paddingTop: 10, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {job === undefined && agent ? <JobForm key={agent} agentId={agent} job={null} /> : <ExistingJob key={`${agent}/${job}`} agentId={agent} jobId={job} />}
    </View>
  );
}

function ExistingJob({ agentId, jobId }: { agentId: string; jobId?: string }) {
  const theme = useTheme();
  const router = useRouter();
  const job = useAbout(agentId)?.jobs.find((each) => each.id === jobId && each.agent_id === agentId);
  const [state, setState] = useState<"loading" | "failed" | "loaded">(agentId && jobId ? "loading" : "loaded");
  const running = job?.last_run_status === "running";
  useEffect(() => {
    if (state !== "loading") return;
    loadAbout(agentId).then(() => setState("loaded"), () => setState("failed"));
  }, [agentId, state]);
  useEffect(() => {
    if (state === "loaded" && running) return follow(3_000, () => void loadAbout(agentId).catch(() => {}));
  }, [agentId, running, state]);
  if (state === "loaded" && job) return <JobForm agentId={agentId} job={job} />;
  return (
    <>
      <View style={styles.bar}>
        <BarButton label="Cancel" onPress={() => router.back()} />
      </View>
      <View style={styles.message}>
        <Text style={[styles.label, { color: theme.ink }]}>
          {state === "loading" ? "Loading job…" : state === "failed" ? "Couldn’t load this job." : "This job is no longer available."}
        </Text>
        {state === "failed" ? <BarButton label="Try again" onPress={() => setState("loading")} /> : null}
      </View>
    </>
  );
}

function JobForm({ agentId, job }: { agentId: string; job: Job | null }) {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const instructions = useRef<TextInputInstance>(null);
  const [draft, setDraft] = useState(() => jobDraft(job));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = (patch: Partial<JobDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      await saveJob(agentId, jobChanges(draft, job), job?.id);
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
  return (
    <>
      <View style={styles.bar}>
        <BarButton label="Cancel" disabled={busy} onPress={() => router.back()} />
        <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.barTitle, { color: theme.ink }]}>{job ? "Edit job" : "New job"}</Text>
        <BarButton label="Save" strong disabled={busy} onPress={() => void save()} />
      </View>
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 32 }]} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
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
        <SectionTabs options={KINDS} value={draft.kind} onChange={(kind) => change({ kind })} />
        {draft.kind === "daily" ? (
          <>
            <View style={styles.row}>
              <Clock3 size={18} color={theme.ink2} />
              <Text style={[styles.label, { color: theme.ink }]}>Run at</Text>
              <DateTimePicker
                value={timeValue(draft.time)}
                mode="time"
                display="compact"
                accentColor={theme.tint}
                onValueChange={(_, picked) => change({ time: `${two(picked.getHours())}:${two(picked.getMinutes())}` })}
              />
            </View>
            <View style={[styles.days, width < 352 && styles.narrowDays]} accessibilityRole="toolbar" accessibilityLabel="Days to run">
              {WEEK.map((day) => {
                const on = draft.weekdays.includes(day);
                return (
                  <Pressable
                    key={day}
                    onPress={() => change({ weekdays: toggleDay(draft, day) })}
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
            <Text style={[styles.label, { color: theme.ink }]}>Run every</Text>
            <TextInput
              value={draft.minutes}
              onChangeText={(minutes) => change({ minutes: minutes.replace(/\D/g, "") })}
              keyboardType="number-pad"
              selectionColor={theme.tintInk}
              accessibilityLabel="Minutes"
              style={[styles.minutes, { color: theme.ink, backgroundColor: theme.field }]}
            />
            <Text style={[styles.unit, { color: theme.ink2 }]}>{draft.minutes === "1" ? "minute" : "minutes"}</Text>
          </View>
        )}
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

const styles = StyleSheet.create({
  sheet: { flex: 1, width: "100%", maxWidth: 680, alignSelf: "center" },
  bar: { flexDirection: "row", gap: 12, alignItems: "center", justifyContent: "space-between", paddingHorizontal: 22, minHeight: 54, paddingTop: 4 },
  barTitle: { flexShrink: 1, fontSize: 17, fontWeight: "600" },
  message: { padding: 22, gap: 24, alignItems: "flex-start" },
  page: { paddingHorizontal: 22 },
  title: { marginTop: 24, marginBottom: 6, paddingHorizontal: 0, fontSize: 15 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { fontSize: 22, lineHeight: 28, fontWeight: "600" },
  instructions: { minHeight: 88, textAlignVertical: "top" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, rowGap: 6, paddingVertical: 12, minHeight: 54 },
  label: { flexGrow: 1, flexShrink: 1, fontSize: 16, lineHeight: 21 },
  days: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", paddingVertical: 6 },
  narrowDays: { marginHorizontal: -16 },
  day: { minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center" },
  dayFill: { minWidth: 40, minHeight: 40, paddingHorizontal: 4, borderRadius: 50, justifyContent: "center", alignItems: "center" },
  dayText: { fontSize: 14, fontWeight: "600" },
  minutes: { minWidth: 72, maxWidth: "100%", minHeight: 44, paddingVertical: 6, borderRadius: 10, borderCurve: "continuous", paddingHorizontal: 10, fontSize: 16, textAlign: "right" },
  unit: { fontSize: 16 },
  note: { fontSize: 14, lineHeight: 19 },
  error: { fontSize: 14, lineHeight: 19, marginTop: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", columnGap: 20, marginTop: 20 },
  action: { flexDirection: "row", alignItems: "center", minHeight: 44 },
  pressed: { opacity: 0.5 },
});
