import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BellOff, Circle, CircleAlert, CircleCheck, MessageCircleQuestion, Plus, Search, Settings, StickyNote, Sun, X, type LucideIcon } from "lucide-react-native";
import { asksPerson, avatarStateOf, type AgentWithLatest, type Commitment, type Fact, type Found, type SearchAll } from "@server/contract";
import { foundLine, preview } from "@client/messages";
import { listTime } from "@client/time";
import { needsYou, today } from "@client/today";
import { IconButton } from "@/components/IconButton";
import { AvatarView } from "@/components/AvatarView";
import { Choices } from "@/components/Choices";
import { Computer } from "@/components/Computer";
import { EdgeFade } from "@/components/EdgeFade";
import { FadingText } from "@/components/FadingText";
import { Turning } from "@/components/Turning";
import { confirmDelete, problem } from "@/lib/alerts";
import { UPDATE, type Behind } from "@/lib/api";
import { commitmentWords, todayLine } from "@/lib/commitments";
import { useWorkingLine } from "@/lib/lines";
import { HIDE, MOVE, POP_IN, POP_OUT, SHOW } from "@/lib/motion";
import { changeAgent, searchAll, useAgent, useAgents, useAvatars, useBehind, useCommitments, useOnline } from "@/lib/state";
import { useMinute, useSplit, useToday, useWindowControls } from "@/lib/layout";
import { openChat, openToday, useChatOnScreen } from "@/lib/push";
import { useTheme } from "@/lib/theme";
import { MessageMenuView, type MessageMenuAction } from "../../modules/message-menu/src";
import { ScrollWaitsForMenuSwipe } from "../../modules/side-menu-swipe/src";

const BAR = 50;
// The search field and an unread count keep their size, and their text fits it up to this text size.
const FIXED_MAX_SCALE = 1.3;
// How long the person rests from typing before the server is asked.
const SEARCH_DELAY_MS = 200;
const FILTERS = { all: "All", unread: "Unread", active: "Active" };

/** What the app says in place of the agents when the computer or the app is behind. */
const BEHIND_NOTE: Record<Behind, string> = {
  computer: "It's older than this app. Your agents show here again once it's updated.",
  app: "Sidebots on your computer is newer than this app. Your agents show here again once it's updated.",
};

/** A row of the list: an agent, or, in a search, a message found in that agent's chat, a commitment, a fact, or the title over a kind of result. */
type Row = { id: string } & ({ agent: AgentWithLatest; found?: Found } | { commitment: Commitment } | { fact: Fact } | { title: string });

const NOTHING: SearchAll = { messages: [], facts: [], commitments: [] };

/**
 * The person's agents: the side menu a window of one column keeps them in,
 * which is also its home screen while no chat is open, or in a split window
 * the column beside the chat. The agent whose chat is open is marked. At the top are the app's name and buttons for search
 * and a new agent, and under them Today, which is marked while no chat is
 * open and counts what waits on the person. Search puts a search field in their place, with the
 * keyboard up and a button to close it. A long press on an agent opens what
 * can be done to it: mute, hide and delete. Hidden agents wait under a line
 * at the list's end, which a tap opens. A person with no agents yet is
 * shown a New agent button. When the computer and the app speak different
 * versions of the contract, a line saying which to update takes the agents'
 * place. While the search field holds text, the list is what it matches, each
 * kind under its title: the agents by name, commitments, facts, and the
 * messages from every chat. Rows
 * slide to their new places as agents move up the list, and fade in and out
 * as they come and go. At the foot is the computer the device has paired
 * with, which opens Settings.
 */
