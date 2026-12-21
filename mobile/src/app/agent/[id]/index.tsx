import { useCallback, useEffect, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { AudioLines, Check, ChevronRight, ChevronUp, CircleAlert, CircleCheck, CircleDashed, CirclePause, NotebookText, Pencil, Play, Square, Trash2 } from "lucide-react-native";
import { APPROVAL_MODES, JOB_RUN, USAGE_DAYS, scheduleWords, type About, type AgentWithLatest, type ApprovalMode, type Job, type Logo, type Message } from "@server/contract";
import { groupFacts } from "@client/commitments";
import { accessNote, startingAccess, withAccess } from "@client/connections";
import { agenda, conditionWords, nextWords, openWords } from "@client/jobs";
import { WORK } from "@client/suggestions";
import { listTime } from "@client/time";
import { COST_NOTE, KINDS, dollars, usedBy } from "@client/usage";
import { AvatarPicker } from "@/components/AvatarPicker";
import { AvatarView } from "@/components/AvatarView";
import { BrandLogo } from "@/components/BrandLogo";
import { Choices } from "@/components/Choices";
import { ColorPicker } from "@/components/ColorPicker";
import { FadingText } from "@/components/FadingText";
import { IconButton } from "@/components/IconButton";
import { ModelButton } from "@/components/ModelButton";
import { AddButton, Section, SectionTitle } from "@/components/Section";
import { SheetDone, SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { TextButton } from "@/components/TextButton";
import { confirmDelete, confirmDeleteJob, confirmFullAccess, problem } from "@/lib/alerts";
import { useToday } from "@/lib/layout";
import { HIDE, MOVE, POP_IN, SHOW } from "@/lib/motion";
import { openChat } from "@/lib/push";
import { answerAsk, changeAgent, loadAbout, loadConnections, loadFacts, loadUsage, runJob, saveJob, useAbout, useAgent, useChatColor, useConnections, useFacts, useOnline, useUsage, type AgentChanges } from "@/lib/state";
import { useTheme } from "@/lib/theme";

const TABS = { jobs: "Jobs", work: "Work", memory: "Memory", settings: "Settings" } as const;
type Tab = keyof typeof TABS;

export default function AgentPage() {
  const { id, tab } = useLocalSearchParams<{ id: string; tab?: string }>();
  const agent = useAgent(id);
  const selected = tab === "jobs" || tab === "work" || tab === "memory" ? tab : "settings";
  return agent ? <AgentAbout key={agent.id} agent={agent} tab={selected} /> : null;
}

function AgentAbout({ agent, tab }: { agent: AgentWithLatest; tab: Tab }) {
  const theme = useTheme();
  const router = useRouter();
  const select = (tab: Tab) => router.setParams({ tab });
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(agent.name);
  const [avatarId, setAvatarId] = useState(agent.avatar_id);
  const [color, setColor] = useState(agent.color ?? null);
  // The colour of the avatar being picked, which the chat takes when no colour of its own is picked.
  const shownAvatar = editing ? avatarId : agent.avatar_id;
  const avatarColor = useChatColor({ avatar_id: shownAvatar, color: null });
  const tint = color ?? avatarColor ?? theme.tint;

  const about = useAbout(agent.id);
  const refresh = useCallback(() => {
    loadAbout(agent.id).catch(() => setFailed(true));
  }, [agent.id]);
  useEffect(() => {
    refresh();
    loadUsage().catch(() => {});
    loadConnections().catch(() => {});
  }, [agent.id, refresh]);

  const change = (changes: AgentChanges) => void changeAgent(agent.id, changes).catch((failure) => problem("Couldn't change that", failure));
  const edit = () => {
    setName(agent.name);
    setAvatarId(agent.avatar_id);
    setColor(agent.color ?? null);
    setEditing(true);
  };
  const save = () => {
    const trimmed = name.trim();
    const changes: AgentChanges = {};
    if (trimmed !== agent.name) changes.name = trimmed;
    if (avatarId !== agent.avatar_id) changes.avatarId = avatarId;
    if (color !== (agent.color ?? null)) changes.color = color;
    if (Object.keys(changes).length) change(changes);
    Keyboard.dismiss();
    setEditing(false);
  };
  const cancel = () => {
    Keyboard.dismiss();
    setEditing(false);
  };

  return (
    <>
      <Stack.Title asChild>
        <View accessible accessibilityRole="header" style={styles.titled}>
          <AvatarView avatarId={agent.avatar_id} state="resting" size={28} />
          <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.titleName, { color: theme.ink }]}>{agent.name}</Text>
        </View>
      </Stack.Title>
      {editing ? <SheetEdits canSave={Boolean(name.trim())} onCancel={cancel} onSave={save} /> : <SheetDone />}
      <LayoutAnimationConfig skipEntering>
        <ScrollView key={editing ? "edit" : "page"} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
          {editing ? null : <Choices options={TABS} value={tab} onChange={select} />}
          {tab === "settings" || editing ? (
            <>
              <View style={styles.hero}>
                <Animated.View key={shownAvatar} entering={POP_IN} style={[editing && styles.halo, editing && { backgroundColor: tint + (theme.dark ? "38" : "16") }]}>
                  <AvatarView avatarId={shownAvatar} state="resting" size={editing ? 88 : 64} />
                </Animated.View>
                {editing ? (
                  <TextInput
                    value={name}
                    onChangeText={setName}
                    maxLength={24}
                    returnKeyType="done"
                    selectionColor={theme.tintInk}
                    placeholder="Name"
                    placeholderTextColor={theme.ink2}
                    accessibilityLabel="Name"
                    style={[styles.nameField, { color: theme.ink, backgroundColor: theme.field }]}
                  />
                ) : (
                  <>
                    <Text style={[styles.name, { color: theme.ink }]}>{agent.name}</Text>
                    <ModelButton agent={agent} />
                    {agent.muted || agent.hidden ? (
                      <FadingText style={[styles.caption, { color: theme.ink2 }]}>{[agent.muted && "Muted", agent.hidden && "Hidden"].filter(Boolean).join(" · ")}</FadingText>
                    ) : null}
                    <TextButton label="Edit" onPress={edit} />
                  </>
                )}
              </View>
              {editing ? (
                <>
                  <Section title="Avatar">
                    <AvatarPicker value={avatarId} onChange={setAvatarId} />
                  </Section>
                  <Section title="Chat colour">
                    <ColorPicker value={color} avatarColor={avatarColor} onChange={setColor} />
                  </Section>
                </>
              ) : <SettingsTab agent={agent} change={change} />}
            </>
          ) : !about ? (
            <Section note={failed ? "Couldn’t load this agent." : "Loading…"}>
              {failed ? <TextButton label="Try again" onPress={() => { setFailed(false); refresh(); }} /> : null}
            </Section>
          ) : tab === "jobs" ? (
            <JobsTab agentId={agent.id} jobs={about.jobs} />
          ) : tab === "work" ? (
            <WorkTab work={about.work} />
          ) : (
            <MemoryTab agentId={agent.id} about={about} />
          )}
        </ScrollView>
      </LayoutAnimationConfig>
    </>
  );
}

