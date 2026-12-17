import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { Stack, useRouter } from "expo-router";
import { PROVIDERS, selectionWords, type Provider } from "@server/contract";
import { AvatarPicker } from "@/components/AvatarPicker";
import { Choices } from "@/components/Choices";
import { FadingText } from "@/components/FadingText";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { openChat } from "@/lib/push";
import { createAgent, loadUsage, useCatalogs, useAvatars, useUsage } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/** A stable number from a name, so a name always suggests the same avatar. */
function hash(text: string): number {
  let sum = 0;
  for (const letter of text) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return sum;
}

/**
 * The sheet for a new agent: its name, its avatar, and Create agent, under a
 * bar with Cancel. A person who has set up more than one provider on their
 * computer also picks the one it runs on, which starts as the first they set
 * up. The keyboard covers the sheet's lower part, so the sheet scrolls up
 * from behind it when large text doesn't fit, which keeps Create agent in
 * reach.
 */
export default function NewAgent() {
  const theme = useTheme();
  const router = useRouter();
  const avatars = useAvatars();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  // The providers the person has set up, which the computer lists with how each is signed in to.
  const providers = (useUsage()?.accounts ?? []).map((account) => account.provider);
  const [chosen, setChosen] = useState<Provider | null>(null);
  const provider = chosen ?? providers[0];
  useEffect(() => {
    loadUsage().catch(() => {});
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const trimmed = name.trim();
  // Until the person picks, the name suggests an avatar.
  const avatar = picked ? avatars.find((item) => item.id === picked) : avatars[hash(trimmed) % Math.max(avatars.length, 1)];
  const avatarId = avatar?.id;
  const catalogs = useCatalogs();
  const defaults = provider && { ...PROVIDERS[provider], ...catalogs[provider] };
  const disabled = busy || !trimmed || !avatarId || !provider;

  async function onCreate() {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      const agent = await createAgent(trimmed, avatarId, provider);
      router.dismiss();
      openChat(agent.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Title>New agent</Stack.Title>
      <SheetEdits busy={busy} />
      <ScrollView
        style={{ backgroundColor: theme.bg }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.page}
        {...TYPING_SCROLL}>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Agent name"
          accessibilityLabel="Agent name"
          placeholderTextColor={theme.ink2}
          autoFocus
          maxLength={24}
          returnKeyType="done"
          onSubmitEditing={onCreate}
          style={[styles.name, { color: theme.ink, borderBottomColor: theme.line }]}
        />
        <AvatarPicker value={avatarId} onChange={setPicked} />
        {providers.length > 1 ? (
          <Choices options={Object.fromEntries(providers.map((id) => [id, PROVIDERS[id].name]))} value={provider} onChange={setChosen} />
        ) : null}
        {error ? (
          <FadingText style={[styles.hint, { color: theme.danger }]}>{error}</FadingText>
        ) : defaults ? (
          <FadingText style={[styles.hint, { color: theme.ink2 }]}>{selectionWords({ provider, ...defaults, fast: false }, undefined, catalogs).join(" · ")}</FadingText>
        ) : null}
        <Pressable
          onPress={onCreate}
          accessibilityRole="button"
          accessibilityState={{ disabled, busy }}
          disabled={disabled}
          style={({ pressed }) => [styles.button, { backgroundColor: avatar?.color ?? theme.tint, opacity: pressed || disabled ? 0.5 : 1 }]}>
          {busy ? <ActivityIndicator color={theme.onTint} /> : <Text style={[styles.buttonText, { color: theme.onTint }]}>Create agent</Text>}
        </Pressable>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24, gap: 16 },
  name: { fontSize: 22, fontWeight: "600", textAlign: "center", paddingVertical: 12, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  hint: { fontSize: 15, textAlign: "center" },
  button: { minHeight: 50, paddingHorizontal: 16, borderRadius: 25, alignItems: "center", justifyContent: "center", paddingVertical: 12 },
  buttonText: { textAlign: "center", fontSize: 17, fontWeight: "600" },
});
