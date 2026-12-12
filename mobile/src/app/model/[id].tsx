import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Check } from "lucide-react-native";
import { PROVIDERS, effortMoved, runsFast, selectionWords, type AgentWithLatest, type Offered, type Provider } from "@server/contract";
import { BarButton } from "@/components/BarButton";
import { BrandLogo } from "@/components/BrandLogo";
import { Choices } from "@/components/Choices";
import { Section } from "@/components/Section";
import { problem } from "@/lib/alerts";
import { changeAgent, loadUsage, useAgent, useUsage, type AgentChanges } from "@/lib/state";
import { MOVE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

const SPEEDS = { standard: "Standard", fast: "Fast" };

export default function ModelDrawer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useAgent(id);
  return agent ? <Model agent={agent} /> : null;
}

/** Choices apply to the next turn. Switching providers keeps the effort when the new provider supports it. */
function Model({ agent }: { agent: AgentWithLatest }) {
  const theme = useTheme();
  const router = useRouter();
  // The providers the person has set up, which the computer lists with how each is signed in to.
  const providers = (useUsage()?.accounts ?? []).map((account) => account.provider);
  useEffect(() => {
    loadUsage().catch(() => {});
  }, []);
  // The provider whose models are listed, which starts as the agent's own.
  const [listed, setListed] = useState(agent.provider);
  const provider: Offered = PROVIDERS[listed];
  const own = listed === agent.provider;
  const change = (changes: AgentChanges) => void changeAgent(agent.id, changes).catch((failure) => problem("Couldn't change that", failure));
  const pick = (model: AgentWithLatest["model"]) => change(own ? { model } : { provider: listed, model, effort: effortMoved(listed, agent.effort) });
  return (
    <ScrollView style={{ backgroundColor: theme.bg }} contentContainerStyle={styles.page}>
      <View style={styles.provider}>
        <BrandLogo logo={PROVIDERS[agent.provider].logo} size={24} />
        <View style={styles.selection}>
          <Text numberOfLines={1} accessibilityRole="header" style={[styles.name, { color: theme.ink }]}>{agent.name}</Text>
          <Text style={[styles.current, { color: theme.ink2 }]}>{selectionWords(agent).join(" · ")}</Text>
        </View>
        <BarButton label="Done" strong onPress={() => router.back()} />
      </View>
      {providers.length > 1 ? (
        <Animated.View entering={SHOW} layout={MOVE} style={[styles.providers, { backgroundColor: theme.field }]}>
          <Choices options={Object.fromEntries(providers.map((each) => [each, PROVIDERS[each].name])) as Partial<Record<Provider, string>>} value={listed} onChange={setListed} plain />
        </Animated.View>
      ) : null}
      <Section title={provider.name + " model"} note={own ? undefined : `Choose a model to switch ${agent.name} to ${provider.name} on the next message.`}>
        <Options options={provider.models} value={own ? agent.model : undefined} onChange={pick} />
      </Section>
      {own ? (
        <Section
          title="Reasoning effort"
          note="Higher effort can take longer and use more credit. Each model stops at its highest supported level.">
          <Options grid options={provider.efforts} value={agent.effort} onChange={(effort) => change({ effort })} />
        </Section>
      ) : null}
      {own && provider.fast.includes(agent.model) ? (
        <Section title="Speed" note={runsFast(agent) ? "Fast uses more of your plan or API credit." : undefined}>
          <Choices options={SPEEDS} value={runsFast(agent) ? "fast" : "standard"} onChange={(speed) => change({ fast: speed === "fast" })} plain />
        </Section>
      ) : null}
    </ScrollView>
  );
}

function Options<Id extends string>({ options, value, onChange, grid = false }: {
  options: Partial<Record<Id, string>>;
  value: Id | undefined;
  onChange: (value: Id) => void;
  grid?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={grid ? styles.grid : styles.list}>
      {(Object.keys(options) as Id[]).map((id) => {
        const selected = id === value;
        return (
          <Pressable
            key={id}
            onPress={() => !selected && onChange(id)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            style={({ pressed }) => [
              styles.row,
              grid && styles.cell,
              selected && { backgroundColor: grid ? theme.tint : theme.raised },
              pressed && !selected && { backgroundColor: theme.line },
            ]}>
            <Text style={[grid ? styles.effort : styles.model, { color: grid && selected ? theme.onTint : theme.ink }, selected && styles.selected]}>{options[id]}</Text>
            {selected && !grid ? <Check size={18} strokeWidth={2.5} color={theme.tintInk} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 36 },
  provider: { flexDirection: "row", alignItems: "center", gap: 12 },
  selection: { flex: 1, gap: 2 },
  name: { fontSize: 20, fontWeight: "700" },
  current: { fontSize: 14, lineHeight: 19 },
  providers: { marginTop: 16, borderRadius: 16, borderCurve: "continuous" },
  list: { padding: 4 },
  grid: { padding: 4, flexDirection: "row", flexWrap: "wrap", gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, borderRadius: 12, borderCurve: "continuous" },
  cell: { flexBasis: "30%", flexGrow: 1, paddingHorizontal: 4, justifyContent: "center" },
  effort: { fontSize: 15, textAlign: "center", flexShrink: 1 },
  model: { flex: 1, fontSize: 16, lineHeight: 21 },
  selected: { fontWeight: "600" },
});
