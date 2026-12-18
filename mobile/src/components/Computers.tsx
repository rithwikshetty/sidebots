import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Check, Laptop, Unplug } from "lucide-react-native";
import { Computer } from "@/components/Computer";
import { IconButton } from "@/components/IconButton";
import { Rule } from "@/components/Section";
import { problem } from "@/lib/alerts";
import { disconnectComputer, switchComputer, type Computer as Saved } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/**
 * The computers this phone has paired with, as rows. The one at `active`
 * says whether the phone reaches it and is ticked. A tap on another switches
 * to it, for which the app loads again with that computer's agents, and the
 * button beside it disconnects from it, after asking.
 */
export function Computers({ computers, active }: { computers: Saved[]; active?: string | null }) {
  const theme = useTheme();
  // The computer being switched to, until the app loads again, or disconnected from.
  const [busy, setBusy] = useState<string | null>(null);
  const go = ({ id, machine }: Saved) => {
    haptics.select();
    setBusy(id);
    switchComputer(id).catch((failure) => {
      setBusy(null);
      problem(`Couldn't switch to ${machine}`, failure);
    });
  };
  const disconnect = ({ id }: Saved, untold = false) => {
    setBusy(id);
    return disconnectComputer(id, untold).finally(() => setBusy(null));
  };
  const confirmDisconnect = (computer: Saved) => {
    const { machine } = computer;
    const alone = (failure: unknown) =>
      Alert.alert(`Couldn't tell ${machine}`, `${failure instanceof Error ? failure.message : "Something went wrong."} If you disconnect anyway, ${machine} lists this phone until you remove it there.`, [
        { text: "Cancel", style: "cancel" },
        { text: "Disconnect anyway", style: "destructive", onPress: () => void disconnect(computer, true).catch((reason) => problem(`Couldn't disconnect from ${machine}`, reason)) },
      ]);
    Alert.alert(`Disconnect from ${machine}?`, "Its agents and their chats stay on it. To reach them from this phone again, pair it with a new code.", [
      { text: "Cancel", style: "cancel" },
      { text: "Disconnect", style: "destructive", onPress: () => void disconnect(computer).catch(alone) },
    ]);
  };
  return computers.map((computer, index) => (
    <Animated.View key={computer.id} entering={SHOW} exiting={HIDE} layout={MOVE}>
      {index > 0 ? <Rule /> : null}
      {computer.id === active ? (
        <View accessible accessibilityState={{ selected: true }} style={styles.row}>
          <Computer />
          <Check size={20} strokeWidth={2.5} color={theme.tintInk} />
        </View>
      ) : (
        <View style={styles.other}>
          <Pressable
            onPress={() => go(computer)}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel={computer.machine}
            accessibilityHint="Switches to this computer"
            accessibilityState={{ busy: busy === computer.id, disabled: busy !== null }}
            style={({ pressed }) => [styles.row, styles.switch, { backgroundColor: pressed ? theme.line : "transparent", opacity: busy && busy !== computer.id ? 0.5 : 1 }]}>
            <Laptop size={22} strokeWidth={2} color={theme.ink} />
            <View style={styles.text}>
              <Text numberOfLines={2} style={[styles.name, { color: theme.ink }]}>{computer.machine}</Text>
              <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.host, { color: theme.ink2 }]}>{computer.host}</Text>
            </View>
          </Pressable>
          {busy === computer.id ? (
            <ActivityIndicator color={theme.ink2} style={styles.busy} />
          ) : (
            <IconButton icon={Unplug} label={`Disconnect from ${computer.machine}`} size={44} hitSlop={0} color={theme.ink2} disabled={busy !== null} onPress={() => confirmDisconnect(computer)} />
          )}
        </View>
      )}
    </Animated.View>
  ));
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: 4, paddingVertical: 10 },
  other: { flexDirection: "row", alignItems: "center" },
  switch: { flex: 1 },
  busy: { width: 44, height: 44 },
  text: { flex: 1, gap: 3 },
  name: { fontSize: 17, lineHeight: 22 },
  host: { fontSize: 14, lineHeight: 18 },
});