function SettingsTab({ agent, change }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void }) {
  const theme = useTheme();
  return (
    <>
      <UsedSection agentId={agent.id} />

      <Section>
        <Toggle title="Mute" note="Silence notifications from this agent" value={agent.muted} onChange={(muted) => change({ muted })} />
        <Toggle title="Hide" note={agent.muted ? "Keep off the list while muted" : "Remove from the list until the next reply"} value={agent.hidden} onChange={(hidden) => change({ hidden })} />
      </Section>

      <AccessSection agent={agent} change={change} />
      <ApprovalSection agent={agent} change={change} />

      <Section>
        <Pressable onPress={() => confirmDelete(agent)} accessibilityRole="button" style={styles.row}>
          <Text style={[styles.rowTitle, { color: theme.danger }]}>Delete agent</Text>
        </Pressable>
      </Section>
    </>
  );
}

function ApprovalSection({ agent, change }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void }) {
  const theme = useTheme();
  const current = agent.approval_mode ?? "auto";
  const select = (mode: ApprovalMode) => {
    if (mode === current) return;
    const apply = () => change({ approval_mode: mode });
    if (mode === "full") confirmFullAccess(agent, apply);
    else apply();
  };
  return (
    <>
      <Section title="Approvals">
        {(Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => {
          const { name, description } = APPROVAL_MODES[mode];
          const selected = mode === current;
          return (
            <Pressable key={mode} onPress={() => select(mode)} accessibilityRole="button" accessibilityState={{ selected }} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: theme.ink }]}>{name}</Text>
                <Text style={[styles.rowNote, { color: theme.ink2 }]}>{description}</Text>
              </View>
              {selected ? <Check size={18} strokeWidth={2.5} color={theme.tintInk} /> : null}
            </Pressable>
          );
        })}
      </Section>
      {agent.approvals?.length ? (
        <Section title="Remembered approvals" note="These apply only in Auto.">
          {agent.approvals.map(({ key, label }) => (
            <Animated.View key={key} entering={SHOW} exiting={HIDE} layout={MOVE} style={styles.row}>
              <Text style={[styles.rowText, styles.rowTitle, { color: theme.ink }]}>{label}</Text>
              <Pressable onPress={() => change({ revoke_approval: key })} accessibilityRole="button" accessibilityLabel={`Revoke ${label}`} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                <Text style={[styles.rowTitle, { color: theme.danger }]}>Revoke</Text>
              </Pressable>
            </Animated.View>
          ))}
        </Section>
      ) : null}
    </>
  );
}