export function AgentList() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const agents = useAgents();
  const online = useOnline();
  const behind = useBehind();
  // The avatars come with the computer's first answer, so until then the phone can't tell whether there are no agents.
  const loaded = useAvatars().length > 0;
  const empty = loaded && agents.length === 0;
  const controls = useWindowControls();
  const split = useSplit();
  const [searching, setSearching] = useState(false);
  const [typed, setTyped] = useState("");
  const search = typed.trim();
  const found = useFound(search);
  const { messages, facts, commitments } = found ?? NOTHING;
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  const [showHidden, setShowHidden] = useState(false);
  // The agent whose chat is open.
  const open = useChatOnScreen();

  const visible = agents.filter((agent) => !agent.hidden);
  const filtering = !searching && !behind && !empty && (visible.length > 1 || filter !== "all");
  const selected = filtering ? filter : "all";
  const rows: Row[] = behind
    ? []
    : search
      ? [
          ...titled("Agents", agents.filter((agent) => agent.name.toLowerCase().includes(search.toLowerCase())).map((agent) => ({ id: agent.id, agent }))),
          ...titled("Commitments", commitments.map((commitment) => ({ id: `commitment-${commitment.id}`, commitment }))),
          ...titled("Facts", facts.map((fact) => ({ id: `fact-${fact.id}`, fact }))),
          ...titled(
            "Messages",
            messages.flatMap((message) => {
              const agent = agents.find((item) => item.id === message.agent_id);
              return agent ? [{ id: message.id, agent, found: message }] : [];
            }),
          ),
        ]
      : visible
          .filter((agent) => selected === "all" || (selected === "unread" ? agent.unread > 0 : online && avatarStateOf(agent) === "working"))
          .map((agent) => ({ id: agent.id, agent }));
  const hidden = search || behind || selected !== "all" ? [] : agents.filter((agent) => agent.hidden);
  const agentRow = (agent: AgentWithLatest) => (
    <Animated.View key={agent.id} entering={SHOW} exiting={HIDE}>
      <AgentActions agent={agent}>
        <AgentRow agent={agent} search={search} online={online} marked={agent.id === open ? theme.field : undefined} onPress={() => openChat(agent.id)} />
      </AgentActions>
    </Animated.View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: theme.bg }]}>
      {/* The rows the list opens with show as they are; ones that come later fade in. */}
      <LayoutAnimationConfig skipEntering>
        <Animated.FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          itemLayoutAnimation={MOVE}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + BAR + 4, paddingBottom: 16 }}
          // A drag lowers the keyboard, and a tap on a row opens it with the keyboard still up.
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          // In the side menu, a swipe across closes it, and the list's scroll waits for that swipe to judge each drag.
          ListHeaderComponent={
            <>
              {split ? null : <ScrollWaitsForMenuSwipe />}
              {searching || behind || empty ? null : <TodayRow agents={agents} marked={open === null ? theme.field : undefined} />}
              {filtering ? (
                <View style={styles.filters}>
                  <Choices options={FILTERS} value={filter} onChange={setFilter} />
                </View>
              ) : null}
            </>
          }
          ListEmptyComponent={
            behind ? (
              <Notice title={UPDATE[behind]} note={BEHIND_NOTE[behind]} />
            ) : search && found ? (
              <FadingText style={[styles.empty, { color: theme.ink2 }]}>No results</FadingText>
            ) : empty ? (
              <Notice title="Your first agent" note="Pick a name and an avatar, then tell your agent what to do.">
                <Pressable onPress={() => router.push("/new-agent")} accessibilityRole="button" style={({ pressed }) => [styles.create, { backgroundColor: theme.tint, opacity: pressed ? 0.7 : 1 }]}>
                  <Plus size={18} color={theme.onTint} />
                  <Text style={[styles.createText, { color: theme.onTint }]}>New agent</Text>
                </Pressable>
              </Notice>
            ) : selected !== "all" ? (
              <FadingText style={[styles.empty, { color: theme.ink2 }]}>
                {selected === "unread" ? "No unread chats" : online ? "No agents working right now" : "Connect to your computer to see active agents."}
              </FadingText>
            ) : undefined
          }
          ListFooterComponent={
            hidden.length ? (
              <>
                <Pressable
                  onPress={() => setShowHidden((shown) => !shown)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: showHidden }}
                  style={styles.hidden}>
                  <Text style={[styles.hiddenText, { color: theme.ink2 }]}>Hidden · {hidden.length}</Text>
                  <Turning open={showHidden} />
                </Pressable>
                {showHidden ? hidden.map(agentRow) : null}
              </>
            ) : undefined
          }
          renderItem={({ item }) =>
            "agent" in item && !item.found ? (
              agentRow(item.agent)
            ) : (
              <Animated.View entering={SHOW} exiting={HIDE}>
                {"agent" in item ? (
                  <AgentRow agent={item.agent} found={item.found} search={search} online={online} onPress={() => openChat(item.agent.id, item.found?.id)} />
                ) : "commitment" in item ? (
                  <CommitmentRow commitment={item.commitment} onPress={() => router.push({ pathname: "/commitment", params: { id: item.commitment.id } })} />
                ) : "fact" in item ? (
                  <PlainRow icon={StickyNote} title={item.fact.key} line={item.fact.value} onPress={() => router.push({ pathname: "/fact", params: { id: item.fact.id } })} />
                ) : (
                  <Text accessibilityRole="header" style={[styles.kind, { color: theme.ink2 }]}>{item.title}</Text>
                )}
              </Animated.View>
            )
          }
        />
      </LayoutAnimationConfig>
      <EdgeFade edge="top" height={insets.top + BAR + 16} solid={insets.top + BAR} />
      {searching ? (
        <Animated.View key="search" entering={SHOW} exiting={HIDE} style={[styles.bar, { top: insets.top, marginLeft: controls }]}>
          <View style={[styles.search, { backgroundColor: theme.field }]}>
            <Search size={18} strokeWidth={2.25} color={theme.ink2} />
            <TextInput
              autoFocus
              value={typed}
              onChangeText={setTyped}
              placeholder="Search"
              placeholderTextColor={theme.ink2}
              selectionColor={theme.tintInk}
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="while-editing"
              maxFontSizeMultiplier={FIXED_MAX_SCALE}
              style={[styles.searchText, { color: theme.ink }]}
            />
          </View>
          <IconButton
            size={44}
            icon={X}
            label="Close search"
            onPress={() => {
              setTyped("");
              setSearching(false);
            }}
          />
        </Animated.View>
      ) : (
        <Animated.View key="buttons" entering={SHOW} exiting={HIDE} pointerEvents="box-none" style={[styles.bar, { top: insets.top, marginLeft: controls }]}>
          <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={FIXED_MAX_SCALE} style={[styles.wordmark, { color: theme.ink }]}>
            Sidebots
          </Text>
          <View style={styles.barEnd}>
            {behind || empty ? null : <IconButton size={44} iconSize={22} icon={Search} label="Search" onPress={() => setSearching(true)} />}
            {behind ? null : <IconButton size={44} iconSize={22} icon={Plus} label="New agent" onPress={() => router.push("/new-agent")} />}
          </View>
        </Animated.View>
      )}
      <Pressable
        onPress={() => router.push("/settings")}
        accessibilityRole="button"
        accessibilityHint="Opens Settings"
        style={({ pressed }) => [styles.computer, { paddingBottom: Math.max(insets.bottom, 12), backgroundColor: pressed ? theme.line : "transparent" }]}>
        <Computer />
        <Settings size={21} strokeWidth={2} color={theme.ink} />
      </Pressable>
    </View>
  );
}

