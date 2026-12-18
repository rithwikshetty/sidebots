import { Pressable, StyleSheet, Text } from "react-native";
import Animated from "react-native-reanimated";
import type { AgentWithLatest } from "@server/contract";
import { AvatarView } from "@/components/AvatarView";
import { Glass } from "@/components/Glass";
import { HIDE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/** The agents a mention being typed may be of, over the message field. A tap writes the name. */
export function Mentions({ agents, onPick }: { agents: AgentWithLatest[]; onPick: (agent: AgentWithLatest) => void }) {
  const theme = useTheme();
  return (
    <Animated.View entering={SHOW} exiting={HIDE} accessibilityLabel="Agents to mention" style={styles.room}>
      <Glass style={styles.list}>
        {agents.map((agent) => (
          <Pressable
            key={agent.id}
            onPress={() => onPick(agent)}
            accessibilityRole="button"
            accessibilityLabel={`Mention ${agent.name}`}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.line }]}>
            <AvatarView avatarId={agent.avatar_id} state="resting" size={28} />
            <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
              {agent.name}
            </Text>
          </Pressable>
        ))}
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  room: { paddingBottom: 8 },
  list: { borderRadius: 18, borderCurve: "continuous", overflow: "hidden", paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 14 },
  name: { flex: 1, fontSize: 16, fontWeight: "500" },
});
