import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View, type ListViewToken } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardChatScrollView, KeyboardController, KeyboardEvents, KeyboardStickyView } from "react-native-keyboard-controller";
import Animated, { FadeOut, useSharedValue } from "react-native-reanimated";
import { ChevronRight, Ellipsis, Pin, Reply, X } from "lucide-react-native";
import { asksPerson, avatarStateOf, betweenAgents, exchanges, isSuggestion, type AgentWithLatest, type Ask, type AskReply, type Job, type Message, type Question } from "@server/contract";
import { standingOf } from "@client/exchanges";
import { fileName, fitsInMessage, isImage, isPage, MAX_FILES, SIZE_LIMIT_NOTICE, voiceNote } from "@client/files";
import { missingJobId } from "@client/jobs";
import { askOutcome, preview } from "@client/messages";
import { stacksIn, workBeside, type Stacked } from "@client/suggestions";
import { dayLabel, listTime, sameDay } from "@client/time";
import { AskCard } from "@/components/AskCard";
import { CALL_BAR_SPACE, CallBar } from "@/components/CallBar";
import { Byline, ChatBubble } from "@/components/ChatBubble";
import { CHAT_HEADER_HEIGHT, ChatHeader, HEADER_CLEARANCE } from "@/components/ChatHeader";
import { Composer } from "@/components/Composer";
import { Exchange } from "@/components/Exchange";
import { FadingText } from "@/components/FadingText";
import { FlowDot } from "@/components/FlowDot";
import { Glass } from "@/components/Glass";
import { IconButton } from "@/components/IconButton";
import { Markdown } from "@/components/Markdown";
import { FileCard, MessagePage, MessagePhotos, type Shown } from "@/components/MessageAttachments";
import { ModelButton } from "@/components/ModelButton";
import { SwipeToReply } from "@/components/SwipeToReply";
import { SwitchNotice } from "@/components/SwitchNotice";
import { WorkingLine } from "@/components/WorkingLine";
import { problem } from "@/lib/alerts";
import { attachment } from "@/lib/api";
import { pick, type Picked, type PickSource } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useAppActive, useReadingMargin, useSideMenu, useSplit, useToday } from "@/lib/layout";
import { useWorkingLine } from "@/lib/lines";
import { quiet } from "@/lib/sound";
import { startCall, useVoice, voice } from "@/lib/voice";
import { HIDE, MOVE, SHOW, arrive } from "@/lib/motion";
import { askForPush, showChatOnScreen, unreadOf, useOpenChat, type OpenChat } from "@/lib/push";
import { answerAsk, backToNewest, connect, freshStart, loadAbout, loadMessages, loadOlder, markRead, newestPage, resend, send, stop, togglePin, updateDraft, useAbout, useAgent, useAgents, useChatColor, useDraft, useHole, useMessages, useOnline, useOutgoing } from "@/lib/state";
import { ChatColor, type Theme, useTheme } from "@/lib/theme";
import { MessageMenuView } from "../../../modules/message-menu/src";
import { ScrollWaitsForMenuSwipe } from "../../../modules/side-menu-swipe/src";

export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const agent = useAgent(id);
  // A chat whose agent is deleted, here or on the computer, closes with anything over it. One opened before the agents have loaded waits for them.
  const seen = useRef(false);
  useEffect(() => {
    if (agent) seen.current = true;
    else if (seen.current) router.dismissTo("/");
  }, [agent, router]);
  const color = useChatColor(agent);
  return agent ? (
    <ChatColor value={color}>
      <ChatWith agent={agent} />
    </ChatColor>
  ) : null;
}

