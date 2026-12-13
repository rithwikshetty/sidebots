import { useState } from "react";
import { Keyboard, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { SHARED_MEMORY_CHARS } from "@server/contract";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { saveSharedMemory, useAbout } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/**
 * What the person keeps for all their agents to know, to write beside an
 * agent's page. Save keeps it on the computer, and every agent reads it from
 * its next turn on.
 */
export default function SharedMemory() {
  const theme = useTheme();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const kept = useAbout(id)?.shared_memory ?? "";
  const [text, setText] = useState(kept);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      await saveSharedMemory(text);
      router.back();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  };
  return (
    <>
      <Stack.Title>Shared memory</Stack.Title>
      <SheetEdits busy={busy} canSave={text.trim() !== kept} onSave={() => void save()} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="I live in Melbourne. Call me Sam. Keep replies short."
          placeholderTextColor={theme.ink2}
          selectionColor={theme.tintInk}
          maxLength={SHARED_MEMORY_CHARS}
          autoFocus
          multiline
          scrollEnabled={false}
          accessibilityLabel="Shared memory"
          style={[styles.field, { color: theme.ink, borderBottomColor: theme.line }]}
        />
        <Text style={[styles.note, { color: error ? theme.danger : theme.ink2 }]}>{error ?? "All your agents read this from their next reply or job on. Only you change it."}</Text>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 22, paddingTop: 8, paddingBottom: 32, gap: 8 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 132, textAlignVertical: "top", borderBottomWidth: StyleSheet.hairlineWidth },
  note: { fontSize: 14, lineHeight: 20 },
});
