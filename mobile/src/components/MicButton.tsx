import { useEffect, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Mic } from "lucide-react-native";
import { soundLength } from "@client/files";
import { EASE, HIDE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

// How long the microphone is pressed before it records a voice note instead of dictating, and how far a finger slides from it to let the note go.
const HOLD_MS = 250;
const AWAY = 80;
const BUTTON = 36;

/** How a held voice note stands: recording, or about to be let go, as the finger has slid away. */
export type Hold = "held" | "away";

/**
 * The composer's microphone. A tap dictates. Held down it records a voice
 * note, which goes on release, or is let go when the finger has slid away.
 * VoiceOver, which can't hold, has the voice note as an action.
 */
export function MicButton({ hold, onTap, onHold, onRelease, onNote }: {
  hold: Hold | null;
  onTap: () => void;
  onHold: (hold: Hold) => void;
  onRelease: (send: boolean) => void;
  onNote: () => void;
}) {
  const theme = useTheme();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const holding = useRef(false);
  const away = useRef(false);
  const from = useRef({ x: 0, y: 0 });
  const pressed = useSharedValue(0);
  const grown = useAnimatedStyle(() => ({ transform: [{ scale: withTiming(hold ? 1.25 : 1, EASE) }], opacity: withTiming(pressed.value && !hold ? 0.5 : 1, EASE) }));
  const filled = useAnimatedStyle(() => ({ opacity: withTiming(hold ? 1 : 0, EASE) }));
  useEffect(() => () => clearTimeout(timer.current), []);

  const end = () => {
    clearTimeout(timer.current);
    pressed.set(0);
    const held = holding.current;
    holding.current = false;
    return held;
  };
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel="Dictate"
      accessibilityActions={[{ name: "activate" }, { name: "note", label: "Record a voice note" }]}
      onAccessibilityAction={({ nativeEvent }) => (nativeEvent.actionName === "note" ? onNote() : onTap())}
      hitSlop={6}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={({ nativeEvent }) => {
        from.current = { x: nativeEvent.pageX, y: nativeEvent.pageY };
        away.current = false;
        pressed.set(1);
        timer.current = setTimeout(() => {
          holding.current = true;
          onHold("held");
        }, HOLD_MS);
      }}
      onResponderMove={({ nativeEvent }) => {
        if (!holding.current) return;
        const now = Math.hypot(nativeEvent.pageX - from.current.x, nativeEvent.pageY - from.current.y) > AWAY;
        if (now !== away.current) onHold((away.current = now) ? "away" : "held");
      }}
      onResponderRelease={() => (end() ? onRelease(!away.current) : onTap())}
      onResponderTerminate={() => end() && onRelease(false)}
      style={styles.button}>
      <Animated.View style={[styles.button, grown]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.fill, { backgroundColor: hold === "away" ? theme.danger : theme.tint }, filled]} />
        <Mic size={21} strokeWidth={2} color={hold ? theme.onTint : theme.ink} />
      </Animated.View>
    </View>
  );
}

/** Beside the held microphone: how long the voice note has run, and what letting go does. */
export function HoldWords({ hold, listening, seconds }: { hold: Hold; listening: boolean; seconds: number }) {
  const theme = useTheme();
  const words = hold === "away" ? "Release to cancel" : listening ? "Slide away to cancel" : "Keep holding";
  return (
    <Animated.View entering={SHOW} exiting={HIDE} pointerEvents="none" style={styles.words}>
      <Text style={[styles.time, { color: theme.ink }]}>{soundLength(seconds)}</Text>
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.hint, { color: hold === "away" ? theme.danger : theme.ink2 }]}>
        {words}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: { width: BUTTON, height: BUTTON, alignItems: "center", justifyContent: "center" },
  fill: { borderRadius: BUTTON / 2 },
  words: { flex: 1, height: BUTTON, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 10 },
  time: { fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] },
  hint: { flexShrink: 1, fontSize: 15 },
});