function ChatWith({ agent }: { agent: AgentWithLatest }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const online = useOnline();
  // Beside the agents' column the chat has no menu to open, and its messages keep to the reading column in a wide one.
  const split = useSplit();
  const menu = useSideMenu();
  // What the person's other agents sent that they haven't read, which the menu's button counts.
  const elsewhere = unreadOf(useAgents(), agent.id);
  const margin = useReadingMargin();
  const voiceCall = useVoice();
  const call = voiceCall.status === "idle" ? "none" : voiceCall.agentId === agent.id ? "here" : "elsewhere";
  useEffect(
    () => () => {
      voice.endWith(agent.id);
      quiet();
    },
    [agent.id],
  );
  const avatarState = avatarStateOf(agent);
  const today = useToday();
  const chat = useMessages(agent.id);
  const about = useAbout(agent.id);
  const jobs = about?.jobs;
  const missingJob = useMemo(() => missingJobId(agent.id, chat, about), [agent.id, chat, about]);
  useEffect(() => {
    if (online && missingJob) loadAbout(agent.id).catch(() => {});
  }, [agent.id, missingJob, online]);
  const hole = useHole(agent.id);
  // With a hole in the chat, the list draws the stretch before it, which fills across the hole as the person scrolls down to it, and the chat's newest messages wait beyond it.
  const messages = useMemo(() => (hole === undefined ? chat : chat.slice(0, chat.findIndex((message) => message.id === hole) + 1)), [chat, hole]);
  // The agent this one asked something and hasn't heard back from.
  const waitingOn = useAgent(agent.waiting_on ?? "");
  // Whether the agent waits on the person's answer to an ask of its own, which is then the last thing in the chat.
  const waitsOnPerson = asksPerson(agent.id, chat);
  // The suggestions the agent offered together show as a stack, one at a time.
  const stacks = useMemo(() => stacksIn(messages), [messages]);
  // The suggestions that were under another as the chat last drew them. One of them that is now at the top of its stack came up from under, and fades in.
  const under = useRef<Set<string>>(new Set());
  useEffect(() => {
    under.current = stacks.hidden;
  }, [stacks]);
  // What the agent does beside the chat, which the strip over the message field says.
  const beside = workBeside(agent, chat);
  // What the agent and another said to each other shows as one line for each exchange, where the newest thing in it was asked.
  const standings = useMemo(() => {
    const each = exchanges(messages).map((exchange) => standingOf(exchange, messages));
    return new Map(each.map(({ asked, state }) => [asked.id, state]));
  }, [messages]);
  // The person's newest message, which carries the chat's receipt.
  const newestMine = chat.findLast((message) => message.sender === "person")?.id;
  const picked = useDraft(agent.id, "files");
  // The message the next one answers, set by a swipe on it.
  const replyTo = useDraft(agent.id, "replyTo");
  // A message on its way to the server, shown faded at the chat's end until the server has it.
  const outgoing = useOutgoing(agent.id);
  // Messages made from here on came in while the chat was open, so they arrive with motion.
  const [openedAt] = useState(() => Date.now() - CLOCK_SLACK_MS);

  useEffect(() => {
    loadMessages(agent.id).catch(() => {});
  }, [agent.id]);

  // While the chat is open with the app in front, everything in it counts as read. What comes after the person leaves the app waits, unread, and notifies them.
  const unread = agent.unread;
  const active = useAppActive();
  useFocusEffect(
    useCallback(() => {
      if (active && unread) markRead(agent.id);
    }, [agent.id, unread, active]),
  );
  // Opening the chat clears its notifications from the phone.
  useEffect(() => showChatOnScreen(agent.id), [agent.id]);

  // The list is Assist's: drawn upside down, so it opens at the newest message
  // and holds the end as messages arrive, inside the keyboard's own scroll
  // view, which lifts the messages with the keyboard in the same motion as the
  // composer. Its rows run newest first.
  const list = useRef<FlatList<Message>>(null);
  const newestFirst = useMemo(() => messages.filter((message) => (!betweenAgents(message) || standings.has(message.id)) && !stacks.hidden.has(message.id)).reverse(), [messages, standings, stacks]);
  // The composer floats over the list's end; a spacer of its height keeps the last message above it.
  const [composerHeight, setComposerHeight] = useState(COMPOSER_ESTIMATE + insets.bottom);
  // Whether the newest message is on screen, and the room the keyboard takes at the list's end.
  const [atEnd, setAtEnd] = useState(true);
  const keyboardInset = useRef(0);
  // A picker covers the chat, and the keyboard goes while it is up and comes
  // back after. Left to follow the keyboard through that, the list can miss
  // its way back up and leave the newest message behind the message field,
  // so it holds its place until the keyboard is back.
  const covered = useSharedValue(false);
  // The message the chat was opened at flashes, and the rows draw again when it does, as they do when the receipt moves to a newer message.
  const [flashing, setFlashing] = useState<string | null>(null);
  const drawnWith = useMemo(() => ({ newestMine, flashing, jobs }), [newestMine, flashing, jobs]);
  // Whether the chat is on its way to a message it was opened at, until it has landed from that opening.
  const opened = useOpenChat();
  const target = opened?.agentId === agent.id ? opened.messageId : undefined;
  const [landed, setLanded] = useState<OpenChat | null>(null);
  const landing = target !== undefined && landed !== opened;
  // The rows the list has measured on screen, as it last said, and the newest row it draws, when that is among them.
  const onScreen = useRef(new Set<string>());
  const [newestShown, setNewestShown] = useState<string | undefined>();
  const onRowsShown = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    onScreen.current = new Set(viewableItems.map((row) => row.key));
    setNewestShown(viewableItems.find((row) => row.index === 0)?.key);
  }, []);

  // Opened at a message it doesn't draw, the chat fetches the run of the chat from it, or, when it is among the newest messages past a hole, goes back to them. Then it scrolls to it and flashes it. A message that draws no row, as one between two agents, is opened at the nearest row to it, the one before it first. Opened again before a run has come, the chat lets that run go, so it can't land over the chat as it is opened now.
  const held = useRef({ chat, messages, newestFirst });
  useLayoutEffect(() => {
    held.current = { chat, messages, newestFirst };
  }, [chat, messages, newestFirst]);
  useEffect(() => {
    if (!target) return;
    let going = true;
    let fetching = false;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const isIt = (message: Message) => message.id === target;
    void (async () => {
      // The chat lands once its newest page has come, as when it opens or catches up on reconnecting: a newest page that doesn't join what the chat held takes the place of all of it, a run fetched before it too. What it holds is read a frame on, once a run the last landing let go of has gone from it.
      await newestPage(agent.id);
      await frame();
      if (!going) return;
      if (!held.current.messages.some(isIt)) {
        if (held.current.chat.some(isIt)) backToNewest(agent.id);
        else {
          fetching = true;
          await loadOlder(agent.id, target).catch(() => false);
          fetching = false;
        }
        await frame();
      }
      const { messages, newestFirst } = held.current;
      const index = going ? messages.findIndex(isIt) : -1;
      if (index < 0) return;
      const drawn = (message: Message | undefined) => (message && newestFirst.includes(message) ? message : undefined);
      let nearest: Message | undefined;
      for (let step = 0; !nearest && step < messages.length; step++) nearest = drawn(messages[index - step]) ?? drawn(messages[index + step]);
      if (!nearest) return;
      // The list scrolls exactly only to a row it has measured, and to others by the heights it guesses. Each frame the chat scrolls to the row again, as the list draws and measures the rows where it is, until the row is on screen measured.
      for (let tries = 0; tries < LANDING_FRAMES; tries++) {
        const at = held.current.newestFirst.indexOf(nearest);
        if (!going || at < 0) return;
        list.current?.scrollToIndex({ index: at, viewPosition: 0.5, animated: false });
        if (onScreen.current.has(nearest.id)) break;
        await frame();
      }
      if (!going) return;
      setFlashing(nearest.id);
      setTimeout(() => going && setFlashing(null), FLASH_HOLD_MS);
    })().finally(() => going && setLanded(opened));
    return () => {
      going = false;
      if (fetching) backToNewest(agent.id);
      setFlashing(null);
    };
  }, [opened, target, agent.id]);

  // The end of a stretch from further back fetches the run of the chat after it while it is on screen, and again when the computer is back in reach. While the chat lands on a message it was opened at, the list can be at that end for a moment on its way.
  const newestDrawn = newestFirst[0]?.id;
  useEffect(() => void (online && newestShown === newestDrawn && !landing && hole !== undefined && loadOlder(agent.id, hole).catch(() => undefined)), [agent.id, online, newestShown, newestDrawn, landing, hole]);

  // Scrolling up to the oldest message the app has fetches the page before it, until the chat's beginning: the oldest message, once a page fetched before it came back empty.
  const first = useRef<string | null>(null);
  function onOldestReached() {
    const oldest = messages[0]?.id;
    if (oldest && oldest !== first.current) loadOlder(agent.id).then((more) => void (more || (first.current = oldest)), () => undefined);
  }

  async function onSend() {
    haptics.send();
    // A stretch from further back goes, and the chat is at the end of its newest messages, where the message goes.
    if (hole !== undefined) backToNewest(agent.id);
    list.current?.scrollToOffset({ offset: -keyboardInset.current, animated: true });
    try {
      const sent = await send(agent.id, (message) =>
        new Promise((resolve) => Alert.alert("Retry the earlier message?", message, [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Retry", onPress: () => resolve(true) },
        ])),
      );
      if (!sent) return;
      // They may leave while the agent works, so this is when a notification starts to matter.
      void askForPush().catch(() => undefined);
    } catch (failure) {
      problem("Couldn't confirm delivery", failure);
    }
  }

  function onResend(message: Message) {
    haptics.send();
    resend(message).catch((failure) => problem("Not sent", failure));
  }

  function onStop() {
    haptics.stop();
    stop(agent.id).catch((failure) => problem("Couldn't stop", failure));
  }

  /** Sends a voice note as it is. With something already in the field, it joins that for the person to look over. */
  function onNote(words: string, sound: Picked) {
    let alone = false;
    updateDraft(agent.id, (current) => {
      const note = voiceNote(current, words, sound);
      alone = note.alone;
      if (note.refused) problem("Can't add that", new Error(note.refused));
      return note.draft;
    });
    if (alone && online) void onSend();
  }

  async function onAttach(source: PickSource) {
    if (KeyboardController.isVisible()) {
      covered.set(true);
      const back = KeyboardEvents.addListener("keyboardDidShow", () => {
        back.remove();
        covered.set(false);
      });
    }
    try {
      const added = await pick(source, picked);
      if (!added.length) return;
      updateDraft(agent.id, (current) => {
        const files = [...current.files, ...added].slice(0, MAX_FILES);
        if (!fitsInMessage(files)) throw new Error(SIZE_LIMIT_NOTICE);
        return { files };
      });
    } catch (failure) {
      problem("Can't add that", failure);
    }
  }

  // The keyboard covers the home indicator, so the list and the composer rise by
  // the keyboard's height less that inset, frame by frame with the keyboard.
  const keyboardOffset = Math.max(0, insets.bottom - 8);

  return (
    <View style={[styles.screen, { backgroundColor: theme.bg }]}>
      <Stack.Screen options={{ title: agent.name }} />
      {/* The list fills the screen; messages scroll up under the floating header and down under the composer's strip. */}
      <FlatList
        ref={list}
        data={newestFirst}
        inverted
        extraData={drawnWith}
        keyExtractor={(message) => message.id}
        renderScrollComponent={(props) => (
          <KeyboardChatScrollView
            {...props}
            inverted
            keyboardLiftBehavior="always"
            freeze={covered}
            offset={keyboardOffset}
            onEndVisible={setAtEnd}
            onContentInsetChange={(inset) => {
              keyboardInset.current = inset.top;
            }}
          />
        )}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustsScrollIndicatorInsets={false}
        // At the end the list follows new messages; scrolled up, the person stays where they are reading.
        // So do they at the end of a stretch from further back, while the run after it fills the hole below them.
        maintainVisibleContentPosition={atEnd && hole === undefined ? undefined : { minIndexForVisible: 1 }}
        // Dragging the list pulls the keyboard down with the finger. A tap outside an action lowers it.
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onEndReached={onOldestReached}
        onEndReachedThreshold={1.5}
        onViewableItemsChanged={onRowsShown}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
        }}
        // Upside down, the list's header is its foot, and its bottom padding is the room at the top of the screen for the floating header.
        contentContainerStyle={{ paddingBottom: insets.top + CHAT_HEADER_HEIGHT + HEADER_CLEARANCE + (call === "here" ? CALL_BAR_SPACE : 0), paddingHorizontal: margin }}
        ListHeaderComponent={
          <View>
            <View style={styles.foot}>
              {/* A new agent's chat says what to do first. Its instructions have it ask what it's for. */}
              {!agent.latest && messages.length === 0 && !outgoing ? (
                <Animated.View entering={SHOW} exiting={HIDE} style={styles.start}>
                  <Text style={[styles.greeting, { color: theme.ink }]}>What should {agent.name} do?</Text>
                  <Text style={[styles.hint, { color: theme.ink2 }]}>Start with a task or tell {agent.name} what to remember.</Text>
                  <ModelButton agent={agent} />
                </Animated.View>
              ) : null}
              {/* The faded copy goes once the server's copy is in the chat, which may come over the event stream first. */}
              {outgoing && outgoing.after === newestMine ? (
                <Animated.View entering={RISE} style={[styles.mine, styles.pending]}>
                  <Sent
                    body={outgoing.body}
                    quote={outgoing.quote}
                    photos={outgoing.files.filter((file) => file.photo)}
                    files={outgoing.files.filter((file) => !file.photo)}
                    mine
                    theme={theme}
                  />
                </Animated.View>
              ) : null}
              {hole !== undefined ? <ActivityIndicator accessibilityLabel="Loading messages" color={theme.ink2} style={styles.hole} /> : agent.working && online && !waitsOnPerson ? <WorkingRow /> : null}
            </View>
            {/* A swipe right opens the side menu, and the list's scroll waits for that swipe to judge each drag. */}
            {split ? null : <ScrollWaitsForMenuSwipe />}
            <View style={{ height: composerHeight }} />
          </View>
        }
        renderItem={({ item, index }) => {
          const older = newestFirst[index + 1];
          const standing = standings.get(item.id);
          return (
            <Row message={item} openedAt={openedAt} flashing={item.id === flashing} surfaced={stacks.top.has(item.id) && under.current.has(item.id)}>
              {!older || !sameDay(older.created_at, item.created_at) ? (
                <Text style={[styles.day, { color: theme.ink2 }]}>{dayLabel(item.created_at, today)}</Text>
              ) : null}
              {standing ? (
                <Exchange
                  asked={item}
                  state={standing}
                  arriving={item.created_at >= openedAt && !arrived.has(item.id)}
                  onOpen={() => router.push({ pathname: "/exchange", params: { agent: agent.id, message: item.id } })}
                />
              ) : (
                <Bubble
                  message={item}
                  agent={agent}
                  job={item.job_id ? jobs?.find((job) => job.id === item.job_id) : undefined}
                  quoted={item.reply_to ? messages.find((message) => message.id === item.reply_to) : undefined}
                  theme={theme}
                  place={stacks.top.get(item.id)}
                  receipt={item.id === newestMine}
                  onReply={() => updateDraft(agent.id, { replyTo: item })}
                  onResend={() => onResend(item)}
                />
              )}
            </Row>
          );
        }}
      />
      <ChatHeader
        name={agent.name}
        avatarId={agent.avatar_id}
        avatarState={online ? (avatarState === "replied" ? "resting" : avatarState) : "resting"}
        dimmed={!online}
        unread={elsewhere}
        call={call}
        onMenu={split ? undefined : menu.open}
        onAbout={() => router.push(`/agent/${agent.id}`)}
        onCall={() => startCall(agent.id)}
        onJobs={() => router.push({ pathname: "/agent/[id]", params: { id: agent.id, tab: "jobs" } })}
        onPins={() => router.push({ pathname: "/pins", params: { agent: agent.id } })}
        onFreshStart={() => void freshStart(agent.id).catch((failure) => problem("Couldn't start fresh", failure))}
      />
      <CallBar agentId={agent.id} />
      <KeyboardStickyView offset={{ closed: 0, opened: keyboardOffset }} style={styles.sticky}>
        {/* The composer's strip is the page colour, as Assist's, so the messages pass under it instead of showing through. */}
        <View style={{ paddingBottom: insets.bottom, paddingHorizontal: margin, backgroundColor: theme.bg }} onLayout={(event) => setComposerHeight(Math.round(event.nativeEvent.layout.height))}>
          {replyTo ? (
            <Animated.View entering={SHOW} exiting={HIDE} layout={MOVE} style={styles.above}>
              <Glass style={styles.banner}>
                <Reply size={16} strokeWidth={2} color={theme.ink2} />
                <View style={styles.bannerText}>
                  <Text style={[styles.bannerTitle, { color: theme.ink }]}>Replying to {replyTo.sender === "person" ? "yourself" : agent.name}</Text>
                  <Text numberOfLines={1} style={[styles.bannerNote, { color: theme.ink2 }]}>
                    {preview(replyTo)}
                  </Text>
                </View>
                <IconButton icon={X} label="Cancel reply" size={28} iconSize={16} color={theme.ink2} onPress={() => updateDraft(agent.id, { replyTo: null })} />
              </Glass>
            </Animated.View>
          ) : null}
          {beside ? (
            <Animated.View entering={SHOW} exiting={HIDE} layout={MOVE} style={styles.above}>
              <Pressable
                onPress={() => router.push({ pathname: "/agent/[id]", params: { id: agent.id, tab: "work" } })}
                accessibilityRole="button"
                accessibilityLabel={`${beside.title}, ${beside.state}`}
                accessibilityHint="Opens what the agent is working on">
                <Glass interactive style={styles.banner}>
                  <View style={styles.flow}>
                    {[0, 1, 2].map((dot) => (
                      <FlowDot key={dot} index={dot} running={beside.running} size={4} color={theme.ink2} />
                    ))}
                  </View>
                  <View style={styles.bannerText}>
                    <Text numberOfLines={1} style={[styles.bannerTitle, { color: theme.ink }]}>
                      {beside.title}
                    </Text>
                    <FadingText numberOfLines={1} style={[styles.bannerNote, { color: theme.ink2 }]}>
                      {beside.more ? `${beside.state} · ${beside.more} more` : beside.state}
                    </FadingText>
                  </View>
                  <View style={styles.opens}>
                    <ChevronRight size={16} strokeWidth={2} color={theme.ink2} />
                  </View>
                </Glass>
              </Pressable>
            </Animated.View>
          ) : null}
          {/* The composer's own view, as Assist's bar, so its open and close transition measures from
              here: the reply banner coming or going above moves this view, not the composer in it. */}
          <View collapsable={false} style={styles.bar}>
            <Composer
              agent={agent}
              onSend={onSend}
              onNote={onNote}
              onSkills={() => router.push({ pathname: "/skills/[id]", params: { id: agent.id } })}
              onStop={(agent.working || waitingOn) && online ? onStop : undefined}
              placeholder={`Message ${agent.name}`}
              attachments={picked}
              onAttach={onAttach}
              onRemoveAttachment={(file) => updateDraft(agent.id, { files: picked.filter((item) => item !== file) })}
              attachDisabled={picked.length >= MAX_FILES}
            />
          </View>
        </View>
      </KeyboardStickyView>
    </View>
  );
}

