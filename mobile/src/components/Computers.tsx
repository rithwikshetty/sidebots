import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Check, Laptop } from "lucide-react-native";
import { Computer } from "@/components/Computer";
import { Rule } from "@/components/Section";
import { problem } from "@/lib/alerts";
import { switchComputer, type Computer as Saved } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/**
 * The computers this phone has paired with, as rows. The one at `active`
 * says whether the phone reaches it and is ticked. A tap on another switches
 * to it, for which the app loads again with that computer's agents.
 */
export function Computers({ computers, active }: { computers: Saved[]; active?: string | null }) {
  const theme = useTheme();
  // The computer the app is on its way to, until it loads again.
  const [going, setGoing] = useState<string | null>(null);
  const go = ({ id, machine }: Saved) => {
    haptics.select();
    setGoing(id);
    switchComputer(id).catch((failure) => {
      setGoing(null);
      problem(`Couldn't switch to ${machine}`, failure);
    });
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
        <Pressable
          onPress={() => go(computer)}
          disabled={going !== null}
          accessibilityRole="button"
          accessibilityLabel={computer.machine}
          accessibilityHint="Switches to this computer"
          accessibilityState={{ busy: going === computer.id, disabled: going !== null }}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.line : "transparent", opacity: going && going !== computer.id ? 0.5 : 1 }]}>
          <Laptop size={22} strokeWidth={2} color={theme.ink} />
          <View style={styles.text}>
            <Text numberOfLines={2} style={[styles.name, { color: theme.ink }]}>{computer.machine}</Text>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.host, { color: theme.ink2 }]}>{computer.host}</Text>
          </View>
          {going === computer.id ? <ActivityIndicator color={theme.ink2} /> : null}
        </Pressable>
      )}
    </Animated.View>
  ));
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: 4, paddingVertical: 10 },
  text: { flex: 1, gap: 3 },
  name: { fontSize: 17, lineHeight: 22 },
  host: { fontSize: 14, lineHeight: 18 },
});
