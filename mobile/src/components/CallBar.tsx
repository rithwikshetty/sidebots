import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Mic, MicOff, PhoneOff } from "lucide-react-native";
import { callTime, voiceLabel } from "@client/voice";
import { CHAT_HEADER_HEIGHT } from "@/components/ChatHeader";
import { FlowDot } from "@/components/FlowDot";
import { Glass } from "@/components/Glass";
import { follow, HIDE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";
import { useVoice, voice } from "@/lib/voice";

/** The room the bar takes under the header, which the messages leave for it. */
export const CALL_BAR_SPACE = 64;
const BUTTON = 40;

/**
 * The call with the chat's agent, under the header while it is on: where it
 * stands and how long it has run, what was last said, and mute and hang up.
 */
export function CallBar({ agentId }: { agentId: string }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const call = useVoice();
  const now = useSecond(call.startedAt !== null);
  if (call.status === "idle" || call.agentId !== agentId) return null;
  const last = call.turns.at(-1);
  const settling = call.status === "connecting" || call.status === "ending";
  const status = [voiceLabel(call), call.startedAt !== null ? callTime(now - call.startedAt) : null].filter(Boolean).join(" · ");
  return (
    <Animated.View entering={SHOW} exiting={HIDE} style={[styles.place, { top: insets.top + CHAT_HEADER_HEIGHT }]}>
      <Glass style={styles.bar}>
        <View style={styles.dots}>
          {[0, 1, 2].map((dot) => (
            <FlowDot key={dot} index={dot} running={settling || call.status === "speaking"} size={5} color={theme.tint} />
          ))}
        </View>
        <View style={styles.words} accessible accessibilityLiveRegion="polite" accessibilityLabel={last ? `${status}. ${last.speaker === "person" ? "You" : "Agent"}: ${last.text}` : status}>
          <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.status, { color: theme.ink }]}>
            {status}
          </Text>
          {last ? (
            <Text numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.line, { color: theme.ink2 }]}>
              {last.speaker === "person" ? "You: " : ""}
              {last.text}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => voice.setMuted(!call.muted)}
          disabled={call.status === "ending"}
          accessibilityRole="button"
          accessibilityLabel={call.muted ? "Unmute" : "Mute"}
          accessibilityState={{ selected: call.muted, disabled: call.status === "ending" }}
          hitSlop={4}
          style={({ pressed }) => [styles.button, { backgroundColor: call.muted ? theme.ink : theme.field, opacity: pressed ? 0.6 : 1 }]}>
          {call.muted ? <MicOff size={18} strokeWidth={2} color={theme.bg} /> : <Mic size={18} strokeWidth={2} color={theme.ink} />}
        </Pressable>
        <Pressable
          onPress={() => voice.end()}
          disabled={call.status === "ending"}
          accessibilityRole="button"
          accessibilityLabel="Hang up"
          hitSlop={4}
          style={({ pressed }) => [styles.button, { backgroundColor: theme.danger, opacity: call.status === "ending" ? 0.45 : pressed ? 0.7 : 1 }]}>
          <PhoneOff size={18} strokeWidth={2.25} color="#FFFFFF" />
        </Pressable>
      </Glass>
    </Animated.View>
  );
}

/** The time, in milliseconds since 1970, to the second while `ticking`. */
function useSecond(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => (ticking ? follow(1000, () => setNow(Date.now())) : undefined), [ticking]);
  return now;
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 12, right: 12, zIndex: 2, alignItems: "center" },
  bar: { flexDirection: "row", alignItems: "center", gap: 10, width: "100%", maxWidth: 520, minHeight: CALL_BAR_SPACE - 8, paddingLeft: 14, paddingRight: 8, paddingVertical: 6, borderRadius: 28, overflow: "hidden" },
  dots: { flexDirection: "row", gap: 3 },
  words: { flex: 1, minWidth: 0 },
  status: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  line: { fontSize: 13, marginTop: 1 },
  button: { width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: "center", justifyContent: "center" },
});
