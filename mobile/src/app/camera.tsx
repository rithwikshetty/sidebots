import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import type { CameraView, CameraType } from "expo-camera";
import { File } from "expo-file-system";
import { router, useLocalSearchParams, useNavigation, usePreventRemove } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, SwitchCamera, X, Zap, ZapOff } from "lucide-react-native";
import { FILE_LIMIT_NOTICE } from "@client/files";
import { AttachmentTray, TRAY_HEIGHT } from "@/components/AttachmentTray";
import { CameraPreview } from "@/components/CameraPreview";
import { IconButton } from "@/components/IconButton";
import { cameraRequestLimit, pickedPhoto, settleCameraRequest, type Picked } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { useTheme } from "@/lib/theme";

const SHUTTER = 76;
const FAILED = "The photo wasn't taken. Try again.";
const BROKEN = "The camera couldn't start.";

/**
 * The camera, full screen over the chat: a live preview on black
 * that fades in once the camera is ready, Close and the flash above it, the
 * photos taken so far under it, and Add, the shutter and the switch between
 * the back and front cameras below. The shutter keeps the camera open and
 * adds each photo to the row, up to the room the message has left. Add hands
 * the photos to the composer and closes the camera. Closing it any other way
 * hands over nothing, and asks first once a photo has been taken. A camera that
 * can't start says so and offers to try again, keeping the photos taken so far.
 */
export default function Camera() {
  const theme = useTheme();
  const { request: id } = useLocalSearchParams<{ request?: string }>();
  // Read once: a camera opened for no request has nothing to hand photos to.
  const [limit] = useState(() => cameraRequestLimit(id));
  useEffect(() => () => settleCameraRequest(id, []), [id]);

  if (limit === undefined) {
    return (
      <View style={[styles.screen, styles.empty, { backgroundColor: theme.viewer }]}>
        <Text style={[styles.notice, { color: theme.viewerInk }]}>The camera isn&apos;t open for a message.</Text>
        <IconButton icon={X} label="Close" variant="overlay" size={40} iconSize={20} onPress={() => router.back()} />
      </View>
    );
  }
  return <Viewfinder id={id} limit={limit} />;
}

