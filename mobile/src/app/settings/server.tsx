import { useRef, useState } from "react";
import { Keyboard, ScrollView, StyleSheet, TextInput, type TextInputInstance } from "react-native";
import { Stack, useRouter } from "expo-router";
import { SERVER_NAME_CHARS } from "@server/contract";
import { FadingText } from "@/components/FadingText";
import { SectionTitle } from "@/components/Section";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { problem } from "@/lib/alerts";
import { addServer, connect, useSignIn } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/** Adds a remote tool server by its address, under the name the person gives it. One that asks for a sign-in has its page opened once it is added. */
export default function ServerPage() {
  const theme = useTheme();
  const router = useRouter();
  const named = useRef<TextInputInstance>(null);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signingIn = useSignIn() !== null;
  const ready = Boolean(url.trim() && name.trim());

  const save = async () => {
    if (!ready || busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    try {
      const added = await addServer(name.trim(), url.trim());
      router.back();
      if (added.account === null && !signingIn) void connect(added.connection).catch((reason) => problem("Couldn't connect", reason));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
      setBusy(false);
    }
  };

  const field = [styles.field, { color: theme.ink, borderBottomColor: theme.line }];
  return (
    <>
      <Stack.Title>Add server</Stack.Title>
      <SheetEdits busy={busy} canSave={ready} onSave={() => void save()} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        <SectionTitle style={styles.title}>Address</SectionTitle>
        <TextInput
          value={url}
          onChangeText={setUrl}
          placeholder="https://mcp.example.com/mcp"
          placeholderTextColor={theme.ink2}
          selectionColor={theme.tintInk}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          editable={!busy}
          returnKeyType="next"
          onSubmitEditing={() => named.current?.focus()}
          accessibilityLabel="Address"
          style={field}
        />
        <SectionTitle style={styles.title}>Name</SectionTitle>
        <TextInput
          ref={named}
          value={name}
          onChangeText={setName}
          selectionColor={theme.tintInk}
          maxLength={SERVER_NAME_CHARS}
          autoCorrect={false}
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={() => void save()}
          accessibilityLabel="Name"
          style={field}
        />
        <FadingText style={[styles.note, { color: error ? theme.danger : theme.ink2 }]}>{error ?? "If the server asks for a sign-in, its page opens next."}</FadingText>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32 },
  title: { marginTop: 20 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  note: { fontSize: 14, lineHeight: 20, marginTop: 16 },
});
