import { useEffect, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { Clock3, Ellipsis, X } from "lucide-react-native";
import type { Commitment, CommitmentOwner, CommitmentPatch } from "@server/contract";
import { snoozeOptions } from "@client/commitments";
import { MessageMenuView } from "../../modules/message-menu/src";
import { Choices } from "@/components/Choices";
import { FadingText } from "@/components/FadingText";
import { IconButton } from "@/components/IconButton";
import { SectionTitle } from "@/components/Section";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { TextButton } from "@/components/TextButton";
import { commitmentMenu, complete, reopen } from "@/lib/commitments";
import { useMinute } from "@/lib/layout";
import { addCommitment, loadCommitments, updateCommitment, useAgents, useCommitments } from "@/lib/state";
import { useTheme } from "@/lib/theme";

const HOUR_MS = 60 * 60_000;
const OWNERS: Record<CommitmentOwner, string> = { me: "I owe this", other: "Waiting on it" };

/** A commitment opened from Today or search, or a new one with no `id`. */
export default function CommitmentSheet() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return id === undefined ? <CommitmentForm /> : <KeptCommitment key={id} id={id} />;
}

function KeptCommitment({ id }: { id: string }) {
  const theme = useTheme();
  const commitment = useCommitments()?.find((each) => each.id === id);
  const [state, setState] = useState<"loading" | "failed" | "loaded">(commitment ? "loaded" : "loading");
  useEffect(() => {
    if (state !== "loading") return;
    loadCommitments().then(() => setState("loaded"), () => setState("failed"));
  }, [state]);
  if (commitment) return <CommitmentForm commitment={commitment} />;
  return (
    <>
      <SheetEdits />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.page, styles.message]}>
        <Text style={[styles.label, { color: theme.ink }]}>
          {state === "loading" ? "Loading commitment…" : state === "failed" ? "Couldn’t load this commitment." : "This commitment is no longer available."}
        </Text>
        {state === "failed" ? <TextButton label="Try again" onPress={() => setState("loading")} /> : null}
      </ScrollView>
    </>
  );
}

/**
 * A commitment: what it is, whether the person owes it or waits on it, who it
 * is with, when it is due, and notes. Saving sends only what changed since the
 * form opened, so a change an agent made meanwhile stays. One that is kept can
 * also be marked done, and its menu holds the rest of what Today offers.
 */
