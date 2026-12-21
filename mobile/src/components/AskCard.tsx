import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { Easing, ReduceMotion, interpolate, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from "react-native-reanimated";
import { Cable, Check, ChevronRight, Clock, FilePenLine, Globe, Lightbulb, ListChecks, LockKeyhole, Minus, Plug, Terminal, X } from "lucide-react-native";
import { fenced, isSuggestion, type Ask, type AskReply, type Message, type Question } from "@server/contract";
import { askDetailLabel, askOutcome, askWhy } from "@client/messages";
import type { Stacked } from "@client/suggestions";
import { AvatarView } from "@/components/AvatarView";
import { BrandLogo } from "@/components/BrandLogo";
import { FadingText } from "@/components/FadingText";
import { FlowDot } from "@/components/FlowDot";
import { Markdown } from "@/components/Markdown";
import { problem } from "@/lib/alerts";
import { haptics } from "@/lib/haptics";
import { EASE, HIDE, POP_IN, SHOW } from "@/lib/motion";
import { answerAsk, connect, useAgent, useConnections } from "@/lib/state";
import { type Theme, useTheme } from "@/lib/theme";

const ICONS = { command: Terminal, page: Globe, file: FilePenLine, tool: Plug, connection: Cable, choice: ListChecks, secret: LockKeyhole, work: Lightbulb };
// The ring that spreads from an ask as it comes in, and the one the dot on a waiting ask sends out.
const RING = { duration: 900, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System } as const;
const RING_AFTER_MS = 160;
const BEACON = { duration: 2000, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System } as const;
const DOT = 6;

/**
 * What an agent asks to do, and the person's answer to it. While the agent
 * waits, an ask is a raised card framed in the chat's colour: the sort of
 * thing it is, this one in plain words, the facts that matter, the words of
 * a message it would send and the provider's reason for asking, over the
 * thing itself behind a tap, when the card doesn't say it already, and the
 * answers. The agent goes on, or leaves the thing undone, as soon as one
 * is tapped. One that is `arriving` came in while the chat was open, and a
 * ring of the chat's colour spreads from it. Once answered, or left, it is a
 * short line that says how it ended and opens to what was asked. A suggestion
 * is a lighter card with a dashed edge, since the agent waits on nothing: it
 * has Not now and Start, and once started says where its work stands. `from`
 * is the agent that asks, for an ask shown in another agent's chat, and the
 * card then says whose it is. An ask for a connection wears the connection's
 * logo, once the phone has the computer's list of them. A suggestion says its
 * `place` in a stack of several.
 */
export function AskCard({ message, from, place, arriving = false }: { message: Message; from?: string; place?: Stacked; arriving?: boolean }) {
  const { question, ask } = message;
  // An ask that ends while it is drawn marks its end with motion, and one drawn already ended shows as it is.
  const [waited] = useState(ask === "waiting");
  const [arrives] = useState(arriving && waited);
  if (!question) return null;
  const started = isSuggestion(message) && ask === "allowed";
  if (ask && ask !== "waiting" && !started) return <Receipt message={message} question={question} ask={ask} from={from} settling={waited} />;
  return <Open message={message} question={question} from={from} place={place} arrives={arrives} />;
}

/** An ask in full: one that waits, or a suggestion whose work the person started. */
function Open({ message, question, from, place, arrives }: { message: Message; question: Question; from?: string; place?: Stacked; arrives: boolean }) {
  const theme = useTheme();
  const asker = useAgent(from ?? "");
  const [open, setOpen] = useState(false);
  const turned = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", EASE) }] }));
  const Icon = ICONS[question.kind];
  const suggestion = question.kind === "work";
  const waiting = message.ask === "waiting";
  const logo = useConnections()?.find((each) => each.connection === question.connection)?.logo;
  const toggle = () => {
    haptics.select();
    setOpen((shown) => !shown);
  };
  const mark = logo ? <BrandLogo logo={logo} size={15} /> : <Icon size={15} strokeWidth={2.25} color={theme.chatInk} />;
  const placed =
    place && place.of > 1 ? (
      <Text style={[styles.place, { color: theme.ink2 }]}>
        {place.at} of {place.of}
      </Text>
    ) : null;
  const label = askDetailLabel(question, open);
  const detail = label ? (
    <Pressable onPress={toggle} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.more}>
      <Animated.View style={turned}>
        <ChevronRight size={14} strokeWidth={2.25} color={theme.chatInk} />
      </Animated.View>
      <Text style={[styles.small, { color: theme.chatInk }]}>{label}</Text>
    </Pressable>
  ) : null;
  const body = (
    <>
      <Facts question={question} theme={theme} raised={!suggestion} />
      {detail}
      {label && open ? (
        <Animated.View entering={SHOW} exiting={HIDE}>
          <Markdown text={fenced(question.detail)} on={suggestion || !theme.dark ? "page" : "bubble"} />
        </Animated.View>
      ) : null}
    </>
  );
  if (suggestion) {
    return (
      <View style={[styles.card, waiting ? [styles.offered, { borderColor: theme.chatLine }] : { borderColor: theme.line }]}>
        <View style={styles.offer}>
          <View style={styles.offerMark}>{mark}</View>
          <View style={styles.offerWords}>
            <View style={styles.offerHead}>
              <Text selectable style={[styles.suggestion, { color: theme.ink }]}>
                {question.what}
              </Text>
              {placed}
            </View>
            {body}
          </View>
        </View>
        {waiting ? <Answers message={message} question={question} /> : <Standing message={message} theme={theme} />}
      </View>
    );
  }
  return (
    <View style={[styles.card, styles.raised, { backgroundColor: theme.card, borderColor: theme.chatLine }]}>
      {arrives ? <Ring color={theme.tint} /> : null}
      <View style={styles.head}>
        <View style={[styles.chip, { backgroundColor: logo ? theme.field : theme.chatWash }]}>{mark}</View>
        <Text numberOfLines={1} style={[styles.small, { color: theme.ink2 }]}>
          {question.title}
        </Text>
        <View style={styles.trail}>
          {asker ? (
            <View style={[styles.asker, { backgroundColor: theme.field }]}>
              <AvatarView avatarId={asker.avatar_id} state="resting" size={16} />
              <Text numberOfLines={1} style={[styles.askerName, { color: theme.ink2 }]}>
                {asker.name} asks
              </Text>
            </View>
          ) : null}
          {waiting ? <Beacon color={theme.chatInk} /> : null}
        </View>
      </View>
      <Text selectable style={[styles.what, { color: theme.ink }]}>
        {question.what}
      </Text>
      {body}
      {waiting ? (
        <View style={[styles.foot, { borderTopColor: theme.line }]}>
          <Answers message={message} question={question} />
        </View>
      ) : null}
    </View>
  );
}