/** A playful line while the agent works, which changes every few seconds. */
function WorkingRow() {
  return <WorkingLine>{useWorkingLine()}</WorkingLine>;
}

/**
 * A row of the chat. A message that came in while the chat was open rises
 * into place the first time it shows, and the person's own settles from its
 * faded copy where it already sits. The history the chat opens on, and a row
 * scrolled back into view, show as they are, but for a suggestion that
 * `surfaced` from under another, which fades in. The message the chat was
 * opened at is washed in the chat's colour, which fades away.
 */
function Row({ message, openedAt, flashing, surfaced, children }: { message: Message; openedAt: number; flashing: boolean; surfaced: boolean; children: ReactNode }) {
  const theme = useTheme();
  const [entering] = useState(() => (message.created_at < openedAt || arrived.has(message.id) ? (surfaced ? SHOW : undefined) : message.sender === "person" ? SETTLE : RISE));
  useEffect(() => {
    arrived.add(message.id);
  }, [message.id]);
  return (
    <Animated.View entering={entering} style={styles.row}>
      {flashing ? (
        <Animated.View exiting={WASH_FADES} pointerEvents="none" style={styles.wash}>
          <View style={[StyleSheet.absoluteFill, styles.washColour, { backgroundColor: theme.tint, opacity: theme.dark ? 0.22 : 0.13 }]} />
        </Animated.View>
      ) : null}
      {children}
    </Animated.View>
  );
}

