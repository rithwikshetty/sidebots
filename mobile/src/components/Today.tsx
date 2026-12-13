import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { useRouter } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronLeft, Plus } from "lucide-react-native";
import { avatarStateOf } from "@server/contract";
import { dateLine, itemTime, quickStart, summary, today, type Jump, type SectionId, type StartStep, type TodayItem } from "@client/today";
import { AvatarView } from "@/components/AvatarView";
import { EdgeFade } from "@/components/EdgeFade";
import { FadingText } from "@/components/FadingText";
import { Section } from "@/components/Section";
import { TextButton } from "@/components/TextButton";
import { UPDATE } from "@/lib/api";
import { HIDE, POP_IN, POP_OUT, SHOW } from "@/lib/motion";
import { useSideMenu, useSplit, useToday, useWindowControls } from "@/lib/layout";
import { openChat, unreadOf } from "@/lib/push";
import { useAgents, useAvatars, useBehind, useConnections, useOnline } from "@/lib/state";
import { useTheme, type Theme } from "@/lib/theme";
import { ScrollWaitsForMenuSwipe } from "../../modules/side-menu-swipe/src";

const BAR = 50;
// Where the phone keeps getting started out of sight once the person has hidden it.
const START_HIDDEN = "today-start-hidden";

/** How each section says where its things stand. */
const stateInk = (theme: Theme, id: SectionId) => (id === "decide" || id === "going" ? theme.tintInk : id === "failed" ? theme.danger : theme.ink2);

/**
 * The home screen: the day across every agent. First what waits on the
 * person, then what didn't finish, what is in progress, the jobs coming up and
 * the last week's replies, each a row that opens the chat at that message, or
 * the job over it. Someone new also gets the steps that get them going, until
 * they have done them or hidden them. With no agents yet it points at the
 * first one, and when the computer and the app speak different versions of
 * the contract it says which to update. In a window of one column a button at
 * its top left, and a swipe right, open the side menu of agents.
 */
