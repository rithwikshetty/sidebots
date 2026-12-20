import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { AvatarView } from "@/components/AvatarView";
import { FadingText } from "@/components/FadingText";
import { FlowDot } from "@/components/FlowDot";
import { HIDE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/**
 * Dots beside a line that says where something a chat waits on stands,
 * fading in as the wait starts and out as it ends. While it is `running` the
 * dots light in turn, and otherwise they rest. With `avatarId`, as while an
 * agent works in its own chat, that agent's avatar is at work before the
 * dots, which take the chat's colour.
 */
export function WorkingLine({ children, running = true, avatarId }: { children: string; running?: boolean; avatarId?: string }) {
  const theme = useTheme();
  return (
    <Animated.View entering={SHOW} exiting={HIDE} style={styles.row}>
      {avatarId ? <AvatarView avatarId={avatarId} state="working" size={32} /> : null}
      <View style={styles.flow}>
        {[0, 1, 2].map((dot) => (
          <FlowDot key={dot} index={dot} running={running} size={4} color={avatarId ? theme.chatInk : theme.ink2} />
        ))}
      </View>
      <FadingText style={[styles.text, { color: theme.ink2 }]}>{children}</FadingText>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 16 },
  text: { fontSize: 15, lineHeight: 21, flexShrink: 1 },
  flow: { flexDirection: "row", gap: 4 },
});