/** The apps the agent may use: every one the person connects, or, with that off, those turned on in the rows that come in under it. */
function AccessSection({ agent, change }: { agent: AgentWithLatest; change: (changes: AgentChanges) => void }) {
  const connections = useConnections();
  if (!connections) return null;
  const allowed = agent.allowed_connections;
  return (
    <Animated.View entering={SHOW} layout={MOVE}>
      <Section title="App access">
        <Toggle
          title="All connected apps"
          note={allowed ? "Only the apps you turn on here" : "Every app you connect, now or later"}
          value={allowed === null}
          onChange={(all) => change({ allowed_connections: all ? null : startingAccess(connections) })}
        />
        {allowed === null ? null : connections.map((connected) => {
          const { connection, name, logo, available } = connected;
          const unavailable = available === false;
          return (
            <Animated.View key={connection} entering={SHOW} exiting={HIDE} layout={MOVE}>
              <Toggle
                logo={logo}
                title={name}
                note={accessNote(connected)}
                value={!unavailable && allowed.includes(connection)}
                disabled={unavailable}
                onChange={(on) => change({ allowed_connections: withAccess(allowed, connection, on) })}
              />
            </Animated.View>
          );
        })}
      </Section>
    </Animated.View>
  );
}

/** What the agent used in the last days, a kind of turn to a row: how many it ran and what they cost. It fades in once the computer has said. */
function UsedSection({ agentId }: { agentId: string }) {
  const theme = useTheme();
  const usage = useUsage();
  if (!usage) return null;
  const used = usedBy(usage, agentId);
  return (
    <Animated.View entering={SHOW} layout={MOVE}>
      <Section title={`Usage, last ${USAGE_DAYS} days`} note={used.length ? COST_NOTE : "It hasn't run a turn."}>
        {used.map((each) => (
          <Animated.View key={each.kind} entering={SHOW} exiting={HIDE} layout={MOVE}>
            <View style={styles.row}>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: theme.ink }]}>{KINDS[each.kind]}</Text>
                <FadingText style={[styles.rowNote, { color: theme.ink2 }]}>{each.turns === 1 ? "1 turn" : `${each.turns} turns`}</FadingText>
              </View>
              <FadingText style={[styles.rowTitle, { color: theme.ink2 }]}>{dollars(each.cost)}</FadingText>
            </View>
          </Animated.View>
        ))}
      </Section>
    </Animated.View>
  );
}

