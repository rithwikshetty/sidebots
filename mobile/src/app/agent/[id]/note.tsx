import { ScrollView, StyleSheet, Text } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { Markdown } from "@/components/Markdown";
import { useAbout } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/**
 * Something an agent wrote for itself, to read in full, beside its page: the
 * instructions it follows, or with `memory` one of the things it remembers,
 * under what the memory is about. The agent writes both in markdown, which
 * shows as rich text, as its replies do.
 */
export default function Note() {
  const theme = useTheme();
  const { id, memory } = useLocalSearchParams<{ id: string; memory?: string }>();
  const about = useAbout(id);
  const remembered = memory ? about?.memories.find((each) => each.name === memory) : undefined;
  const body = memory ? remembered?.body : about?.instructions.trim();
  return (
    <>
      <Stack.Title>{memory ? "Memory" : "Instructions"}</Stack.Title>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
        {memory ? <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>{remembered?.description || memory}</Text> : null}
        {body ? <Markdown text={body} on="page" /> : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32, gap: 12 },
  title: { fontSize: 22, fontWeight: "700", lineHeight: 28 },
});
