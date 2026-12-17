import { Pressable, StyleSheet, Text } from "react-native";
import { useRouter } from "expo-router";
import { ChevronDown } from "lucide-react-native";
import { PROVIDERS, selectionWords, type AgentWithLatest } from "@server/contract";
import { BrandLogo } from "@/components/BrandLogo";
import { useCatalogs } from "@/lib/state";
import { useTheme } from "@/lib/theme";

export function ModelButton({ agent, display = "full" }: { agent: AgentWithLatest; display?: "icon" | "short" | "full" }) {
  const theme = useTheme();
  const router = useRouter();
  const compact = display === "icon";
  const [model, effort, fast] = selectionWords(agent, undefined, useCatalogs());
  const name = display === "short" ? model.replace(/^(Claude |GPT-[\d.]+ )/, "").replace(/ [\d.]+$/, "") : model;
  return (
    <Pressable
      onPress={() => router.push(`/model/${agent.id}`)}
      accessibilityRole="button"
      accessibilityLabel={`Model: ${model}, ${effort} effort${fast ? ", fast" : ""}`}
      accessibilityHint="Change model, effort or speed"
      hitSlop={4}
      style={({ pressed }) => [styles.model, !compact && styles.expanded, { backgroundColor: pressed ? theme.line : compact ? "transparent" : theme.field }]}>
      <BrandLogo logo={PROVIDERS[agent.provider].logo} size={compact ? 18 : 16} />
      {compact ? null : (
        <>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} maxFontSizeMultiplier={1.3} style={[styles.modelName, { color: theme.ink }]}>
            {name}
            <Text style={{ color: theme.ink2 }}>{` · ${effort}${fast ? " · Fast" : ""}`}</Text>
          </Text>
          <ChevronDown size={14} color={theme.ink2} />
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  model: { minWidth: 36, height: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", borderRadius: 18 },
  expanded: { paddingHorizontal: 10, gap: 6, flexShrink: 1 },
  modelName: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
});
