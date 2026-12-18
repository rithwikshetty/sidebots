import Animated, { useAnimatedStyle, withTiming } from "react-native-reanimated";
import { ChevronRight } from "lucide-react-native";
import { EASE } from "@/lib/motion";
import { useTheme } from "@/lib/theme";

/** The arrow by a line that opens what it stands for, which turns down as that opens and back as it closes. */
export function Turning({ open }: { open: boolean }) {
  const theme = useTheme();
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: withTiming(open ? "90deg" : "0deg", EASE) }] }));
  return (
    <Animated.View style={turn}>
      <ChevronRight size={16} color={theme.ink2} />
    </Animated.View>
  );
}