/**
 * A message in the chat. A swipe left on it replies to it, and its menu
 * offers Reply, Copy text and Pin: the agent's opens from the dots by its
 * name, and the person's from the dots beside it. A pinned message says so under it,
 * which opens the chat's pins. `quoted` is the message it answers, when it
 * answers one the app has.
 */
function Bubble({
  message,
  agent,
  job,
  quoted,
  theme,
  place,
  receipt,
  onReply,
  onResend,
}: {
  message: Message;
  agent: AgentWithLatest;
  job?: Job;
  quoted: Message | undefined;
  theme: Theme;
  /** Its place in a stack of suggestions, when it is the one that shows. */
  place?: Stacked;
  /** Whether the message carries the chat's receipt, as the person's newest does. */
  receipt: boolean;
  onReply: () => void;
  onResend: () => void;
}) {
  const router = useRouter();
  if (message.switched) return <SwitchNotice message={message} switched={message.switched} />;
  if (message.sender === "sidebots") return <Text style={[styles.note, { color: theme.ink2 }]}>{message.body}</Text>;
  const mine = message.sender === "person";
  const from = message.agent_id === agent.id ? undefined : message.agent_id;
  const shown = message.attachments.map((path) => ({ ...attachment(message.agent_id, path), name: fileName(path) }));
  // A page is the agent's to send. An HTML file from the person is a file, as it is to the agent.
  const drawn = (item: Shown) => !mine && isPage(item.name);
  const act = (id: string) => {
    if (id === "reply") return onReply();
    if (id !== "pin") return;
    haptics.select();
    togglePin(agent.id, message.id, !message.pinned).catch((failure) => problem(message.pinned ? "Couldn't unpin it" : "Couldn't pin it", failure));
  };
  const menu = (
    <MessageMenuView
      actions={[
        { id: "reply", title: "Reply", systemImage: "arrowshape.turn.up.left" },
        ...(message.body ? [{ id: "copy", title: "Copy text", systemImage: "doc.on.doc", copies: message.body }] : []),
        message.pinned ? { id: "pin", title: "Unpin", systemImage: "pin.slash" } : { id: "pin", title: "Pin", systemImage: "pin" },
      ]}
      onAction={({ nativeEvent }) => act(nativeEvent.id)}
      opensOnTap
      label="More for this message"
      style={[styles.more, mine ? styles.beside : styles.atEnd]}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Ellipsis size={18} color={theme.ink2} />
      </View>
    </MessageMenuView>
  );
  return (
    <SwipeToReply onReply={onReply}>
      <View style={mine ? styles.mine : styles.theirs}>
        {mine || from || isSuggestion(message) ? null : (
          <Byline agent={agent} job={job} message={message}>
            {menu}
          </Byline>
        )}
        <Sent
          body={message.body}
          quote={message.reply_to ? (quoted ? preview(quoted) : "An earlier message") : undefined}
          photos={shown.filter((item) => isImage(item.name))}
          pages={shown.filter(drawn)}
          files={shown.filter((item) => !isImage(item.name) && !drawn(item))}
          mine={mine}
          menu={mine ? menu : undefined}
          theme={theme}
          asked={message.question ?? undefined}
          from={from}
          place={place}
          foot={message.ask ? <AskAnswer message={message} ask={message.ask} theme={theme} /> : undefined}
        />
        {mine && message.status === "failed" ? (
          <Animated.View entering={SHOW} exiting={HIDE}>
            <Pressable onPress={onResend} hitSlop={8}>
              <Text style={[styles.resend, { color: theme.tintInk }]}>Send again</Text>
            </Pressable>
          </Animated.View>
        ) : receipt ? (
          <Receipt message={message} theme={theme} />
        ) : null}
        {message.pinned ? (
          <Animated.View entering={SHOW} exiting={HIDE}>
            <Pressable
              onPress={() => router.push({ pathname: "/pins", params: { agent: agent.id } })}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityHint="Opens the pinned messages"
              style={({ pressed }) => [styles.pinned, { opacity: pressed ? 0.5 : 1 }]}>
              <Pin size={12} strokeWidth={2.25} color={theme.ink2} />
              <Text style={[styles.pinnedText, { color: theme.ink2 }]}>Pinned</Text>
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
    </SwipeToReply>
  );
}

/**
 * Under the person's newest message, as Assist and Messages show it:
 * "Delivered" while it waits for the agent, and "Read" with the time once the
 * agent has taken it in. The words crossfade as they change, and fade away
 * as the receipt moves on to a newer message.
 */
function Receipt({ message, theme }: { message: Message; theme: Theme }) {
  const read = message.status !== "queued";
  return <FadingText style={[styles.receipt, { color: theme.ink2 }]}>{read ? `Read ${listTime(message.seen_at ?? message.created_at)}` : "Delivered"}</FadingText>;
}

/**
 * Under an ask: Allow and Don't allow while the agent waits
 * for the person's answer, and how the ask ended once it has. The agent goes
 * on, or leaves the thing undone, as soon as one is tapped. An ask for a
 * connection has Connect, which takes the person through the app's sign-in,
 * and the agent goes on once they have signed in. A suggestion has Start and
 * Not now, and once started says where its work stands. One that hands the
 * person the shared browser has Hand back and Skip, and says where the browser
 * is. A choice or a private request has a field to answer in, and Skip.
 */
function AskAnswer({ message, ask, theme }: { message: Message; ask: Ask; theme: Theme }) {
  const [sending, setSending] = useState(false);
  const { question } = message;
  const connection = question?.connection;
  const written = question?.kind === "choice" || question?.kind === "secret";
  const suggestion = isSuggestion(message);
  if (ask !== "waiting") {
    return <FadingText style={[styles.asked, { color: theme.ink2 }]}>{askOutcome(message, ask)}</FadingText>;
  }
  const answer = (value: AskReply) => {
    if (sending) return;
    haptics.select();
    setSending(true);
    const signIn = connection && value === true;
    (signIn ? connect(connection) : answerAsk(message, value))
      .catch((failure) => problem(signIn ? "Couldn't connect" : "Couldn't answer", failure))
      .finally(() => setSending(false));
  };
  if (written) {
    return <AnswerField key={message.id} question={question} sending={sending} answer={answer} />;
  }
  const allow = (
    <Pressable onPress={() => answer(true)} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, !suggestion && styles.permission, { backgroundColor: theme.tint, opacity: pressed || sending ? 0.6 : 1 }]}>
      <Text style={[styles.answerText, { color: theme.onTint }]}>{connection ? "Connect" : suggestion ? "Start" : question?.takeover ? "Hand back" : "Allow"}</Text>
    </Pressable>
  );
  const refuse = (
    <Pressable onPress={() => answer(false)} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, !suggestion && [styles.permission, { backgroundColor: theme.field }], { opacity: pressed || sending ? 0.6 : 1 }]}>
      <Text style={[styles.answerText, { color: suggestion ? theme.ink2 : theme.ink }]}>{connection || suggestion ? "Not now" : question?.takeover ? "Skip" : "Don't allow"}</Text>
    </Pressable>
  );
  return (
    <Animated.View exiting={HIDE}>
      {question?.takeover ? <Text style={[styles.privateNotice, { color: theme.ink2 }]}>The browser is in Sidebots on your Mac. Do this there, then hand it back.</Text> : null}
      <View style={styles.answers}>
        {suggestion ? allow : refuse}
        {suggestion ? refuse : allow}
      </View>
    </Animated.View>
  );
}

