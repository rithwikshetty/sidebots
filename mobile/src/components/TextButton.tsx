import { Pressable, StyleSheet } from "react-native";
import { FadingText } from "@/components/FadingText";
import { useTheme } from "@/lib/theme";

/** A word in a page that acts, as Edit or Try again. */
export function TextButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={10} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
      <FadingText maxFontSizeMultiplier={1.3} style={[styles.text, { color: theme.tintInk }]}>{label}</FadingText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 17 },
});
