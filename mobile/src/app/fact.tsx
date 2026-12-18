import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ChevronDown } from "lucide-react-native";
import { FACT_CATEGORIES, type Fact, type FactCategory } from "@server/contract";
import { listTime } from "@client/time";
import { MessageMenuView } from "../../modules/message-menu/src";
import { FadingText } from "@/components/FadingText";
import { SectionTitle } from "@/components/Section";
import { SheetEdits, TYPING_SCROLL } from "@/components/SheetBar";
import { TextButton } from "@/components/TextButton";
import { confirmDeleteFact } from "@/lib/alerts";
import { loadFacts, saveFact, useAgent, useFacts } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/** A fact opened from an agent's memory or search, or a new one with no `id`. */
export default function FactSheet() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return id === undefined ? <FactForm /> : <KeptFact key={id} id={id} />;
}

function KeptFact({ id }: { id: string }) {
  const theme = useTheme();
  const fact = useFacts()?.find((each) => each.id === id);
  const [state, setState] = useState<"loading" | "failed" | "loaded">(fact ? "loaded" : "loading");
  useEffect(() => {
    if (state !== "loading") return;
    loadFacts().then(() => setState("loaded"), () => setState("failed"));
  }, [state]);
  if (fact) return <FactForm fact={fact} />;
  return (
    <>
      <SheetEdits />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.page, styles.message]}>
        <Text style={[styles.label, { color: theme.ink }]}>{state === "loading" ? "Loading fact…" : state === "failed" ? "Couldn’t load this fact." : "This fact is no longer available."}</Text>
        {state === "failed" ? <TextButton label="Try again" onPress={() => setState("loading")} /> : null}
      </ScrollView>
    </>
  );
}

/**
 * A fact's form: what it is, what it says, and what it is about. Two facts of
 * a kind can't share a name: a new one given another's takes its place, which
 * the form says first, and a kept one can't be saved under it.
 */
function FactForm({ fact }: { fact?: Fact }) {
  const theme = useTheme();
  const router = useRouter();
  const facts = useFacts();
  const source = useAgent(fact?.source_agent_id ?? "");
  const value = useRef<TextInputInstance>(null);
  const [draft, setDraft] = useState({ key: fact?.key ?? "", value: fact?.value ?? "", category: fact?.category ?? ("preference" as FactCategory) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const fields = { ...draft, key: draft.key.trim(), value: draft.value.trim() };
  const namesake = facts?.find((each) => each.id !== fact?.id && each.category === fields.category && each.key.toLowerCase() === fields.key.toLowerCase());

  const save = async () => {
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    try {
      await saveFact(fields, fact?.id);
      router.back();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't save it.");
      setBusy(false);
    }
  };

  const field = [styles.field, { color: theme.ink, borderBottomColor: theme.line }];
  const title = [styles.title, { color: theme.ink2 }];
  const typed = { placeholderTextColor: theme.ink2, selectionColor: theme.tintInk };
  return (
    <>
      <Stack.Title>{fact ? "Edit fact" : "New fact"}</Stack.Title>
      <SheetEdits busy={busy} canSave={fields.key !== "" && fields.value !== "" && !(fact && namesake)} onSave={() => void save()} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        <SectionTitle style={title}>Name</SectionTitle>
        <TextInput
          {...typed}
          value={draft.key}
          onChangeText={(key) => change({ key })}
          placeholder="Airline"
          maxLength={120}
          autoFocus={!fact}
          returnKeyType="next"
          onSubmitEditing={() => value.current?.focus()}
          accessibilityLabel="Name"
          style={[field, styles.name]}
        />
        <SectionTitle style={title}>What to remember</SectionTitle>
        <TextInput
          {...typed}
          ref={value}
          value={draft.value}
          onChangeText={(value) => change({ value })}
          placeholder="Qantas, aisle seat near the front"
          maxLength={500}
          multiline
          scrollEnabled={false}
          accessibilityLabel="What to remember"
          style={[field, styles.value]}
        />
        <View style={styles.row}>
          <Text style={[styles.label, styles.about, { color: theme.ink }]}>About</Text>
          <MessageMenuView
            opensOnTap
            label={`About, ${FACT_CATEGORIES[draft.category]}`}
            actions={(Object.keys(FACT_CATEGORIES) as FactCategory[]).map((id) => ({ id, title: FACT_CATEGORIES[id], checked: id === draft.category }))}
            onAction={({ nativeEvent }) => change({ category: nativeEvent.id as FactCategory })}>
            <View style={styles.menu} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
              <Text style={[styles.label, { color: theme.tintInk }]}>{FACT_CATEGORIES[draft.category]}</Text>
              <ChevronDown size={15} color={theme.tintInk} />
            </View>
          </MessageMenuView>
        </View>
        <FadingText style={[styles.note, { color: theme.ink2 }]}>
          {namesake
            ? `You already have "${namesake.key}" there: ${namesake.value}. ${fact ? "Choose another name to save this one." : "Saving this replaces it."}`
            : fact
              ? `${source ? `${source.name} saved this` : "Last changed"} ${listTime(fact.updated_at)}.`
              : "All your agents know it from their next reply or job on."}
        </FadingText>
        {error ? <FadingText accessibilityRole="alert" style={[styles.error, { color: theme.danger }]}>{error}</FadingText> : null}
        {fact ? (
          <Pressable onPress={() => confirmDeleteFact(fact, () => router.back())} disabled={busy} accessibilityRole="button" style={({ pressed }) => [styles.remove, (pressed || busy) && styles.pressed]}>
            <Text style={[styles.label, { color: theme.danger }]}>Delete fact</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 22, paddingBottom: 32 },
  message: { paddingTop: 22, gap: 24, alignItems: "flex-start" },
  title: { marginTop: 24, marginBottom: 6, paddingHorizontal: 0, fontSize: 15 },
  field: { fontSize: 16, lineHeight: 23, paddingHorizontal: 0, paddingTop: 6, paddingBottom: 12, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth },
  name: { fontSize: 22, lineHeight: 28, fontWeight: "600" },
  value: { minHeight: 88, textAlignVertical: "top" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 54, marginTop: 8 },
  label: { fontSize: 16, lineHeight: 21 },
  about: { flex: 1 },
  menu: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, minWidth: 44 },
  note: { fontSize: 14, lineHeight: 19 },
  error: { fontSize: 14, lineHeight: 19, marginTop: 16 },
  remove: { alignSelf: "flex-start", justifyContent: "center", minHeight: 44, marginTop: 20 },
  pressed: { opacity: 0.5 },
});