/** The facts of an ask, each label before its value, under them the words of a message it would send, in a box that scrolls when they are long, and last the reason for asking. On a `raised` card the box takes the colour that stands apart from the card's. */
function Facts({ question, theme, raised = false }: { question: Question; theme: Theme; raised?: boolean }) {
  const why = askWhy(question);
  return (
    <>
      {question.facts.map(([label, value], index) => (
        <Text key={index} selectable style={[styles.line, { color: theme.ink }]}>
          <Text style={{ color: theme.ink2 }}>{label}  </Text>
          {value}
        </Text>
      ))}
      {question.text?.trim() ? (
        <ScrollView style={[styles.text, { backgroundColor: raised && theme.dark ? theme.bg : theme.field, borderColor: theme.line }]} contentContainerStyle={styles.textRoom}>
          <Text selectable style={[styles.words, { color: theme.ink }]}>
            {question.text}
          </Text>
        </ScrollView>
      ) : null}
      {why ? <Text style={[styles.line, styles.why, { color: theme.ink2 }]}>{why}</Text> : null}
    </>
  );
}

/** The ring of the chat's colour that spreads once from an ask as it comes in. */
function Ring({ color }: { color: string }) {
  const spread = useSharedValue(0);
  useEffect(() => {
    spread.set(withDelay(RING_AFTER_MS, withTiming(1, RING)));
  }, [spread]);
  const ring = useAnimatedStyle(() => ({
    opacity: interpolate(spread.value, [0, 0.05, 1], [0, 0.5, 0]),
    transform: [{ scale: 1 + spread.value * 0.04 }],
  }));
  return <Animated.View pointerEvents="none" style={[styles.ring, { borderColor: color }, ring]} />;
}

