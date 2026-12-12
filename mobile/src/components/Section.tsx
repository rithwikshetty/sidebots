import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { FadingText } from "@/components/FadingText";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/**
 * A group of rows under its title, with a line of help below. A
 * group with no rows shows only its title and help. The rows and the help
 * fade in and out as rows come and go, and the group slides as it changes size.
 */
export function Section({ title, note, children }: { title?: string; note?: string; children?: ReactNode }) {
  const theme = useTheme();
  const rows = Array.isArray(children) ? children.some(Boolean) : Boolean(children);
  return (
    <Animated.View layout={MOVE} style={styles.section}>
      {title ? <SectionTitle>{title}</SectionTitle> : null}
      {rows ? (
        <Animated.View entering={SHOW} exiting={HIDE} layout={MOVE}>
          {children}
        </Animated.View>
      ) : null}
      {note ? <FadingText style={[styles.note, { color: theme.ink2 }]}>{note}</FadingText> : null}
    </Animated.View>
  );
}

export function SectionTabs<Id extends string>({ options, value, onChange }: { options: Record<Id, string>; value: Id; onChange: (id: Id) => void }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="tablist" style={styles.tabs}>
      {(Object.keys(options) as Id[]).map((id) => (
        <Pressable
          key={id}
          onPress={() => onChange(id)}
          accessibilityRole="tab"
          accessibilityState={{ selected: value === id }}
          style={({ pressed }) => [styles.tab, { borderBottomColor: value === id ? theme.tintInk : "transparent", opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.tabText, { color: value === id ? theme.ink : theme.ink2, fontWeight: value === id ? "600" : "400" }]}>{options[id]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** The small title over a group, or over anything set out as one. */
export function SectionTitle({ style, ...props }: ComponentProps<typeof Text>) {
  const theme = useTheme();
  return <Text accessibilityRole="header" {...props} style={[styles.title, { color: theme.ink }, style]} />;
}

/** The hairline between two rows. */
export function Rule() {
  const theme = useTheme();
  return <View style={[styles.rule, { backgroundColor: theme.line }]} />;
}

const styles = StyleSheet.create({
  section: { marginTop: 24, gap: 8 },
  title: { fontSize: 20, fontWeight: "600", letterSpacing: -0.45, flexShrink: 1 },
  tabs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12 },
  tab: { minHeight: 44, minWidth: 44, maxWidth: "100%", alignItems: "center", justifyContent: "center", paddingVertical: 6, borderBottomWidth: 2 },
  tabText: { fontSize: 15 },
  note: { fontSize: 14, lineHeight: 20 },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 4 },
});
