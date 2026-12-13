import { Modal, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft, ChevronRight, RotateCcw, Trash2, X } from "lucide-react-native";
import { IconButton } from "@/components/IconButton";
import type { Picked } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { useTheme } from "@/lib/theme";

/**
 * One page of a scan, full screen on black, as the photo viewer shows a
 * photo, with what can be done to it below: move it a place earlier or later,
 * take it again, or delete it. `onMove` hears the page's new place, and the
 * review follows the page there.
 */
export function ScanReview({ pages, index, onClose, onMove, onRetake, onDelete }: {
  pages: readonly Picked[];
  index: number;
  onClose: () => void;
  onMove: (to: number) => void;
  onRetake: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const page = pages[index];
  if (!page) return null;
  const move = (to: number) => {
    haptics.select();
    onMove(to);
  };
  return (
    <Modal visible animationType={reduceMotion ? "none" : "fade"} presentationStyle="overFullScreen" transparent statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.screen, { backgroundColor: theme.viewer, paddingTop: insets.top + 6, paddingBottom: insets.bottom + 10 }]}>
        <View style={[styles.top, { marginLeft: controls }]}>
          <IconButton icon={X} label="Close" onPress={onClose} variant="overlay" iconSize={18} />
          <Text numberOfLines={1} style={[styles.title, { color: theme.viewerInk }]}>{`Page ${index + 1} of ${pages.length}`}</Text>
          <View style={styles.spacer} />
        </View>
        <Image source={{ uri: page.uri }} contentFit="contain" style={styles.page} accessibilityLabel={`Page ${index + 1}`} />
        <View style={styles.bar}>
          <IconButton icon={ChevronLeft} label="Move earlier" variant="overlay" size={44} iconSize={22} disabled={index === 0} onPress={() => move(index - 1)} />
          <IconButton icon={RotateCcw} label="Retake" variant="overlay" size={44} iconSize={20} onPress={onRetake} />
          <IconButton icon={Trash2} label="Delete page" variant="overlay" size={44} iconSize={20} onPress={onDelete} />
          <IconButton icon={ChevronRight} label="Move later" variant="overlay" size={44} iconSize={22} disabled={index === pages.length - 1} onPress={() => move(index + 1)} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, gap: 12 },
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  title: { flex: 1, textAlign: "center", fontWeight: "500", fontSize: 15, lineHeight: 20 },
  spacer: { width: 36 },
  page: { flex: 1, marginHorizontal: 12 },
  bar: { flexDirection: "row", justifyContent: "space-evenly", alignItems: "center", paddingTop: 4 },
});
