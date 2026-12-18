import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Plus } from "lucide-react-native";
import { FadingText } from "@/components/FadingText";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/**
 * A group of rows under its title, with a button at the title's right when
 * there is an `action`, and a line of help below. A
 * group with no rows shows only its title and help. The rows and the help
 * fade in and out as rows come and go, and the group slides as it changes size.
 */
export function Section({ title, action, note, children }: { title?: string; action?: ReactNode; note?: string; children?: ReactNode }) {
  const theme = useTheme();
  const rows = Array.isArray(children) ? children.some(Boolean) : Boolean(children);
  return (
    <Animated.View layout={MOVE} style={styles.section}>
      {title ? (
        <View style={styles.heading}>
          <SectionTitle>{title}</SectionTitle>
          {action}
        </View>
      ) : null}
      {rows ? (
        <Animated.View entering={SHOW} exiting={HIDE} layout={MOVE}>
          {children}
        </Animated.View>
      ) : null}
      {note ? <FadingText style={[styles.note, { color: theme.ink2 }]}>{note}</FadingText> : null}
    </Animated.View>
  );
}

/** The small title over a group, or over anything set out as one. */
export function SectionTitle({ style, ...props }: ComponentProps<typeof Text>) {
  const theme = useTheme();
  return <Text accessibilityRole="header" {...props} style={[styles.title, { color: theme.ink }, style]} />;
}

/** The button beside a title that adds to what is under it. */
export function AddButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={{ top: 10, bottom: 10 }} style={({ pressed }) => [styles.add, pressed && styles.pressed]}>
      <Plus size={18} color={theme.tintInk} />
      <Text style={[styles.addText, { color: theme.tintInk }]}>{label}</Text>
    </Pressable>
  );
}

/** The hairline between two rows. */
export function Rule() {
  const theme = useTheme();
  return <View style={[styles.rule, { backgroundColor: theme.line }]} />;
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 8 },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  add: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 5, minWidth: 44, minHeight: 24, flexShrink: 1 },
  addText: { fontSize: 15, fontWeight: "500", flexShrink: 1 },
  pressed: { opacity: 0.55 },
  title: { fontSize: 20, fontWeight: "600", letterSpacing: -0.45, flexShrink: 1 },
  note: { fontSize: 14, lineHeight: 20 },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 4 },
});
