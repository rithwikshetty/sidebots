import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "@/lib/theme";

export function Choices<Id extends string>({
  options,
  value,
  onChange,
}: {
  options: Partial<Record<Id, string>>;
  value: Id;
  onChange: (value: Id) => void;
}) {
  const theme = useTheme();
  const ids = Object.keys(options) as Id[];
  return (
    <View style={styles.choices}>
      {ids.map((id) => (
        <Pressable key={id} onPress={() => onChange(id)} accessibilityRole="button" accessibilityState={{ selected: id === value }} style={[styles.choice, { borderBottomColor: id === value ? theme.tintInk : "transparent" }]}>
          <Text maxFontSizeMultiplier={1.3} style={[styles.choiceText, { color: id === value ? theme.ink : theme.ink2 }]}>{options[id]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: "row", gap: 4 },
  choice: { flex: 1, minHeight: 44, paddingVertical: 6, borderBottomWidth: 2, alignItems: "center", justifyContent: "center" },
  choiceText: { textAlign: "center", fontSize: 15, fontWeight: "600" },
});
