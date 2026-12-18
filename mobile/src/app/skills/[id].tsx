import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ChevronRight, Search } from "lucide-react-native";
import type { AgentWithLatest, Skill } from "@server/contract";
import { matchingSkills, withSkill } from "@client/skills";
import { Markdown } from "@/components/Markdown";
import { Rule, Section } from "@/components/Section";
import { SheetDone, TYPING_SCROLL } from "@/components/SheetBar";
import { haptics } from "@/lib/haptics";
import { EASE, HIDE, MOVE, SHOW } from "@/lib/motion";
import { loadSkill, loadSkills, updateDraft, useAgent } from "@/lib/state";
import { useTheme } from "@/lib/theme";

export default function SkillsDrawer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useAgent(id);
  return agent ? <Skills agent={agent} /> : null;
}

/**
 * The skills an agent works with: the ones it wrote itself, then the ones its
 * provider's app has on the computer. Each opens to the steps it follows, and
 * Use asks for it in the message field, for the person to finish and send.
 */
function Skills({ agent }: { agent: AgentWithLatest }) {
  const theme = useTheme();
  const [skills, setSkills] = useState<Skill[]>();
  const [failed, setFailed] = useState<string>();
  const [search, setSearch] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let showing = true;
    loadSkills(agent.id).then(
      (loaded) => showing && setSkills(loaded),
      (failure: Error) => showing && setFailed(failure.message),
    );
    return () => {
      showing = false;
    };
  }, [agent.id, tries]);
  const retry = () => {
    setFailed(undefined);
    setTries((count) => count + 1);
  };
  const found = matchingSkills(skills ?? [], search);
  const list = (own: boolean) =>
    found.filter((skill) => skill.own === own).map((skill, index) => (
      <View key={skill.id}>
        {index ? <Rule /> : null}
        <SkillRow agentId={agent.id} skill={skill} />
      </View>
    ));
  const learned = list(true);
  const installed = list(false);
  return (
    <>
      <Stack.Title>{`${agent.name}'s skills`}</Stack.Title>
      <SheetDone />
      <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: theme.bg }} contentContainerStyle={styles.page} {...TYPING_SCROLL}>
        {failed && !skills ? (
          <View style={styles.empty}>
            <Text style={[styles.note, { color: theme.ink2 }]}>{failed}</Text>
            <Pressable onPress={retry} accessibilityRole="button" hitSlop={10}>
              <Text style={[styles.action, { color: theme.tintInk }]}>Try again</Text>
            </Pressable>
          </View>
        ) : !skills ? (
          <ActivityIndicator accessibilityLabel="Loading skills" color={theme.ink2} style={styles.empty} />
        ) : !skills.length ? (
          <View style={styles.empty}>
            <Text style={[styles.name, { color: theme.ink }]}>No skills yet</Text>
            <Text style={[styles.note, { color: theme.ink2 }]}>After a piece of work you'd want done the same way again, ask {agent.name} to save it as a skill.</Text>
          </View>
        ) : (
          <>
            <View style={[styles.search, { backgroundColor: theme.field }]}>
              <Search size={17} color={theme.ink2} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Search skills"
                placeholderTextColor={theme.ink2}
                accessibilityLabel="Search skills"
                selectionColor={theme.tintInk}
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="while-editing"
                returnKeyType="search"
                style={[styles.searchText, { color: theme.ink }]}
              />
            </View>
            {learned.length ? <Section title="Learned from working with you">{learned}</Section> : null}
            {installed.length ? <Section title="On your computer">{installed}</Section> : null}
            {found.length ? null : <Text style={[styles.note, styles.empty, { color: theme.ink2 }]}>No skill matches "{search.trim()}".</Text>}
          </>
        )}
      </ScrollView>
    </>
  );
}

function SkillRow({ agentId, skill }: { agentId: string; skill: Skill }) {
  const theme = useTheme();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<string>();
  const turned = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", EASE) }] }));
  const toggle = () => {
    haptics.select();
    setOpen(!open);
    if (!open && steps === undefined) void loadSkill(agentId, skill.id).then(setSteps, (failure: Error) => setSteps(failure.message));
  };
  const use = () => {
    haptics.select();
    updateDraft(agentId, ({ text }) => ({ text: withSkill(text, skill) }));
    router.back();
  };
  return (
    <Animated.View layout={MOVE}>
      <View style={styles.row}>
        <Pressable onPress={toggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityHint="Shows the steps it follows" style={({ pressed }) => [styles.about, { opacity: pressed ? 0.5 : 1 }]}>
          <Animated.View style={[styles.chevron, turned]}>
            <ChevronRight size={16} strokeWidth={2} color={theme.ink2} />
          </Animated.View>
          <View style={styles.words}>
            <Text style={[styles.name, { color: theme.ink }]}>{skill.name}</Text>
            <Text numberOfLines={open ? undefined : 2} style={[styles.note, { color: theme.ink2 }]}>
              {skill.description}
            </Text>
          </View>
        </Pressable>
        <Pressable onPress={use} accessibilityRole="button" accessibilityLabel={`Use ${skill.name}`} style={({ pressed }) => [styles.use, { backgroundColor: theme.field, opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.action, { color: theme.tintInk }]}>Use</Text>
        </Pressable>
      </View>
      {open ? (
        <Animated.View entering={SHOW} exiting={HIDE} style={[styles.steps, { borderLeftColor: theme.line }]}>
          {steps === undefined ? <ActivityIndicator accessibilityLabel="Loading the steps" color={theme.ink2} /> : <Markdown text={steps} on="page" />}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 36 },
  empty: { paddingVertical: 40, gap: 8, alignItems: "center" },
  search: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 14, borderCurve: "continuous" },
  searchText: { flex: 1, fontSize: 16, paddingVertical: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
  about: { flex: 1, flexDirection: "row", gap: 8, minHeight: 44, paddingVertical: 4 },
  chevron: { alignSelf: "flex-start", marginTop: 2 },
  words: { flex: 1, gap: 2 },
  name: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
  note: { fontSize: 14, lineHeight: 20 },
  use: { minHeight: 36, minWidth: 60, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 18, borderCurve: "continuous" },
  action: { fontSize: 15, fontWeight: "600" },
  steps: { borderLeftWidth: 2, marginLeft: 7, paddingLeft: 15, marginTop: 4, marginBottom: 12 },
});