function Viewfinder({ id, limit }: { id: string | undefined; limit: number }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const navigation = useNavigation();
  const camera = useRef<CameraView>(null);
  const leaving = useRef(false);
  const shooting = useRef(false);
  // Each switch or retry starts a fresh camera, which says again when it is ready.
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  const [facing, setFacing] = useState<CameraType>("back");
  const [flash, setFlash] = useState(false);
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [photos, setPhotos] = useState<Picked[]>([]);
  const count = photos.length;
  const full = count >= limit;
  const live = ready && !broken;
  const notice = broken ? BROKEN : failed ? FAILED : full ? FILE_LIMIT_NOTICE : null;

  // With photos taken, anything that would close the camera asks first.
  const [released, setReleased] = useState(false);
  const disablePrevention = usePreventRemove(count > 0 && !released, ({ repeat }) => {
    Alert.alert(count === 1 ? "Discard 1 photo?" : `Discard ${count} photos?`, "They haven't been added to your message.", [
      { text: "Keep taking photos", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => {
          setReleased(true);
          repeat();
        },
      },
    ]);
  });

  // Add answers the request with the photos and closes the camera, once.
  const finish = (files: Picked[]) => {
    settleCameraRequest(id, files);
    if (leaving.current || !navigation.isFocused()) return;
    leaving.current = true;
    setReleased(true);
    disablePrevention();
    router.back();
  };

  const restart = (side: CameraType) => {
    setReady(false);
    setBroken(false);
    setFailed(false);
    setFacing(side);
    setAttempt((n) => n + 1);
  };

  const take = async () => {
    if (!live || shooting.current || full || !camera.current) return;
    shooting.current = true;
    setTaking(true);
    setFailed(false);
    haptics.shutter();
    try {
      const picture = await camera.current.takePictureAsync({ quality: 0.9, exif: false });
      setPhotos((current) =>
        current.length < limit
          ? [...current, pickedPhoto({ uri: picture.uri, mimeType: "image/jpeg", fileSize: new File(picture.uri).size }, current.length)]
          : current,
      );
    } catch {
      setFailed(true);
    }
    shooting.current = false;
    setTaking(false);
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.viewer, paddingBottom: insets.bottom + 12 }]}>
      <View style={[styles.bar, { paddingTop: insets.top + 8, marginLeft: controls }]}>
        <IconButton icon={X} label="Close" variant="overlay" size={40} iconSize={20} disabled={taking} onPress={() => router.back()} />
        {facing === "back" ? (
          <IconButton
            icon={flash ? Zap : ZapOff}
            label={flash ? "Flash on" : "Flash off"}
            variant="overlay"
            size={40}
            iconSize={19}
            onPress={() => {
              haptics.select();
              setFlash((on) => !on);
            }}
          />
        ) : null}
      </View>
      <View style={styles.stage}>
        <CameraPreview
          key={attempt}
          ref={camera}
          facing={facing}
          flash={flash}
          backdrop={theme.viewerControl}
          onReady={() => setReady(true)}
          onMountError={() => {
            setReady(false);
            setBroken(true);
          }}>
          {broken ? (
            <View style={styles.retry}>
              <Pressable
                onPress={() => restart(facing)}
                accessibilityRole="button"
                style={({ pressed }) => [styles.pill, { backgroundColor: theme.viewerInk, opacity: pressed ? 0.85 : 1 }]}>
                <Text style={[styles.pillLabel, { color: theme.viewer }]}>Try again</Text>
              </Pressable>
            </View>
          ) : null}
        </CameraPreview>
      </View>
      <Text style={[styles.notice, { color: theme.viewerInk }]}>{notice ?? " "}</Text>
      {/* The row's room is kept from the start, so the preview doesn't move when the first photo joins it. */}
      <View style={styles.row}>
        {count > 0 ? <AttachmentTray files={photos} onRemove={(photo) => setPhotos((current) => current.filter((each) => each.uri !== photo.uri))} /> : null}
      </View>
      <View style={styles.controls}>
        <View style={styles.side}>
          {count > 0 ? (
            <Pressable
              onPress={() => finish(photos)}
              disabled={taking}
              accessibilityRole="button"
              style={({ pressed }) => [styles.pill, { backgroundColor: theme.viewerInk, opacity: taking ? 0.5 : pressed ? 0.85 : 1 }]}>
              <Check size={18} strokeWidth={2.25} color={theme.viewer} />
              <Text style={[styles.pillLabel, { color: theme.viewer }]}>{`Add ${count}`}</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => void take()}
          disabled={!live || taking || full}
          accessibilityRole="button"
          accessibilityLabel="Take photo"
          accessibilityState={{ disabled: !live || taking || full }}
          style={[styles.shutter, { borderColor: theme.viewerInk, opacity: live && !full ? 1 : 0.4 }]}>
          {({ pressed }) => (
            <View style={[styles.shutterFace, { backgroundColor: theme.viewerInk, transform: [{ scale: pressed || taking ? 0.88 : 1 }] }]} />
          )}
        </Pressable>
        <View style={[styles.side, styles.sideEnd]}>
          <IconButton
            icon={SwitchCamera}
            label={facing === "back" ? "Use the front camera" : "Use the back camera"}
            variant="overlay"
            size={48}
            iconSize={22}
            disabled={taking}
            onPress={() => {
              haptics.select();
              restart(facing === "back" ? "front" : "back");
            }}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { alignItems: "center", justifyContent: "center", gap: 16 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 12 },
  stage: { flex: 1, paddingHorizontal: 12 },
  notice: { textAlign: "center", paddingTop: 12, fontSize: 15, lineHeight: 20 },
  row: { height: TRAY_HEIGHT },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 32, paddingTop: 12 },
  // The sides share what the shutter leaves, so it stays centred whether or not Add shows.
  side: { flex: 1, alignItems: "flex-start" },
  sideEnd: { alignItems: "flex-end" },
  retry: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48, paddingHorizontal: 20, borderRadius: 999 },
  pillLabel: { fontWeight: "600", fontSize: 16, lineHeight: 20 },
  shutter: { width: SHUTTER, height: SHUTTER, borderRadius: SHUTTER / 2, borderWidth: 4, alignItems: "center", justifyContent: "center" },
  shutterFace: { width: SHUTTER - 14, height: SHUTTER - 14, borderRadius: (SHUTTER - 14) / 2 },
});