function CommitmentForm({ commitment }: { commitment?: Commitment }) {
  const theme = useTheme();
  const router = useRouter();
  const agents = useAgents();
  const now = useMinute();
  const [opened] = useState(() => ({
    title: commitment?.title ?? "",
    owner: commitment?.owner ?? ("me" as CommitmentOwner),
    counterparty: commitment?.counterparty ?? "",
    due_at: commitment?.due_at ?? null,
    notes: commitment?.notes ?? "",
  }));
  const [draft, setDraft] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const trimmed = draft.title.trim();

  const save = async () => {
    Keyboard.dismiss();
    const fields = { ...draft, title: trimmed, counterparty: draft.counterparty.trim() || null, notes: draft.notes.trim() || null };
    setBusy(true);
    setError(null);
    try {
      if (commitment) {
        const patch = Object.fromEntries(Object.entries(fields).filter(([field]) => draft[field as keyof typeof draft] !== opened[field as keyof typeof draft])) as CommitmentPatch;
        if (Object.keys(patch).length) await updateCommitment(commitment.id, patch);
      } else await addCommitment(fields);
      router.back();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  };

  const done = commitment?.status === "done";
  const menu = commitment && commitmentMenu(commitment, agents, now, () => router.back());
  // Going to a chat closes the sheet by itself, and deleting asks first, which the sheet waits for.
  const act = (id: string) => {
    menu?.act(id);
    if (id !== "help" && id !== "source" && id !== "delete") router.back();
  };
  const toggle = () => {
    if (!commitment) return;
    void (done ? reopen : complete)(commitment);
    router.back();
  };

  const field = [styles.field, { color: theme.ink, borderBottomColor: theme.line }];
  const title = [styles.title, { color: theme.ink2 }];
  const typed = { placeholderTextColor: theme.ink2, selectionColor: theme.tintInk };
  return (
    <>
      <Stack.Title>{commitment ? "Commitment" : "New commitment"}</Stack.Title>
      <SheetEdits busy={busy} canSave={trimmed !== ""} onSave={() => void save()} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        <TextInput
          {...typed}
          value={draft.title}
          onChangeText={(title) => change({ title })}
          placeholder={draft.owner === "me" ? "Send Priya the final numbers" : "Signed lease back from the agent"}
          maxLength={200}
          multiline
          scrollEnabled={false}
          submitBehavior="blurAndSubmit"
          autoFocus={!commitment}
          returnKeyType="done"
          accessibilityLabel="What it is"
          style={[field, styles.name]}
        />
        <View style={styles.owner}>
          <Choices options={OWNERS} value={draft.owner} onChange={(owner) => change({ owner })} />
        </View>
        <SectionTitle style={title}>{draft.owner === "me" ? "For" : "Waiting on"}</SectionTitle>
        <TextInput {...typed} value={draft.counterparty} onChangeText={(counterparty) => change({ counterparty })} placeholder="Name" maxLength={120} autoCapitalize="words" returnKeyType="done" accessibilityLabel="Who it is with" style={field} />
        <SectionTitle style={title}>Due</SectionTitle>
        <View style={styles.row}>
          {draft.due_at === null ? (
            <>
              {[...snoozeOptions(now).filter((option) => option.id !== "later"), { id: "pick", label: "Pick a time", at: Math.ceil(now / HOUR_MS) * HOUR_MS }].map((option) => (
                <Pressable key={option.id} onPress={() => change({ due_at: option.at })} accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                  <Text style={[styles.label, { color: theme.tintInk }]}>{option.label}</Text>
                </Pressable>
              ))}
            </>
          ) : (
            <>
              <Clock3 size={18} color={theme.ink2} />
              <DateTimePicker value={new Date(draft.due_at)} mode="datetime" display="compact" accentColor={theme.tint} onValueChange={(_, picked) => change({ due_at: picked.getTime() })} />
              <View style={styles.clear}>
                <IconButton icon={X} label="No due time" color={theme.ink2} onPress={() => change({ due_at: null })} />
              </View>
            </>
          )}
        </View>
        <SectionTitle style={title}>Notes</SectionTitle>
        <TextInput {...typed} value={draft.notes} onChangeText={(notes) => change({ notes })} maxLength={500} multiline scrollEnabled={false} accessibilityLabel="Notes" style={[field, styles.notes]} />
        {error ? <FadingText accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>{error}</FadingText> : null}
        {menu ? (
          <View style={styles.actions}>
            <Pressable onPress={toggle} disabled={busy} accessibilityRole="button" style={({ pressed }) => [styles.action, (pressed || busy) && styles.pressed]}>
              <Text style={[styles.label, { color: theme.tintInk }]}>{done ? "Reopen" : "Mark done"}</Text>
            </Pressable>
            <MessageMenuView actions={menu.actions.slice(1)} opensOnTap label="More" onAction={({ nativeEvent }) => act(nativeEvent.id)} style={styles.more}>
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
                <Ellipsis size={22} color={theme.ink} />
              </View>
            </MessageMenuView>
          </View>
        ) : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 22, paddingTop: 8, paddingBottom: 32 },
  message: { paddingTop: 22, gap: 24, alignItems: "flex-start" },
  title: { marginTop: 24, marginBottom: 6, paddingHorizontal: 0, fontSize: 15 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { fontSize: 22, lineHeight: 28, fontWeight: "600" },
  owner: { marginTop: 20 },
  notes: { minHeight: 72, textAlignVertical: "top" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 20, minHeight: 44 },
  clear: { marginLeft: -12 },
  label: { fontSize: 16, lineHeight: 21 },
  error: { fontSize: 14, lineHeight: 19, marginTop: 16 },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 20 },
  action: { justifyContent: "center", minHeight: 44 },
  more: { width: 44, height: 44, marginRight: -11, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.5 },
});
