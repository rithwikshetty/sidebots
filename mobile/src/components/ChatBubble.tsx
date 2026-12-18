import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ArrowUpRight, CalendarClock, Square, Volume2 } from "lucide-react-native";
import type { AgentWithLatest, Job, Message } from "@server/contract";
import { listTime } from "@client/time";
import { AvatarView } from "@/components/AvatarView";
import { IconButton } from "@/components/IconButton";
import { readAloud, useReading } from "@/lib/sound";
import { useTheme } from "@/lib/theme";

/** Over an agent's message: who sent it or the job it came from, when, and a button that reads its words aloud. */
export function Byline({ agent, job, message, children }: { agent: AgentWithLatest; job?: Job; message: Message; children?: ReactNode }) {
  const time = message.created_at;
  const reading = useReading(message.id);
  const theme = useTheme();
  const router = useRouter();
  return (
    <View style={styles.byline}>
      {job ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={job.title}
          accessibilityHint="Opens this job"
          hitSlop={8}
          onPress={() => router.push({ pathname: "/job", params: { agent: agent.id, job: job.id } })}
          style={({ pressed }) => [styles.job, { opacity: pressed ? 0.5 : 1 }]}>
          <CalendarClock size={21} color={theme.tintInk} />
          <Text style={[styles.jobTitle, { color: theme.ink }]}>{job.title}</Text>
          <ArrowUpRight size={15} color={theme.ink2} />
        </Pressable>
      ) : (
        <>
          <AvatarView avatarId={agent.avatar_id} state="resting" size={24} />
          <Text style={[styles.name, { color: theme.ink }]}>{agent.name}</Text>
        </>
      )}
      <Text style={[styles.time, { color: theme.ink2 }]}>{listTime(time, time)}</Text>
      {message.body && !message.question ? (
        <View style={[styles.read, !job && styles.readEnd]}>
          <IconButton icon={reading ? Square : Volume2} label={reading ? "Stop reading" : "Read aloud"} size={28} iconSize={reading ? 14 : 17} hitSlop={8} color={reading ? theme.tintInk : theme.ink2} onPress={() => void readAloud(message)} />
        </View>
      ) : null}
      <View style={!job && (!message.body || message.question != null) && styles.end}>{children}</View>
    </View>
  );
}

export function ChatBubble({ mine, muted = false, children }: { mine: boolean; muted?: boolean; children: ReactNode }) {
  const theme = useTheme();
  if (muted) return <View style={[styles.user, { backgroundColor: theme.field }]}>{children}</View>;
  return <View style={[styles.bubble, mine ? [styles.mine, { backgroundColor: theme.tint }] : [styles.theirs, { backgroundColor: theme.bubble }]]}>{children}</View>;
}

const styles = StyleSheet.create({
  byline: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "stretch" },
  name: { fontSize: 15, fontWeight: "600", flexShrink: 1 },
  time: { fontSize: 13, fontVariant: ["tabular-nums"] },
  end: { marginLeft: "auto" },
  // The button keeps the line as tall as its words, and its icon in line with the column's edge.
  read: { marginVertical: -4, marginRight: 4 },
  readEnd: { marginLeft: "auto" },
  job: { flexDirection: "row", alignItems: "center", gap: 8, marginRight: "auto", flexShrink: 1, minHeight: 30 },
  jobTitle: { fontSize: 20, lineHeight: 26, fontWeight: "600", letterSpacing: -0.55, flexShrink: 1 },
  user: { maxWidth: "85%", paddingHorizontal: 14, paddingVertical: 9, borderRadius: 18, borderCurve: "continuous" },
  bubble: { maxWidth: "80%", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 20, borderCurve: "continuous" },
  mine: { borderBottomRightRadius: 6 },
  theirs: { maxWidth: "92%", borderBottomLeftRadius: 6 },
});
