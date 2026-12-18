import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import Animated from "react-native-reanimated";
import { PinOff } from "lucide-react-native";
import { preview } from "@client/messages";
import { listTime } from "@client/time";
import { FadingText } from "@/components/FadingText";
import { IconButton } from "@/components/IconButton";
import { SheetDone } from "@/components/SheetBar";
import { problem } from "@/lib/alerts";
import { useToday } from "@/lib/layout";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { openChat } from "@/lib/push";
import { loadPinned, togglePin, useAgent, useOnline, usePinned } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/** The messages the person pinned in an agent's chat, the newest first. A tap on one closes the sheet with the chat at it. */
export default function PinsSheet() {
  const theme = useTheme();
  const { agent: agentId } = useLocalSearchParams<{ agent: string }>();
  const agent = useAgent(agentId);
  const pinned = usePinned(agentId);
  const online = useOnline();
  const today = useToday();
  const [state, setState] = useState<"loading" | "failed" | "loaded">("loading");
  useEffect(() => {
    if (online) loadPinned(agentId).then(() => setState("loaded"), () => setState("failed"));
  }, [agentId, online]);
  return (
    <>
      <Stack.Title>Pinned messages</Stack.Title>
      <SheetDone />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
        {[...pinned].sort((a, b) => b.order - a.order).map((message) => (
          <Animated.View key={message.id} exiting={HIDE} layout={MOVE} style={styles.row}>
            <Pressable
              onPress={() => openChat(agentId, message.id)}
              accessibilityRole="button"
              accessibilityHint="Opens the chat at this message"
              style={({ pressed }) => [styles.words, { opacity: pressed ? 0.5 : 1 }]}>
              <View style={styles.top}>
                <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>{message.sender === "person" ? "You" : agent?.name}</Text>
                <Text style={[styles.time, { color: theme.ink2 }]}>{listTime(message.created_at, today)}</Text>
              </View>
              <Text numberOfLines={4} style={[styles.text, { color: theme.ink }]}>{preview(message)}</Text>
            </Pressable>
            <IconButton size={44} icon={PinOff} label="Unpin" color={theme.ink2} onPress={() => void togglePin(agentId, message.id, false).catch((failure) => problem("Couldn't unpin it", failure))} />
          </Animated.View>
        ))}
        {pinned.length === 0 && state !== "loading" ? (
          <Animated.View entering={SHOW}>
            <FadingText style={[styles.empty, { color: theme.ink2 }]}>
              {state === "failed" ? "Couldn’t load your pinned messages." : "Nothing pinned. Tap the dots by a reply, or hold a message of yours, and choose Pin to keep it here."}
            </FadingText>
          </Animated.View>
        ) : null}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingLeft: 22, paddingRight: 10, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  words: { flex: 1, gap: 4, paddingVertical: 12 },
  top: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  name: { flexShrink: 1, fontSize: 15, fontWeight: "600" },
  time: { fontSize: 13, fontVariant: ["tabular-nums"] },
  text: { fontSize: 16, lineHeight: 22 },
  empty: { fontSize: 16, lineHeight: 22, marginTop: 12, paddingRight: 12 },
});