/** The dot on an ask that waits, which sends out a ring every couple of seconds. */
function Beacon({ color }: { color: string }) {
  const sent = useSharedValue(0);
  useEffect(() => {
    sent.set(withRepeat(withTiming(1, BEACON), -1));
  }, [sent]);
  const ring = useAnimatedStyle(() => ({
    opacity: interpolate(sent.value, [0, 0.7, 1], [0.6, 0, 0]),
    transform: [{ scale: interpolate(sent.value, [0, 0.7, 1], [1, 3, 3]) }],
  }));
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.dot, { backgroundColor: color }]}>
      <Animated.View style={[styles.dot, styles.sent, { backgroundColor: color }, ring]} />
    </View>
  );
}

/** Where the work of a suggestion the person started stands: waiting its turn, working with its dots lit in turn, done, or not finished. */
function Standing({ message, theme }: { message: Message; theme: Theme }) {
  const { status } = message;
  const color = status === "running" ? theme.chatInk : status === "failed" ? theme.danger : status === "queued" ? theme.ink2 : theme.ink;
  return (
    <View style={styles.standing}>
      {status === "running" ? (
        <View style={styles.flow}>
          {[0, 1, 2].map((dot) => (
            <FlowDot key={dot} index={dot} size={4} color={color} />
          ))}
        </View>
      ) : status === "done" ? (
        <Animated.View entering={POP_IN}>
          <Check size={16} strokeWidth={2.5} color={theme.ok} />
        </Animated.View>
      ) : status === "failed" ? (
        <X size={16} strokeWidth={2.5} color={color} />
      ) : (
        <Clock size={14} strokeWidth={2.25} color={color} />
      )}
      <FadingText style={[styles.small, { color }]}>{askOutcome(message, "allowed")}</FadingText>
    </View>
  );
}

/**
 * An ask that has ended, as a short line: a mark for how it ended, what was
 * asked, and under it the outcome in words, whose ask it was and what sort.
 * A tap opens and closes what was asked in full, with the whole of the answer
 * to a choice. `settling` is an ask that ended while it was drawn, whose mark
 * pops in.
 */