export function Today() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const split = useSplit();
  const menu = useSideMenu();
  const agents = useAgents();
  const online = useOnline();
  const behind = useBehind();
  const loaded = useAvatars().length > 0;
  const connections = useConnections();
  // Today draws again as the day changes, for its date and what counts as recent.
  const day = useToday();
  const sections = today(agents, day);
  const [startHidden, setStartHidden] = useState(() => Storage.getItemSync(START_HIDDEN) === "1");
  const steps = quickStart(agents, connections);
  const starting = !startHidden && agents.length > 0 && steps.some((step) => !step.done);
  const unread = unreadOf(agents);
  const hideStart = () => {
    void Storage.setItem(START_HIDDEN, "1");
    setStartHidden(true);
  };

  const go = (jump: Jump) => {
    if (jump.jobId) router.push({ pathname: "/job", params: { agent: jump.agentId, job: jump.jobId } });
    else openChat(jump.agentId, jump.messageId);
  };
  const first = agents.find((agent) => !agent.hidden) ?? agents[0];

  let body: ReactNode = null;
  if (behind) body = split ? null : <Notice title={UPDATE[behind]} note="Your agents show here again once it's updated." />;
  else if (loaded && agents.length === 0) {
    body = (
      <Notice title="Your first agent" note="Pick a name and an avatar, then tell your agent what to do.">
        <Pressable onPress={() => router.push("/new-agent")} accessibilityRole="button" style={({ pressed }) => [styles.create, { backgroundColor: theme.tint, opacity: pressed ? 0.7 : 1 }]}>
          <Plus size={18} color={theme.onTint} />
          <Text style={[styles.createText, { color: theme.onTint }]}>New agent</Text>
        </Pressable>
      </Notice>
    );
  } else if (loaded) {
    body = (
      <>
        <View style={styles.heading}>
          <Text style={[styles.date, { color: theme.ink2 }]}>{dateLine(day)}</Text>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
            Today
          </Text>
          <FadingText style={[styles.summary, { color: theme.ink2 }]}>{summary(sections)}</FadingText>
        </View>
        {sections.map((section) => (
          <Section key={section.id} title={section.title}>
            {section.items.map((item) => (
              <ItemRow key={item.key} item={item} ink={stateInk(theme, section.id)} online={online} time={itemTime(item, day)} onPress={() => go(item.jump)} />
            ))}
          </Section>
        ))}
        {sections.length === 0 ? <Text style={[styles.quiet, { color: theme.ink2 }]}>What your agents ask, finish and have on next shows here as it comes.</Text> : null}
        {starting ? (
          <GetStarted
            steps={steps}
            onHide={hideStart}
            onStep={(step) => {
              if (step.id === "agent") router.push("/new-agent");
              else if (step.id === "apps") router.push("/settings/connections");
              else if (first) openChat(first.id);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.bg }]}>
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[styles.page, { paddingTop: insets.top + (split ? 12 : BAR), paddingBottom: insets.bottom + 32 }]}>
        {/* A swipe right opens the side menu, and the scroll waits for that swipe to judge each drag. */}
        {split ? null : <ScrollWaitsForMenuSwipe />}
        {body}
      </ScrollView>
      {split ? null : (
        <>
          <EdgeFade edge="top" height={insets.top + BAR + 16} solid={insets.top + BAR} />
          <View style={[styles.bar, { top: insets.top, paddingLeft: controls + 4 }]}>
            <Pressable
              onPress={menu.open}
              accessibilityRole="button"
              accessibilityLabel={unread ? `Agents, ${unread} unread` : "Agents"}
              style={({ pressed }) => [styles.menu, { opacity: pressed ? 0.5 : 1 }]}>
              <ChevronLeft size={24} color={theme.ink} />
              {unread ? (
                <Animated.View entering={POP_IN} exiting={POP_OUT} pointerEvents="none" style={[styles.count, { backgroundColor: theme.tint }]}>
                  <Text maxFontSizeMultiplier={1.3} style={[styles.countText, { color: theme.onTint }]}>
                    {unread > 99 ? "99+" : unread}
                  </Text>
                </Animated.View>
              ) : null}
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

/** A few words in the middle of the screen, where the day would be. */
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

/** An item of Today as a row: the agent's avatar acting out how it is, its name, where the thing stands, what it is, and when. */
function ItemRow({ item, ink, online, time, onPress }: { item: TodayItem; ink: string; online: boolean; time: string; onPress: () => void }) {
  const theme = useTheme();
  const { agent } = item;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint={item.jump.jobId ? "Opens the job" : `Opens the chat with ${agent.name}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.line : "transparent" }]}>
      <AvatarView avatarId={agent.avatar_id} state={online ? avatarStateOf(agent) : "resting"} size={40} dimmed={!online} />
      <View style={styles.body}>
        <View style={styles.top}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {agent.name}
            {item.state ? <Text style={[styles.state, { color: ink }]}>{`  ${item.state}`}</Text> : null}
          </Text>
          <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.time, { color: theme.ink2 }]}>{time}</Text>
        </View>
        <View style={styles.bottom}>
          <Text numberOfLines={2} style={[styles.text, { color: item.unread ? theme.ink : theme.ink2 }]}>{item.text}</Text>
          {item.unread ? <View accessibilityLabel="Unread" style={[styles.dot, { backgroundColor: theme.tint }]} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

/** The steps that get someone new going, each ticked once done, with what does the rest. */
function GetStarted({ steps, onStep, onHide }: { steps: StartStep[]; onStep: (step: StartStep) => void; onHide: () => void }) {
  const theme = useTheme();
  const done = steps.filter((step) => step.done).length;
  return (
    <Section title={`Get started · ${done} of ${steps.length}`}>
      {steps.map((step) => (
        <Pressable
          key={step.id}
          disabled={step.done}
          onPress={() => onStep(step)}
          accessibilityRole="button"
          accessibilityState={{ disabled: step.done, checked: step.done }}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.line : "transparent" }]}>
          <View style={[styles.check, step.done ? { backgroundColor: theme.ok } : { borderWidth: 1.5, borderColor: theme.ink2 }]}>
            {step.done ? <Check size={14} strokeWidth={3} color={theme.onTint} /> : null}
          </View>
          <View style={styles.body}>
            <Text style={[styles.name, { color: step.done ? theme.ink2 : theme.ink }, step.done && styles.struck]}>{step.title}</Text>
            {step.done ? null : <Text style={[styles.text, { color: theme.ink2 }]}>{step.note}</Text>}
          </View>
        </Pressable>
      ))}
      <View style={styles.hide}>
        <TextButton label="Hide" onPress={onHide} />
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { flexGrow: 1, paddingHorizontal: 16 },
  heading: { gap: 2, paddingHorizontal: 4, paddingTop: 8 },
  date: { fontSize: 15 },
  title: { fontSize: 34, fontWeight: "700", letterSpacing: -0.8 },
  summary: { fontSize: 15, lineHeight: 20 },
  quiet: { fontSize: 15, lineHeight: 20, marginTop: 24, paddingHorizontal: 4 },
  bar: { position: "absolute", left: 0, right: 0, height: BAR, zIndex: 2, flexDirection: "row", alignItems: "center" },
  menu: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  count: { position: "absolute", top: 2, right: -6, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center" },
  countText: { fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] },
  notice: { flex: 1, justifyContent: "center", gap: 6, paddingHorizontal: 16, paddingBottom: BAR },
  noticeTitle: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  noticeNote: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  create: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, minHeight: 46, paddingHorizontal: 20, borderRadius: 23, marginTop: 12 },
  createText: { fontSize: 16, fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingHorizontal: 4, paddingVertical: 10, borderRadius: 12 },
  body: { flex: 1, gap: 3 },
  top: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  name: { flex: 1, fontSize: 17, fontWeight: "600" },
  state: { fontSize: 13, fontWeight: "600" },
  time: { maxWidth: "40%", fontSize: 13, fontVariant: ["tabular-nums"] },
  bottom: { flexDirection: "row", alignItems: "center", gap: 8 },
  text: { flex: 1, fontSize: 15, lineHeight: 20 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  check: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", marginTop: 1 },
  struck: { textDecorationLine: "line-through" },
  hide: { alignItems: "flex-start", paddingHorizontal: 4, paddingTop: 4 },
});
