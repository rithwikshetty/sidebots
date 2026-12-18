import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { useRouter } from "expo-router";
import { Check, Ellipsis } from "lucide-react-native";
import type { AgentWithLatest, Commitment } from "@server/contract";
import { groupCommitments, type CommitmentBucket } from "@client/commitments";
import { AddButton, Section } from "@/components/Section";
import { Turning } from "@/components/Turning";
import { commitmentMenu, commitmentWords, complete, reopen } from "@/lib/commitments";
import { HIDE, MOVE, POP_IN, SHOW } from "@/lib/motion";
import { loadCommitments, useCommitments, useOnline } from "@/lib/state";
import { useTheme } from "@/lib/theme";
import { MessageMenuView } from "../../modules/message-menu/src";

// How long a row that is ticked shows its tick before the commitment moves to Done.
const TICK_MS = 380;

/**
 * What the person has promised and what they wait on, in Today: the overdue
 * first, then what others owe them, then the rest. Those snoozed and those
 * done each wait under a line, which a tap opens.
 */
export function Commitments({ agents, now }: { agents: AgentWithLatest[]; now: number }) {
  const router = useRouter();
  const commitments = useCommitments();
  const online = useOnline();
  useEffect(() => {
    if (online) loadCommitments().catch(() => undefined);
  }, [online]);
  if (!commitments) return null;
  const groups = groupCommitments(commitments, now, true);
  const of = (...ids: CommitmentBucket[]) => ids.flatMap((id) => groups.find((group) => group.id === id)?.items ?? []);
  const open = of("overdue", "waiting", "upcoming");
  const row = (commitment: Commitment) => (
    <Animated.View key={commitment.id} entering={SHOW} exiting={HIDE} layout={MOVE}>
      <CommitmentRow commitment={commitment} agents={agents} now={now} />
    </Animated.View>
  );
  return (
    <Section
      title="Commitments"
      action={<AddButton label="Add" onPress={() => router.push("/commitment")} />}
      note={open.length ? undefined : commitments.length ? "Nothing open." : "Keep track of what you've promised and what you're waiting on. Your agents add what comes up as you talk."}>
      {open.map(row)}
      <Put title="Snoozed" items={of("snoozed")}>
        {row}
      </Put>
      <Put title="Done" items={of("done").sort((a, b) => b.updated_at - a.updated_at)}>
        {row}
      </Put>
    </Section>
  );
}

/** Commitments put away under a line with their count, which a tap opens. */
function Put({ title, items, children }: { title: string; items: Commitment[]; children: (commitment: Commitment) => ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <Animated.View entering={SHOW} exiting={HIDE} layout={MOVE}>
      <Pressable onPress={() => setOpen((shown) => !shown)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={({ pressed }) => [styles.put, { opacity: pressed ? 0.5 : 1 }]}>
        <Text style={[styles.putText, { color: theme.ink2 }]}>
          {title} · {items.length}
        </Text>
        <Turning open={open} />
      </Pressable>
      {open ? items.map(children) : null}
    </Animated.View>
  );
}

/**
 * A commitment as a row: a circle that ticks it done, or opens it again, its
 * title, and a line of who it is between and when it is due. A tap on its
 * words opens it, and its menu holds a nudge, Snooze and the rest.
 */
function CommitmentRow({ commitment, agents, now }: { commitment: Commitment; agents: AgentWithLatest[]; now: number }) {
  const theme = useTheme();
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const done = commitment.status === "done";
  const ticked = done || leaving;
  const { who, when, late } = commitmentWords(commitment, now);
  const { actions, act } = commitmentMenu(commitment, agents, now);
  const tick = () => {
    if (done) return void reopen(commitment);
    setLeaving(true);
    setTimeout(() => void complete(commitment).finally(() => setLeaving(false)), TICK_MS);
  };
  return (
    <View style={styles.row}>
      <Pressable
        onPress={tick}
        disabled={leaving}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: ticked }}
        accessibilityLabel={commitment.title}
        accessibilityHint={done ? "Reopens it" : "Marks it done"}
        style={({ pressed }) => [styles.tick, { opacity: pressed ? 0.5 : 1 }]}>
        <View style={[styles.circle, { borderColor: ticked ? theme.ok : theme.ink2 }]}>
          {ticked ? (
            <Animated.View entering={leaving ? POP_IN : undefined} style={[styles.filled, { backgroundColor: theme.ok }]}>
              <Check size={14} strokeWidth={3} color={theme.onTint} />
            </Animated.View>
          ) : null}
        </View>
      </Pressable>
      <Pressable
        onPress={() => router.push({ pathname: "/commitment", params: { id: commitment.id } })}
        accessibilityRole="button"
        accessibilityHint="Opens the commitment"
        style={({ pressed }) => [styles.words, { opacity: pressed ? 0.5 : 1 }]}>
        <Text numberOfLines={3} style={[styles.title, { color: ticked ? theme.ink2 : theme.ink }, ticked && styles.struck]}>
          {commitment.title}
        </Text>
        {who || when ? (
          <Text numberOfLines={2} style={[styles.line, { color: theme.ink2 }]}>
            {who}
            {who && when ? " · " : null}
            {when ? <Text style={late && [styles.late, { color: theme.danger }]}>{when}</Text> : null}
          </Text>
        ) : null}
      </Pressable>
      <MessageMenuView actions={actions} opensOnTap label={`More for ${commitment.title}`} onAction={({ nativeEvent }) => act(nativeEvent.id)} style={styles.more}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
          <Ellipsis size={20} color={theme.ink2} />
        </View>
      </MessageMenuView>
    </View>
  );
}

const styles = StyleSheet.create({
  // The circle's and the menu's targets reach past what shows, so the circle lines up with the section's title and the dots with its button.
  row: { flexDirection: "row", alignItems: "flex-start", marginLeft: -6, marginRight: -8 },
  tick: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  circle: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  filled: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minHeight: 44, justifyContent: "center", gap: 3, paddingLeft: 4, paddingVertical: 11 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  struck: { textDecorationLine: "line-through" },
  line: { fontSize: 15, lineHeight: 20, fontVariant: ["tabular-nums"] },
  late: { fontWeight: "600" },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  put: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, paddingHorizontal: 4 },
  putText: { fontSize: 15 },
});