function AnswerField({ question, sending, answer }: { question: Question; sending: boolean; answer: (value: AskReply) => void }) {
  const theme = useTheme();
  const [text, setText] = useState("");
  const secret = question.kind === "secret";
  const placeholder = secret ? "Private value" : "Type another answer";
  const disabled = sending || !text.trim();
  const skip = () => {
    setText("");
    answer(false);
  };
  const submit = () => {
    if (disabled) return;
    answer(secret ? { secret: text } : { choice: text.trim() });
    if (secret) setText("");
  };
  return (
    <View style={styles.answerField}>
      {secret ? (
        <Text style={[styles.privateNotice, { color: theme.ink2 }]}>This stays out of chat. The agent can read it in a temporary file on your computer until this turn ends.</Text>
      ) : question.options?.map((choice) => (
        <Pressable key={choice} onPress={() => answer({ choice })} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, { backgroundColor: theme.field, opacity: pressed || sending ? 0.6 : 1 }]}>
          <Text style={[styles.answerText, { color: theme.ink, textAlign: "left" }]}>{choice}</Text>
        </Pressable>
      ))}
      {!question.fixedOptions ? (
        <>
          <TextInput
            secureTextEntry={secret}
            autoComplete="off"
            autoCapitalize={secret ? "none" : "sentences"}
            autoCorrect={!secret}
            spellCheck={!secret}
            accessibilityLabel={placeholder}
            placeholder={placeholder}
            placeholderTextColor={theme.ink2}
            value={text}
            onChangeText={setText}
            editable={!sending}
            returnKeyType="send"
            onSubmitEditing={submit}
            style={[styles.answerInput, { color: theme.ink, borderColor: theme.line }]}
          />
          <View style={styles.answers}>
            <Pressable onPress={submit} disabled={disabled} accessibilityRole="button" style={({ pressed }) => [styles.answer, styles.permission, { backgroundColor: theme.tint, opacity: pressed || disabled ? 0.6 : 1 }]}>
              <Text style={[styles.answerText, { color: theme.onTint }]}>Send</Text>
            </Pressable>
            <Pressable onPress={skip} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, styles.permission, { opacity: pressed || sending ? 0.6 : 1 }]}>
              <Text style={[styles.answerText, { color: theme.ink2 }]}>Skip</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