function TodayRow({ agents, marked }: { agents: AgentWithLatest[]; marked?: string }) {
  const theme = useTheme();
  const sections = today(agents, useToday());
  const needs = needsYou(sections);
  const line = todayLine(sections, useCommitments() ?? [], useMinute());
  return (
    <Pressable
      onPress={openToday}
      accessibilityRole="button"
      accessibilityLabel={`Today, ${line}`}
      accessibilityState={{ selected: marked !== undefined }}
      style={({ pressed }) => [styles.row, { backgroundColor: marked ?? (pressed ? theme.line : "transparent") }]}>
      <View style={[styles.portrait, styles.today, { backgroundColor: theme.field }]}>
        <Sun size={24} strokeWidth={2} color={theme.ink} />
      </View>
      <View style={[styles.body, styles.todayBody]}>
        <Text style={[styles.name, { color: theme.ink }]}>Today</Text>
        <View style={styles.bottom}>
          <FadingText numberOfLines={1} style={[styles.preview, { color: needs ? theme.ink : theme.ink2 }]}>
            {line}
          </FadingText>
          {needs ? (
            <Animated.View entering={POP_IN} exiting={POP_OUT} style={[styles.count, { backgroundColor: theme.tint }]}>
              <Text maxFontSizeMultiplier={FIXED_MAX_SCALE} style={[styles.countText, { color: theme.onTint }]}>{needs > 99 ? "99+" : needs}</Text>
            </Animated.View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

/** A few words in the middle of the screen where the agents would be. */
function Notice({ title, note, children }: { title: string; note: string; children?: ReactNode }) {
  const theme = useTheme();
  return (
    <Animated.View entering={SHOW} exiting={HIDE} style={styles.notice}>
      <Text style={[styles.noticeTitle, { color: theme.ink }]}>{title}</Text>
      <Text style={[styles.noticeNote, { color: theme.ink2 }]}>{note}</Text>
      {children}
    </Animated.View>
  );
}

/** Results of a search under the title of their kind, or nothing when there are none. */
const titled = (title: string, rows: Row[]): Row[] => (rows.length ? [{ id: title, title }, ...rows] : []);

function CommitmentRow({ commitment, onPress }: { commitment: Commitment; onPress: () => void }) {
  const { who, when } = commitmentWords(commitment, useMinute());
  return <PlainRow icon={commitment.status === "done" ? CircleCheck : Circle} title={commitment.title} line={[who, when].filter(Boolean).join(" · ") || "No due date"} onPress={onPress} />;
}

/** A commitment or a fact as a result: its icon where an agent has its avatar, what it is, and a line about it. */
function PlainRow({ icon: Icon, title, line, onPress }: { icon: LucideIcon; title: string; line: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.line : "transparent" }]}>
      <View style={styles.portrait}>
        <Icon size={24} strokeWidth={2} color={theme.ink2} />
      </View>
      <View style={[styles.body, styles.plainBody]}>
        <Text numberOfLines={2} style={[styles.name, { color: theme.ink }]}>{title}</Text>
        <Text numberOfLines={2} style={[styles.plainLine, { color: theme.ink2 }]}>{line}</Text>
      </View>
    </Pressable>
  );
}

/** The messages, commitments and facts that contain `text`. Null until the server has answered. */
function useFound(text: string): SearchAll | null {
  const [found, setFound] = useState<{ text: string; all: SearchAll } | null>(null);
  useEffect(() => {
    if (!text) return;
    let current = true;
    const keep = (all: SearchAll) => current && setFound({ text, all });
    const timer = setTimeout(() => searchAll(text).then(keep, () => keep(NOTHING)), SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text]);
  return found?.text === text ? found.all : null;
}

/**
 * Wraps an agent's row so that a long press opens what can be done to it:
 * mute, hide and delete. Mute stops its notifications. Hide takes it off the
 * list until it next has something to say. Delete asks first.
 */
function AgentActions({ agent, children }: { agent: AgentWithLatest; children: ReactNode }) {
  const actions: MessageMenuAction[] = [
    { id: "mute", title: agent.muted ? "Unmute" : "Mute", systemImage: agent.muted ? "bell" : "bell.slash", group: "keeps" },
    { id: "hide", title: agent.hidden ? "Unhide" : "Hide", systemImage: agent.hidden ? "eye" : "eye.slash", group: "keeps" },
    { id: "delete", title: "Delete agent", systemImage: "trash", destructive: true, group: "removes" },
  ];
  const act = (id: string) => {
    if (id === "delete") return confirmDelete(agent);
    void changeAgent(agent.id, id === "mute" ? { muted: !agent.muted } : { hidden: !agent.hidden }).catch((failure) => problem("Couldn't change that", failure));
  };
  return (
    <MessageMenuView actions={actions} onAction={({ nativeEvent }) => act(nativeEvent.id)}>
      {children}
    </MessageMenuView>
  );
}

/** An agent as a row of the list. With `found`, the row shows that message from its chat in place of the latest one. The row of the chat that is open is filled with `marked`, as a row is while a finger is on it. */
export function AgentRow({ agent, found, search, online, marked, onPress }: { agent: AgentWithLatest; found?: Found; search: string; online: boolean; marked?: string; onPress: () => void }) {
  const theme = useTheme();
  const avatarState = found ? "resting" : avatarStateOf(agent);
  const latest = agent.latest;
  const needsAnswer = !found && latest && asksPerson(agent.id, [latest]);
  const AlertIcon = needsAnswer ? MessageCircleQuestion : avatarState === "failed" ? CircleAlert : null;
  const waitingOn = useAgent(agent.waiting_on ?? "");
  const working = online && avatarState === "working" && !needsAnswer && !waitingOn;
  const line = useWorkingLine(working);
  let summary = "Start a conversation";
  if (found) summary = foundLine(found, search);
  else if (needsAnswer) summary = `Needs your answer: ${preview(latest)}`;
  else if (working) summary = line;
  else if (online && waitingOn) summary = `Waiting on ${waitingOn.name}`;
  else if (latest) summary = (latest.sender === "person" ? "You: " : "") + preview(latest);
  const unread = !found && agent.unread > 0;
  const today = useToday();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: marked !== undefined }}
      style={({ pressed }) => [styles.row, { backgroundColor: marked ?? (pressed ? theme.line : "transparent") }]}>
      <View style={styles.portrait}>
        <AvatarView avatarId={agent.avatar_id} state={online ? avatarState : "resting"} size={48} dimmed={!online} />
        {AlertIcon ? (
          <View style={[styles.alert, { backgroundColor: theme.bg }]}>
            <AlertIcon size={18} strokeWidth={2.4} color={needsAnswer ? theme.tintInk : theme.danger} accessibilityLabel={needsAnswer ? "Needs your answer" : "Failed"} />
          </View>
        ) : null}
      </View>
      <View style={styles.body}>
        <View style={styles.top}>
          <View style={styles.title}>
            <Text style={[styles.name, { color: theme.ink }, unread && styles.unread]} numberOfLines={1}>
              {agent.name}
            </Text>
            {agent.muted ? (
              <Animated.View entering={SHOW} exiting={HIDE}>
                <BellOff size={13} strokeWidth={2.25} color={theme.ink2} accessibilityLabel="Muted" />
              </Animated.View>
            ) : null}
          </View>
          <Text numberOfLines={1} maxFontSizeMultiplier={FIXED_MAX_SCALE} style={[styles.time, { color: unread && !agent.muted ? theme.tintInk : theme.ink2 }]}>{listTime((found ?? agent.latest)?.created_at ?? agent.created_at, today)}</Text>
        </View>
        <View style={styles.bottom}>
          {/* The line crossfades as a new message comes or the working line changes. */}
          <FadingText style={[styles.preview, { color: working ? theme.tintInk : unread ? theme.ink : theme.ink2 }]} numberOfLines={found || needsAnswer ? 2 : 1}>
            {summary}
          </FadingText>
          {unread ? (
            <Animated.View
              entering={POP_IN}
              exiting={POP_OUT}
              style={[styles.count, { backgroundColor: agent.muted ? theme.ink2 : theme.tint }]}
              accessibilityLabel={`${agent.unread} unread`}>
              <Text maxFontSizeMultiplier={FIXED_MAX_SCALE} style={[styles.countText, { color: theme.onTint }]}>{agent.unread > 99 ? "99+" : agent.unread}</Text>
            </Animated.View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { position: "absolute", left: 20, right: 10, height: BAR, zIndex: 2, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  wordmark: { flexShrink: 1, fontSize: 28, fontWeight: "600", letterSpacing: -0.8 },
  barEnd: { flexDirection: "row" },
  search: { flex: 1, height: 44, borderRadius: 14, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 8 },
  searchText: { flex: 1, height: 44, fontSize: 17, padding: 0 },
  empty: { textAlign: "center", fontSize: 15, marginTop: 32 },
  notice: { flex: 1, justifyContent: "center", gap: 6, paddingHorizontal: 32, paddingBottom: BAR },
  noticeTitle: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  noticeNote: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  create: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, minHeight: 46, paddingHorizontal: 20, borderRadius: 23, marginTop: 12 },
  createText: { fontSize: 16, fontWeight: "600" },
  filters: { marginHorizontal: 16, marginVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 20 },
  portrait: { width: 48, alignItems: "center", justifyContent: "center" },
  alert: { position: "absolute", bottom: -1, right: -2, padding: 2, borderRadius: 11 },
  unread: { fontWeight: "700" },
  body: { flex: 1, minHeight: 80, justifyContent: "center", paddingVertical: 10 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 8 },
  title: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flexShrink: 1, fontSize: 17, fontWeight: "600" },
  computer: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 20, paddingTop: 12 },
  hidden: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 20, paddingVertical: 14 },
  hiddenText: { fontSize: 15 },
  today: { height: 48, borderRadius: 24 },
  todayBody: { minHeight: 68 },
  plainBody: { minHeight: 68, gap: 3 },
  plainLine: { fontSize: 15, lineHeight: 20 },
  kind: { fontSize: 14, fontWeight: "600", paddingHorizontal: 20, paddingTop: 14, paddingBottom: 2 },
  time: { maxWidth: "52%", fontSize: 13, fontVariant: ["tabular-nums"] },
  bottom: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 5 },
  preview: { flex: 1, fontSize: 15, lineHeight: 20 },
  count: { minWidth: 22, minHeight: 22, borderRadius: 12, paddingHorizontal: 7, alignItems: "center", justifyContent: "center" },
  countText: { fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] },
});
