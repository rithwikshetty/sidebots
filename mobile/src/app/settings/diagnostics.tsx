import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack } from "expo-router";
import { checkDiagnostics, type DiagnosticAction, type DiagnosticsView } from "@client/diagnostics";
import { Rule, Section } from "@/components/Section";
import { TextButton } from "@/components/TextButton";
import { problem } from "@/lib/alerts";
import { request } from "@/lib/api";
import { useTheme } from "@/lib/theme";

export default function DiagnosticsPage() {
  const theme = useTheme();
  const [data, setData] = useState<DiagnosticsView | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const compact = data?.compact;
  const pending = useRef(false);

  function load(action?: DiagnosticAction) {
    if (pending.current) return;
    pending.current = true;
    checkDiagnostics(request, action).then(
      (view) => {
        setData(view);
        setFailure(null);
      },
      (reason) => {
        if (action) problem(action.failed, reason);
        else setFailure(reason instanceof Error ? reason.message : "Couldn't load diagnostics.");
      },
    ).finally(() => {
      pending.current = false;
      setBusy(false);
    });
  }
  useEffect(() => load(), []);

  function refresh(action?: DiagnosticAction) {
    setBusy(true);
    load(action);
  }

  function ask(action: DiagnosticAction) {
    Alert.alert(action.title, action.message, [
      { text: "Cancel", style: "cancel" },
      { text: action.action, style: action.destructive ? "destructive" : "default", onPress: () => void refresh(action) },
    ]);
  }

  return (
    <>
      <Stack.Title>Diagnostics</Stack.Title>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
        <View style={styles.line}>
          <Text style={[styles.note, { color: theme.ink2 }]}>{data?.checked}</Text>
          {busy ? <ActivityIndicator /> : <TextButton label="Refresh" onPress={() => void refresh()} />}
        </View>
        {failure && <Text accessibilityRole="alert" style={[styles.note, { color: theme.danger }]}>{failure}</Text>}
        {data && (
          <>
            <Section title="Active work" note={data.active.length ? undefined : "Nothing is running."}>
              {data.active.map(({ id, agent, detail, stop }, index) => (
                <View key={id}>
                  {index > 0 && <Rule />}
                  <View style={styles.line}>
                    <View style={styles.about}>
                      <Text style={[styles.name, { color: theme.ink }]}>{agent}</Text>
                      <Text style={[styles.note, { color: theme.ink2 }]}>{detail}</Text>
                    </View>
                    {stop && (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${agent}’s run`} disabled={busy} hitSlop={10} onPress={() => ask(stop)} style={({ pressed }) => ({ opacity: pressed || busy ? 0.6 : 1 })}>
                        <Text style={[styles.name, { color: theme.danger }]}>Stop</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              ))}
            </Section>
            <Section title="Server and storage">
              {Object.entries(data.facts).map(([label, value]) => (
                <View key={label} style={styles.line}>
                  <Text style={[styles.name, { color: theme.ink2 }]}>{label}</Text>
                  <Text style={[styles.value, { color: theme.ink }]}>{value}</Text>
                </View>
              ))}
              {compact && !busy && (
                <View style={styles.line}>
                  <TextButton label="Compact database" onPress={() => ask(compact)} />
                </View>
              )}
            </Section>
            <Section title="Recent failures" note={data.failures.length ? undefined : "No recent failures."}>
              {data.failures.map(({ id, agent, when, reason }, index) => (
                <View key={id}>
                  {index > 0 && <Rule />}
                  <View style={styles.failure}>
                    <Text style={[styles.name, { color: theme.ink }]}>{`${agent} · ${when}`}</Text>
                    <Text selectable style={[styles.note, { color: theme.ink2 }]}>{reason}</Text>
                  </View>
                </View>
              ))}
            </Section>
          </>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 32 },
  line: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 4, paddingVertical: 10, minHeight: 44 },
  about: { flex: 1, gap: 3 },
  failure: { gap: 4, paddingHorizontal: 4, paddingVertical: 12 },
  name: { fontSize: 16, lineHeight: 21, flexShrink: 1 },
  value: { fontSize: 16, lineHeight: 21, fontVariant: ["tabular-nums"] },
  note: { fontSize: 14, lineHeight: 19, flexShrink: 1 },
});