/** What a message holds, each part of the person's own on a row at the right. `menu` is the button that opens theirs, beside the last part. */
function Sent({ body, quote, photos, pages = [], files, mine, menu, theme, asked, from, place, foot }: { body: string; quote?: string; photos: Shown[]; pages?: Shown[]; files: Shown[]; mine: boolean; menu?: ReactNode; theme: Theme; asked?: Question; from?: string; place?: Stacked; foot?: ReactNode }) {
  const quiet = mine ? theme.ink : theme.ink2;
  const content = (
    <>
      {quote ? (
        <View style={[styles.quote, { borderLeftColor: quiet }]} accessibilityLabel={`In reply to: ${quote}`}>
          <Text numberOfLines={3} style={[styles.quoteText, { color: quiet }]}>{quote}</Text>
        </View>
      ) : null}
      {asked ? (
        <AskCard question={asked} from={from} place={place} />
      ) : body && mine ? (
        <Text selectable selectionColor={theme.tintInk} style={[styles.text, { color: theme.ink }]}>{body}</Text>
      ) : body ? (
        <Markdown text={body} on="page" />
      ) : null}
      {foot}
    </>
  );
  const parts = [
    photos.length ? <MessagePhotos key="photos" photos={photos} end={mine} /> : null,
    ...pages.map((page) => <MessagePage key={page.uri} page={page} />),
    ...files.map((file) => <FileCard key={file.uri} file={file} />),
    !body && !quote && !asked ? null : mine ? (
      <ChatBubble key="words" mine muted>{content}</ChatBubble>
    ) : (
      <View key="words" style={[styles.reply, asked?.kind === "work" && [styles.suggestion, { borderLeftColor: theme.tintInk }]]}>{content}</View>
    ),
  ].filter((part) => part !== null);
  if (!mine) return parts;
  return parts.map((part, index) => (
    <View key={part.key} style={styles.part}>
      {index === parts.length - 1 ? menu : null}
      {part}
    </View>
  ));
}


