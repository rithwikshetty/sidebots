import { useState } from "react";
import { Keyboard, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { INSTRUCTIONS_CHARS } from "@server/contract";
import { Markdown } from "@/components/Markdown";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { ApiError } from "@/lib/api";
import { saveInstructions, useAbout } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/**
 * Something an agent wrote for itself, to read in full, beside its page: the
 * instructions it follows, or with `memory` one of the things it remembers,
 * under what the memory is about. Instructions can also be edited directly.
 */
export default function Note() {
  const theme = useTheme();
  const { id, memory } = useLocalSearchParams<{ id: string; memory?: string }>();
  const about = useAbout(id);
  const remembered = memory ? about?.memories.find((each) => each.name === memory) : undefined;
  const kept = memory ? remembered?.body : about?.instructions.trim();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ text: kept ?? "", base: kept ?? "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!memory && editing && draft.text === draft.base && draft.base !== (kept ?? "")) {
    setDraft({ text: kept ?? "", base: kept ?? "" });
  }

  const startEditing = () => {
    setDraft({ text: kept ?? "", base: kept ?? "" });
    setError(null);
    setBusy(false);
    setEditing(true);
  };

  const cancel = () => {
    Keyboard.dismiss();
    setError(null);
    setEditing(false);
  };

  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      await saveInstructions(id, draft.text, draft.base);
      setEditing(false);
    } catch (failure) {
      const current = failure instanceof ApiError ? failure.data.text : undefined;
      if (typeof current === "string") setDraft((now) => ({ ...now, base: current }));
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  };

  return (
    <>
      <Stack.Title>{memory ? "Memory" : "Instructions"}</Stack.Title>
      {!memory && editing ? (
        <SheetEdits busy={busy} canSave={draft.text.trim() !== (kept ?? "")} onCancel={cancel} onSave={() => void save()} />
      ) : !memory && about ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button onPress={startEditing}>Edit</Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...(editing ? TYPING_SCROLL : {})}>
        {memory ? <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>{remembered?.description || memory}</Text> : null}
        {!memory && editing ? (
          <>
            <TextInput
              value={draft.text}
              onChangeText={(text) => setDraft((now) => ({ ...now, text }))}
              placeholder="What this agent is for, what to watch, and how you want it to help."
              placeholderTextColor={theme.ink2}
              selectionColor={theme.tintInk}
              maxLength={INSTRUCTIONS_CHARS}
              autoFocus
              multiline
              scrollEnabled={false}
              accessibilityLabel="Instructions"
              style={[styles.field, { color: theme.ink, borderBottomColor: theme.line }]}
            />
            <Text style={[styles.note, { color: error ? theme.danger : theme.ink2 }]}>{error ?? "Only this agent follows these, from its next reply or job on."}</Text>
          </>
        ) : kept ? (
          <Markdown text={kept} on="page" />
        ) : !memory && about ? (
          <Text style={[styles.note, { color: theme.ink2 }]}>Nothing yet.</Text>
        ) : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32, gap: 12 },
  title: { fontSize: 22, fontWeight: "700", lineHeight: 28 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 180, textAlignVertical: "top", borderBottomWidth: StyleSheet.hairlineWidth },
  note: { fontSize: 14, lineHeight: 20 },
});
