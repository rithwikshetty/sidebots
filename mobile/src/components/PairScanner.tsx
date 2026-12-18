import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useCameraPermissions } from "expo-camera";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft, Link } from "lucide-react-native";
import { CameraPreview } from "@/components/CameraPreview";
import { FadingText } from "@/components/FadingText";
import { IconButton } from "@/components/IconButton";
import { readPairingLink } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { useTheme } from "@/lib/theme";

type Target = NonNullable<ReturnType<typeof readPairingLink>>;

const NOT_A_CODE = "That isn't a Sidebots pairing code.";
// How long before a code the camera still sees is tried again.
const RETRY_MS = 3000;

/**
 * The scanner that pairs the phone with a computer, laid out as the chat's
 * camera: the preview on black, reading the code Sidebots shows on the computer,
 * with one line under it that says what to do or what went wrong. Back, above
 * the preview, returns to the screen before. The link button beside it asks
 * for the code as its link instead, in the system's own prompt. When the
 * camera is refused, a button in its place opens Settings. `computer` is what
 * its words call the computer, `opened` is the code of a link the screen was
 * opened with, which pairs at once, and `onPair` uses a code and leaves.
 */
export function PairScanner({ computer, opened, onPair }: { computer: string; opened?: Target; onPair: (target: Target) => Promise<void> }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const [permission, askForCamera] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The camera reports the code it sees many times a second, and each code is tried once in a while.
  const tried = useRef<string | null>(null);

  async function pair(target: Target | null) {
    if (busy) return;
    if (!target) return setError(NOT_A_CODE);
    setBusy(true);
    setError(null);
    try {
      // The screen stays busy until the one that follows takes its place.
      await onPair(target);
      haptics.paired();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
      setBusy(false);
    }
  }

  function scanned(data: string) {
    if (data === tried.current) return;
    tried.current = data;
    setTimeout(() => {
      if (tried.current === data) tried.current = null;
    }, RETRY_MS);
    void pair(readPairingLink(data));
  }

  function enterLink() {
    Alert.prompt(
      "Enter a link",
      `Paste the link under the code on ${computer}.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Pair", isPreferred: true, onPress: (link?: string) => void pair(readPairingLink(link ?? "")) },
      ],
      "plain-text",
      "",
      "url",
    );
  }

  const openLink = useEffectEvent((target: Target) => void pair(target));
  const host = opened?.host;
  const code = opened?.code;
  useEffect(() => {
    if (!host || !code) return;
    const frame = requestAnimationFrame(() => openLink({ host, code }));
    return () => cancelAnimationFrame(frame);
  }, [host, code]);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) void askForCamera();
  }, [permission, askForCamera]);

  const noCamera = permission !== null && !permission.granted && !permission.canAskAgain;
  const prompt = noCamera
    ? `Allow Sidebots to use the camera in Settings to scan the code on ${computer}, or enter its link.`
    : `Scan the code Sidebots shows on ${computer}. It's under Pair a phone.`;
  const line = error ?? prompt;

  return (
    <View style={[styles.screen, { backgroundColor: theme.viewer, paddingBottom: insets.bottom + 12 }]}>
      <View style={[styles.bar, { paddingTop: insets.top + 8, marginLeft: controls }]}>
        <IconButton icon={ChevronLeft} label="Back" variant="overlay" size={40} iconSize={22} disabled={busy} onPress={() => router.back()} />
        <IconButton icon={Link} label="Enter a link instead" variant="overlay" size={40} iconSize={19} disabled={busy} onPress={enterLink} />
      </View>
      <View style={styles.stage}>
        {permission?.granted ? (
          <CameraPreview backdrop={theme.viewerControl} onScanned={scanned}>
            {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} color={theme.viewerInk} /> : null}
          </CameraPreview>
        ) : noCamera ? (
          <View style={styles.refused}>
            <Pressable
              onPress={() => void Linking.openSettings()}
              accessibilityRole="button"
              style={({ pressed }) => [styles.settings, { backgroundColor: theme.viewerInk, opacity: pressed ? 0.85 : 1 }]}>
              <Text style={[styles.settingsText, { color: theme.viewer }]}>Open Settings</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      {/* Room for two lines, so the preview keeps its size whatever the line says. */}
      <View style={styles.notice}>
        <FadingText style={[styles.line, { color: theme.viewerInk }]}>{line}</FadingText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 12 },
  stage: { flex: 1, paddingHorizontal: 12 },
  refused: { flex: 1, alignItems: "center", justifyContent: "center" },
  settings: { minHeight: 48, paddingHorizontal: 20, borderRadius: 999, justifyContent: "center" },
  settingsText: { fontSize: 16, fontWeight: "600" },
  notice: { minHeight: 72, justifyContent: "center", paddingHorizontal: 24, paddingTop: 12 },
  line: { textAlign: "center", fontSize: 15, lineHeight: 20 },
});