// The person's message shows this faded until the server has it.
const PENDING_OPACITY = 0.7;
// A new message rises into the chat. The person's own settles from its faded copy, which already sits there.
const RISE = arrive(0, 12);
const SETTLE = arrive(PENDING_OPACITY, 0);
// The messages that have come in with motion, so a row scrolled away and back shows as it is.
const arrived = new Set<string>();
// The phone's clock and the server's may disagree by a little.
const CLOCK_SLACK_MS = 2000;
// The message the chat was opened at holds its wash for a moment, and the wash then fades.
const FLASH_HOLD_MS = 560;
const WASH_FADES = FadeOut.duration(1040);
// How many frames the chat is given to reach the message it was opened at. The list draws rows in batches, and a run of 200 rows takes it about 40.
const LANDING_FRAMES = 120;

// The resting composer's height above the home indicator, used until it is measured.
const COMPOSER_ESTIMATE = 64;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  row: { paddingHorizontal: 20 },
  foot: { paddingHorizontal: 20, paddingBottom: 10 },
  hole: { paddingVertical: 20 },
  wash: { position: "absolute", top: 0, right: 6, bottom: -3, left: 6 },
  washColour: { borderRadius: 12, borderCurve: "continuous" },
  day: { alignSelf: "center", fontSize: 13, marginTop: 20, marginBottom: 2 },
  mine: { alignItems: "flex-end", marginTop: 20, gap: 4 },
  theirs: { alignItems: "flex-start", marginTop: 20, gap: 8 },
  reply: { alignSelf: "stretch" },
  part: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", justifyContent: "flex-end" },
  // The dots' target reaches past the line or the part they sit by.
  more: { width: 44, height: 44, marginVertical: -10, alignItems: "center", justifyContent: "center" },
  atEnd: { marginRight: -13 },
  beside: { marginLeft: -5, marginRight: -6 },
  pinned: { flexDirection: "row", alignItems: "center", gap: 4, marginHorizontal: 4 },
  pinnedText: { fontSize: 12, lineHeight: 16 },
  suggestion: { borderLeftWidth: 2, paddingLeft: 14 },
  pending: { opacity: PENDING_OPACITY },
  text: { fontSize: 16, lineHeight: 23 },
  quote: { borderLeftWidth: 2, paddingLeft: 8, marginTop: 2, marginBottom: 6, opacity: 0.8 },
  quoteText: { fontSize: 14, lineHeight: 18 },
  // What sits over the message field: the message a reply answers, and the work the agent does beside the chat.
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 8,
    borderRadius: 18,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  bannerText: { flex: 1 },
  bannerTitle: { fontSize: 13, fontWeight: "600" },
  bannerNote: { fontSize: 13, lineHeight: 18 },
  flow: { flexDirection: "row", gap: 4 },
  opens: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  note: { alignSelf: "center", textAlign: "center", fontSize: 13, lineHeight: 18, marginTop: 10, paddingHorizontal: 24 },
  start: { alignItems: "center", paddingHorizontal: 20, paddingVertical: 24, gap: 8 },
  greeting: { textAlign: "center", fontSize: 22, fontWeight: "700" },
  hint: { textAlign: "center", fontSize: 15, lineHeight: 21, maxWidth: 300, marginBottom: 8 },
  receipt: { fontSize: 12, lineHeight: 16, marginTop: 2, marginRight: 4 },
  answerField: { gap: 8, marginTop: 8 },
  privateNotice: { fontSize: 14, lineHeight: 19 },
  answerInput: { fontSize: 16, minHeight: 44, paddingHorizontal: 14, borderWidth: 1, borderRadius: 12, borderCurve: "continuous" },
  answers: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 },
  answer: { minHeight: 44, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 14, paddingVertical: 7, borderRadius: 12, borderCurve: "continuous" },
  permission: { flexGrow: 1, minWidth: 108 },
  answerText: { textAlign: "center", fontSize: 15, fontWeight: "600" },
  asked: { fontSize: 13, lineHeight: 18, fontWeight: "600", marginTop: 6 },
  resend: { fontSize: 13, fontWeight: "600", marginTop: 4, marginRight: 4 },
  sticky: { position: "absolute", left: 0, right: 0, bottom: 0 },
  above: { paddingHorizontal: 16, paddingTop: 8 },
  bar: { paddingHorizontal: 16, paddingVertical: 8 },
});