function Receipt({ message, question, ask, from, settling }: { message: Message; question: Question; ask: Exclude<Ask, "waiting">; from?: string; settling: boolean }) {
  const theme = useTheme();
  const asker = useAgent(from ?? "");
  const [open, setOpen] = useState(false);
  const turned = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", EASE) }] }));
  const outcome = askOutcome(message, ask);
  const answer = question.kind === "choice" && ask === "allowed" ? question.selected : undefined;
  const Icon = ICONS[question.kind];
  const logo = useConnections()?.find((each) => each.connection === question.connection)?.logo;
  const written = question.kind === "choice" || question.kind === "secret";
  const Mark = ask === "allowed" ? Check : ask === "refused" ? X : written ? Clock : Minus;
  const toggle = () => {
    haptics.select();
    setOpen((shown) => !shown);
  };
  return (
    <Animated.View entering={settling ? SHOW : undefined} style={[styles.receipt, { borderColor: theme.line }]}>
      <Pressable
        onPress={toggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${outcome}. ${question.what}`}
        accessibilityHint={open ? "Hides what was asked" : "Shows what was asked"}
        style={({ pressed }) => [styles.ended, { opacity: pressed ? 0.6 : 1 }]}>
        <Animated.View entering={settling ? POP_IN : undefined} style={[styles.mark, { backgroundColor: ask === "allowed" ? theme.ok : theme.field }]}>
          <Mark size={12} strokeWidth={3} color={ask === "allowed" ? theme.onTint : ask === "refused" ? theme.danger : theme.ink2} />
        </Animated.View>
        <View style={styles.summary}>
          <Text numberOfLines={open ? undefined : 1} style={[styles.asked, { color: theme.ink }]}>
            {question.what}
          </Text>
          <Text numberOfLines={1} style={[styles.context, { color: theme.ink2 }]}>
            <Text style={[styles.outcome, { color: ask === "allowed" ? theme.ink : theme.ink2 }]}>{outcome}</Text>
            {" · "}
            {asker ? `${asker.name} · ` : ""}
            {question.title}
          </Text>
        </View>
        <Animated.View style={turned}>
          <ChevronRight size={14} strokeWidth={2.25} color={theme.faint} />
        </Animated.View>
      </Pressable>
      {open ? (
        <Animated.View entering={SHOW} exiting={HIDE} style={[styles.opened, { borderTopColor: theme.line }]}>
          <View style={styles.sort}>
            {logo ? <BrandLogo logo={logo} size={14} /> : <Icon size={14} strokeWidth={2.25} color={theme.ink2} />}
            <Text style={[styles.small, { color: theme.ink2 }]}>{question.title}</Text>
          </View>
          <Facts question={question} theme={theme} />
          {answer ? (
            <Text selectable style={[styles.line, { color: theme.ink }]}>
              <Text style={{ color: theme.ink2 }}>Answer  </Text>
              {answer}
            </Text>
          ) : null}
          {askDetailLabel(question) ? (
            <View style={styles.thing}>
              <Markdown text={fenced(question.detail)} on="page" />
            </View>
          ) : null}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

/**
 * The answers to an ask that waits, with a scope under the option to remember
 * an approval. Other asks have Don't allow and Allow, Not now and Connect for a
 * connection, which takes the person through the app's sign-in, and Not now
 * and Start for a suggestion. One that hands the person the shared browser
 * says where the browser is, and has Skip and Hand back. A choice or a
 * private request has a field to answer in, with Skip and Send.
 */
function Answers({ message, question }: { message: Message; question: Question }) {
  const theme = useTheme();
  const [sending, setSending] = useState(false);
  const { connection, remember } = question;
  const suggestion = isSuggestion(message);
  const answer = (value: AskReply) => {
    if (sending) return;
    haptics.select();
    setSending(true);
    const signIn = connection && value === true;
    (signIn ? connect(connection) : answerAsk(message, value))
      .catch((failure) => problem(signIn ? "Couldn't connect" : "Couldn't answer", failure))
      .finally(() => setSending(false));
  };
  if (question.kind === "choice" || question.kind === "secret") {
    return <AnswerField key={message.id} question={question} sending={sending} answer={answer} />;
  }
  return (
    <Animated.View exiting={HIDE}>
      {question.takeover ? <Text style={[styles.notice, styles.where, { color: theme.ink2 }]}>The browser is in Sidebots on your Mac. Do this there, then hand it back.</Text> : null}
      <View style={[styles.answers, suggestion && styles.offeredAnswers]}>
        <Pressable
          onPress={() => answer(false)}
          disabled={sending}
          accessibilityRole="button"
          style={({ pressed }) => [styles.answer, !suggestion && [styles.wide, { backgroundColor: theme.field }], { opacity: pressed || sending ? 0.6 : 1 }]}>
          <Text style={[styles.answerText, { color: suggestion ? theme.ink2 : theme.ink }]}>{connection || suggestion ? "Not now" : question.takeover ? "Skip" : remember ? "Deny" : "Don't allow"}</Text>
        </Pressable>
        <Pressable
          onPress={() => answer(true)}
          disabled={sending}
          accessibilityRole="button"
          style={({ pressed }) => [styles.answer, !suggestion && styles.wide, { backgroundColor: theme.tint, opacity: pressed || sending ? 0.6 : 1 }]}>
          <Text style={[styles.answerText, { color: theme.onTint }]}>{connection ? "Connect" : suggestion ? "Start" : question.takeover ? "Hand back" : remember ? "Allow once" : "Allow"}</Text>
        </Pressable>
      </View>
      {remember ? (
        <Pressable
          onPress={() => answer({ remember: true })}
          disabled={sending}
          accessibilityRole="button"
          style={({ pressed }) => [styles.answer, styles.remember, { backgroundColor: theme.field, opacity: pressed || sending ? 0.6 : 1 }]}>
          <Text style={[styles.answerText, { color: theme.ink }]}>Always allow for this bot</Text>
          <Text style={[styles.notice, styles.scope, { color: theme.ink2 }]}>{remember}</Text>
        </Pressable>
      ) : null}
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
    <View style={styles.field}>
      {secret ? (
        <Text style={[styles.notice, { color: theme.ink2 }]}>This stays out of chat. The agent can read it in a temporary file on your computer until this turn ends.</Text>
      ) : question.options?.map((choice) => (
        <Pressable key={choice} onPress={() => answer({ choice })} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, { backgroundColor: theme.field, opacity: pressed || sending ? 0.6 : 1 }]}>
          <Text style={[styles.answerText, styles.choice, { color: theme.ink }]}>{choice}</Text>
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
            style={[styles.input, { color: theme.ink, borderColor: theme.line }]}
          />
          <View style={styles.answers}>
            <Pressable onPress={skip} disabled={sending} accessibilityRole="button" style={({ pressed }) => [styles.answer, styles.wide, { backgroundColor: theme.field, opacity: pressed || sending ? 0.6 : 1 }]}>
              <Text style={[styles.answerText, { color: theme.ink }]}>Skip</Text>
            </Pressable>
            <Pressable onPress={submit} disabled={disabled} accessibilityRole="button" style={({ pressed }) => [styles.answer, styles.wide, { backgroundColor: theme.tint, opacity: pressed || disabled ? 0.6 : 1 }]}>
              <Text style={[styles.answerText, { color: theme.onTint }]}>Send</Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignSelf: "stretch", paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12, borderWidth: 1, borderRadius: 16, borderCurve: "continuous" },
  raised: { shadowColor: "#000000", shadowOpacity: 0.1, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  offered: { borderStyle: "dashed" },
  ring: { position: "absolute", top: -1, right: -1, bottom: -1, left: -1, borderWidth: 2, borderRadius: 16, borderCurve: "continuous" },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: { width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 8, borderCurve: "continuous" },
  trail: { flexDirection: "row", alignItems: "center", gap: 10, marginLeft: "auto", flexShrink: 1, paddingLeft: 4 },
  asker: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, paddingVertical: 2, paddingLeft: 4, paddingRight: 8, borderRadius: 12 },
  askerName: { flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: "500" },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  sent: { position: "absolute" },
  small: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  place: { fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] },
  offer: { flexDirection: "row", gap: 10 },
  offerMark: { marginTop: 3 },
  offerWords: { flex: 1 },
  offerHead: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  suggestion: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: "500" },
  what: { fontSize: 17, lineHeight: 22, fontWeight: "600", marginTop: 8 },
  line: { fontSize: 15, lineHeight: 20, marginTop: 4 },
  why: { marginTop: 6 },
  text: { maxHeight: 220, flexGrow: 0, marginTop: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, borderCurve: "continuous" },
  textRoom: { paddingHorizontal: 12, paddingVertical: 10 },
  words: { fontSize: 15, lineHeight: 20 },
  more: { flexDirection: "row", alignItems: "center", gap: 3, alignSelf: "flex-start", marginLeft: -3, marginTop: 10 },
  foot: { marginTop: 12, marginHorizontal: -14, paddingHorizontal: 14, paddingTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  standing: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  flow: { flexDirection: "row", gap: 4 },
  receipt: { alignSelf: "stretch", borderWidth: 1, borderRadius: 12, borderCurve: "continuous" },
  ended: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingLeft: 10, paddingRight: 8 },
  mark: { width: 20, height: 20, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  summary: { flex: 1 },
  asked: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  context: { fontSize: 13, lineHeight: 18 },
  outcome: { fontWeight: "600" },
  opened: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth },
  sort: { flexDirection: "row", alignItems: "center", gap: 5 },
  thing: { marginTop: 10 },
  field: { gap: 8, marginTop: 8 },
  notice: { fontSize: 14, lineHeight: 19 },
  where: { marginTop: 8 },
  input: { fontSize: 16, minHeight: 44, paddingHorizontal: 14, borderWidth: 1, borderRadius: 12, borderCurve: "continuous" },
  answers: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 },
  offeredAnswers: { justifyContent: "flex-end" },
  answer: { minHeight: 44, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 14, paddingVertical: 7, borderRadius: 12, borderCurve: "continuous" },
  wide: { flexGrow: 1, minWidth: 108 },
  answerText: { textAlign: "center", fontSize: 15, fontWeight: "600" },
  remember: { marginTop: 8, gap: 3 },
  scope: { textAlign: "center" },
  choice: { textAlign: "left" },
});