function WorkTab({ work }: { work: Message[] }) {
  const theme = useTheme();
  const today = useToday();
  const stopWork = (message: Message) => void answerAsk(message, false).catch((failure) => problem("Couldn't stop it", failure));
  return (
    <Section title="Work" note={work.length ? undefined : "Tasks you start from suggestions appear here."}>
      {work.map((message) => {
        const active = message.status === "queued" || message.status === "running";
        const Icon = active ? AudioLines : message.status === "failed" ? CircleAlert : CircleCheck;
        return (
          <Animated.View key={message.id} entering={SHOW} exiting={HIDE} layout={MOVE} style={styles.controls}>
            <Pressable onPress={() => openChat(message.agent_id, message.id)} accessibilityRole="button" accessibilityHint="Opens it in the chat" style={({ pressed }) => [styles.row, styles.details, pressed && styles.pressed]}>
              <Icon size={20} color={active ? theme.tintInk : message.status === "failed" ? theme.danger : theme.ok} />
              <View style={styles.rowText}>
                <Text numberOfLines={2} style={[styles.rowTitle, { color: theme.ink }]}>{message.question?.what}</Text>
                <FadingText style={[styles.rowNote, { color: theme.ink2 }]}>{`${WORK[message.status]} · ${listTime(message.created_at, today)}`}</FadingText>
              </View>
              {active ? null : <ChevronRight size={18} color={theme.ink2} />}
            </Pressable>
            {active ? (
              <IconButton icon={Square} label={`Stop ${message.question?.what ?? "work"}`} size={44} iconSize={16} color={theme.danger} onPress={() => stopWork(message)} />
            ) : null}
          </Animated.View>
        );
      })}
    </Section>
  );
}

/** What the agent works from: its instructions, what all the person's agents know, with the facts among that, and its own memories. */
function MemoryTab({ agentId, about }: { agentId: string; about: About }) {
  const theme = useTheme();
  const router = useRouter();
  const facts = useFacts();
  const online = useOnline();
  useEffect(() => {
    if (online) loadFacts().catch(() => undefined);
  }, [online]);
  return (
    <>
      <Section title="Instructions">
        <Pressable onPress={() => router.push({ pathname: "/agent/[id]/note", params: { id: agentId } })} accessibilityRole="button" style={styles.row}>
          <FadingText numberOfLines={4} style={[styles.rowText, styles.rowTitle, { color: theme.ink }]}>
            {about.instructions.trim() || "Nothing yet."}
          </FadingText>
          <ChevronRight size={18} color={theme.ink2} />
        </Pressable>
      </Section>

      <Section title="Shared memory" note="What all your agents know. Only you change it.">
        <Pressable onPress={() => router.push({ pathname: "/agent/[id]/shared-memory", params: { id: agentId } })} accessibilityRole="button" accessibilityLabel="Edit shared memory" style={styles.row}>
          <FadingText numberOfLines={4} style={[styles.rowText, styles.rowTitle, { color: about.shared_memory ? theme.ink : theme.ink2 }]}>
            {about.shared_memory || "Nothing yet. Tell all your agents something once."}
          </FadingText>
          <ChevronRight size={18} color={theme.ink2} />
        </Pressable>
      </Section>

      {facts ? (
        <Animated.View entering={SHOW} layout={MOVE}>
          <Section
            title="Facts"
            action={<AddButton label="New fact" onPress={() => router.push("/fact")} />}
            note={facts.length ? "All your agents know these, and add to them as you talk." : "Nothing yet. Your agents save what they learn about you here, for all of them to use."}>
            {groupFacts(facts).map((group) => (
              <Animated.View key={group.category} entering={SHOW} exiting={HIDE} layout={MOVE}>
                <SectionTitle style={[styles.group, { color: theme.ink2 }]}>{group.title}</SectionTitle>
                {group.items.map((fact) => (
                  <Animated.View key={fact.id} entering={SHOW} exiting={HIDE} layout={MOVE}>
                    <Pressable onPress={() => router.push({ pathname: "/fact", params: { id: fact.id } })} accessibilityRole="button" accessibilityHint="Edits this fact" style={({ pressed }) => [styles.row, styles.fact, pressed && styles.pressed]}>
                      <View style={styles.rowText}>
                        <Text style={[styles.rowNote, { color: theme.ink2 }]}>{fact.key}</Text>
                        <Text numberOfLines={4} style={[styles.rowTitle, { color: theme.ink }]}>{fact.value}</Text>
                      </View>
                      <ChevronRight size={18} color={theme.ink2} />
                    </Pressable>
                  </Animated.View>
                ))}
              </Animated.View>
            ))}
          </Section>
        </Animated.View>
      ) : null}

      <Section title="Memory" note={about.memories.length ? "Only this agent reads these." : "What this agent learns as you chat appears here."}>
        {about.memories.map((memory) => (
          <Animated.View key={memory.name} entering={SHOW} exiting={HIDE} layout={MOVE}>
            <Pressable onPress={() => router.push({ pathname: "/agent/[id]/note", params: { id: agentId, memory: memory.name } })} accessibilityRole="button" style={styles.row}>
              <NotebookText size={18} color={theme.ink2} />
              <Text numberOfLines={2} style={[styles.rowText, styles.rowTitle, { color: theme.ink }]}>
                {memory.description || memory.name}
              </Text>
              <ChevronRight size={18} color={theme.ink2} />
            </Pressable>
          </Animated.View>
        ))}
      </Section>
    </>
  );
}

