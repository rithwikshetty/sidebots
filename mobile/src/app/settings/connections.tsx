import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useNavigation } from "expo-router";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import type { Connected } from "@server/contract";
import { BrandLogo } from "@/components/BrandLogo";
import { FadingText } from "@/components/FadingText";
import { Rule, Section } from "@/components/Section";
import { SheetDone } from "@/components/SheetBar";
import { confirmRemoveConnection, problem } from "@/lib/alerts";
import { ApiError, UPDATE } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { SHOW } from "@/lib/motion";
import { connect, loadConnections, useConnections, useSignIn } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/**
 * The apps the person's agents can use as them, which Settings opens, and
 * Today opens as a sheet of its own with Done:
 * each with its logo and what connecting it lets the agents do, or the account it is
 * connected as, and a button that connects it through the app's own sign-in
 * or removes it. It opens on what the phone last had, and what the computer
 * then says fades in.
 */
export default function ConnectionsPage() {
  const theme = useTheme();
  const first = useNavigation().getState()?.index === 0;
  const connections = useConnections();
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    loadConnections().catch((reason) => {
      // A Sidebots on the computer that has no connections answers that it has no such thing.
      if (reason instanceof ApiError && reason.status === 404) return setFailure(`${UPDATE.computer} to connect your apps.`);
      setFailure(reason instanceof Error ? reason.message : "Something went wrong.");
    });
  }, []);
  return (
    <>
      <Stack.Title>Connections</Stack.Title>
      {first ? <SheetDone /> : null}
      <LayoutAnimationConfig skipEntering>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
          {connections ? (
            <Animated.View entering={SHOW}>
              <Section note="An app you connect is there for all your agents. You sign in on the app's own page, and what it gives Sidebots stays on your computer.">
                {connections.map((connected, index) => (
                  <View key={connected.connection}>
                    {index > 0 ? <Rule /> : null}
                    <ConnectionRow connected={connected} />
                  </View>
                ))}
              </Section>
            </Animated.View>
          ) : failure ? (
            <FadingText style={[styles.failure, { color: theme.ink2 }]}>{failure}</FadingText>
          ) : null}
        </ScrollView>
      </LayoutAnimationConfig>
    </>
  );
}

/** One app: its logo, its name, what connecting it allows or the account it is connected as, and Connect or Remove. */
function ConnectionRow({ connected }: { connected: Connected }) {
  const theme = useTheme();
  const active = useSignIn();
  const waiting = active?.connection === connected.connection ? active : null;
  const disabled = !!active && !waiting?.cancel && !connected.account;
  const onPress = () => {
    haptics.select();
    if (connected.account) return confirmRemoveConnection(connected);
    if (waiting) return waiting.cancel?.();
    connect(connected.connection)
      .catch((reason) => problem("Couldn't connect", reason));
  };
  return (
    <View style={styles.row}>
      <BrandLogo logo={connected.logo} size={LOGO} />
      <View style={styles.about}>
        <Text style={[styles.name, { color: theme.ink }]}>{connected.name}</Text>
        <FadingText style={[styles.note, { color: theme.ink2 }]}>{waiting?.status ?? (connected.account ? `Connected as ${connected.account}` : connected.allows)}</FadingText>
      </View>
      <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" hitSlop={10} style={({ pressed }) => ({ opacity: pressed || disabled ? 0.6 : 1 })}>
        <FadingText style={[styles.action, { color: connected.account ? theme.danger : theme.tintInk }]}>{waiting ? "Cancel" : connected.account ? "Remove" : "Connect"}</FadingText>
      </Pressable>
    </View>
  );
}

const LOGO = 28;

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 32 },
  failure: { fontSize: 15, lineHeight: 20, marginTop: 24, paddingHorizontal: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 4, paddingVertical: 14 },
  about: { flex: 1, gap: 3 },
  name: { fontSize: 16, lineHeight: 21 },
  note: { fontSize: 14, lineHeight: 19 },
  action: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
});