function Toggle({ logo, title, note, value, disabled, onChange }: { logo?: Logo; title: string; note: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  const theme = useTheme();
  return (
    <View style={[styles.row, logo && styles.compact, disabled && { opacity: 0.6 }]}>
      {logo ? <BrandLogo logo={logo} size={24} /> : null}
      <View style={styles.rowText}>
        <Text style={[styles.rowTitle, { color: theme.ink }]}>{title}</Text>
        <FadingText style={[styles.rowNote, { color: theme.ink2 }]}>{note}</FadingText>
      </View>
      <Switch value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: theme.tint }} accessibilityLabel={title} />
    </View>
  );
}

function JobsTab({ agentId, jobs }: { agentId: string; jobs: Job[] }) {
  const theme = useTheme();
  const router = useRouter();
  const today = useToday();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (job: Job, action: "run" | "toggle") => {
    setBusy(true);
    try {
      if (action === "run") await runJob(agentId, job.id);
      else await saveJob(agentId, { enabled: !job.enabled }, job.id);
    } catch (failure) {
      problem(action === "run" ? "Couldn't run it" : job.enabled ? "Couldn't pause it" : "Couldn't resume it", failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <View style={styles.heading}>
        <SectionTitle style={styles.schedule}>Schedule</SectionTitle>
        <AddButton label="New job" onPress={() => router.push({ pathname: "/job", params: { agent: agentId } })} />
      </View>
      {!jobs.length ? <Text style={[styles.empty, { color: theme.ink2 }]}>Schedule a reminder or a regular check.</Text> : null}
      {agenda(jobs, today).map((group) => (
        <Animated.View key={group.title} layout={MOVE} entering={SHOW} exiting={HIDE}>
          <SectionTitle style={[styles.group, { color: theme.ink2 }]}>{group.title}</SectionTitle>
          {group.jobs.map((job, index) => (
            <Animated.View key={job.id} layout={MOVE}>
              <JobRow
                job={job}
                timed={group.timed}
                first={index === 0}
                last={index === group.jobs.length - 1}
                expanded={open === job.id}
                onPress={() => setOpen(open === job.id ? null : job.id)}
                disabled={busy}
                onRun={() => void act(job, "run")}
                onToggle={() => void act(job, "toggle")}
                onDelete={() => confirmDeleteJob(job, () => setOpen(null))}
              />
            </Animated.View>
          ))}
        </Animated.View>
      ))}
    </>
  );
}

function JobRow({ job, timed, first, last, expanded, onPress, disabled, onRun, onToggle, onDelete }: {
  job: Job;
  timed: boolean;
  first: boolean;
  last: boolean;
  expanded: boolean;
  onPress: () => void;
  disabled: boolean;
  onRun: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const { fontScale, width } = useWindowDimensions();
  const status = job.last_run_status;
  const running = status === "running";
  const failed = status === "failed";
  const schedule = scheduleWords(job.schedule);
  const cadence = job.schedule.type === "once" ? "Once" : schedule.split(" at ")[0];
  const note = failed && job.enabled ? job.last_run_error || JOB_RUN.failed : timed ? cadence : schedule;
  // What waits for the job shows beside its schedule once the row is open.
  const condition = conditionWords(job) ?? (expanded ? null : openWords(job));
  const time = timed && job.next_at !== null ? new Date(job.next_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : null;
  const stacked = fontScale > 1.35 || width / fontScale < 365;
  const timeWidth = stacked ? 0 : Math.ceil(46 * fontScale);
  const Icon = running ? AudioLines : !job.enabled ? CirclePause : failed ? CircleAlert : status === "succeeded" ? CircleCheck : CircleDashed;
  const Chevron = expanded ? ChevronUp : ChevronRight;
  const tone = running ? theme.tintInk : failed ? theme.danger : status === "succeeded" ? theme.ok : theme.ink2;
  return (
    <>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded }} style={({ pressed }) => [styles.job, pressed && styles.pressed]}>
        {time ? (
          <>
            {stacked ? null : <Text style={[styles.time, { width: timeWidth, color: theme.ink2 }]}>{time}</Text>}
            <View style={styles.track}>
              <View style={[styles.line, !first && { backgroundColor: theme.line }]} />
              <View style={[styles.ring, running && { backgroundColor: theme.tint + "22" }]}>
                <View style={[styles.dot, { backgroundColor: running ? theme.tintInk : theme.faint }]} />
              </View>
              <View style={[styles.line, !last && { backgroundColor: theme.line }]} />
            </View>
          </>
        ) : <Icon size={20} color={job.enabled || running ? tone : theme.ink2} />}
        <View style={[styles.rowText, styles.jobText]}>
          {time && stacked ? <Text style={[styles.time, { color: theme.ink2 }]}>{time}</Text> : null}
          <Text numberOfLines={expanded ? undefined : 2} style={[styles.rowTitle, styles.jobTitle, { color: theme.ink }]}>{job.title}</Text>
          <Text numberOfLines={expanded ? undefined : 2} style={[styles.rowNote, { color: failed && job.enabled ? theme.danger : theme.ink2 }]}>{note}</Text>
          {condition ? <Text numberOfLines={expanded ? undefined : 1} style={[styles.rowNote, { color: theme.ink2 }]}>{condition}</Text> : null}
          {running && stacked ? <Text style={[styles.rowNote, { color: theme.tintInk }]}>{JOB_RUN.running}</Text> : null}
        </View>
        {running && !stacked ? <Text style={[styles.rowNote, { color: theme.tintInk }]}>{JOB_RUN.running}</Text> : <Chevron size={16} color={theme.ink2} />}
      </Pressable>
      {expanded ? (
        <Animated.View entering={SHOW} style={[styles.jobInfo, time && { marginLeft: timeWidth + (stacked ? 0 : 12) + 8, borderLeftWidth: 1, borderLeftColor: last ? "transparent" : theme.line }]}>
          <Text style={[styles.instructions, { color: theme.ink }]}>{job.what}</Text>
          <Text style={[styles.rowNote, { color: theme.ink2 }]}>{schedule} · {nextWords(job)}</Text>
          {!running ? (
            <Text style={[styles.rowNote, { color: tone }]}>{JOB_RUN[status]}{failed && !job.enabled && job.last_run_error ? ` · ${job.last_run_error}` : ""}</Text>
          ) : null}
          <View style={styles.actions}>
            <Pressable disabled={disabled} accessibilityRole="button" onPress={() => router.push({ pathname: "/job", params: { agent: job.agent_id, job: job.id } })} style={({ pressed }) => [styles.action, (pressed || disabled) && styles.pressed]}>
              <Pencil size={14} color={theme.tintInk} />
              <Text style={[styles.link, { color: theme.tintInk }]}>Edit</Text>
            </Pressable>
            <Pressable disabled={disabled || running} accessibilityRole="button" onPress={onRun} style={({ pressed }) => [styles.action, (pressed || disabled || running) && styles.pressed]}>
              <Play size={14} color={theme.ink} />
              <Text style={[styles.link, { color: theme.ink }]}>Run now</Text>
            </Pressable>
            <Pressable disabled={disabled} accessibilityRole="button" onPress={onToggle} style={({ pressed }) => [styles.action, (pressed || disabled) && styles.pressed]}>
              <Text style={[styles.link, { color: theme.ink }]}>{job.enabled ? "Pause" : "Resume"}</Text>
            </Pressable>
            <IconButton icon={Trash2} size={44} hitSlop={0} iconSize={16} color={theme.danger} label={`Delete ${job.title}`} disabled={disabled} onPress={onDelete} />
          </View>
        </Animated.View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 22, paddingTop: 8, paddingBottom: 32 },
  titled: { flexDirection: "row", gap: 8, alignItems: "center" },
  titleName: { flexShrink: 1, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 },
  hero: { alignItems: "center", gap: 12, marginTop: 20, paddingBottom: 6 },
  halo: { width: 116, height: 116, borderRadius: 58, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 22, fontWeight: "600", letterSpacing: -0.45, textAlign: "center" },
  caption: { fontSize: 15 },
  nameField: { alignSelf: "stretch", minHeight: 50, paddingVertical: 10, borderRadius: 14, borderCurve: "continuous", paddingHorizontal: 16, fontSize: 22, fontWeight: "600", textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, minHeight: 50 },
  compact: { paddingVertical: 8 },
  fact: { paddingVertical: 10 },
  rowText: { flex: 1, gap: 3 },
  rowTitle: { fontSize: 16, lineHeight: 21 },
  rowNote: { fontSize: 14, lineHeight: 19 },
  controls: { flexDirection: "row", alignItems: "center" },
  details: { flex: 1 },
  heading: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 8, marginTop: 10, marginBottom: 4 },
  schedule: { fontSize: 28, fontWeight: "700", letterSpacing: -0.8, paddingHorizontal: 0 },
  empty: { fontSize: 16, marginTop: 12 },
  group: { fontSize: 15, fontWeight: "600", paddingHorizontal: 0, marginTop: 11, marginBottom: 2 },
  job: { flexDirection: "row", alignItems: "center", minHeight: 60, gap: 12 },
  jobText: { paddingVertical: 8 },
  jobTitle: { fontWeight: "600", letterSpacing: -0.15 },
  time: { fontSize: 15, fontWeight: "500", fontVariant: ["tabular-nums"] },
  track: { alignSelf: "stretch", alignItems: "center", width: 16 },
  line: { width: 1, flex: 1 },
  ring: { width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  jobInfo: { gap: 6, paddingTop: 6, paddingLeft: 18, paddingBottom: 12 },
  instructions: { fontSize: 15, lineHeight: 21 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8 },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44, maxWidth: "100%", gap: 5 },
  link: { fontSize: 15, fontWeight: "500", flexShrink: 1 },
  pressed: { opacity: 0.55 },
});
