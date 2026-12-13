import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, Share, StyleSheet, Text, View } from "react-native";
import type { CameraView, CameraType } from "expo-camera";
import { File } from "expo-file-system";
import { router, useLocalSearchParams, useNavigation, usePreventRemove } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, Share as ShareIcon, SwitchCamera, X, Zap, ZapOff } from "lucide-react-native";
import { MAX_SCAN_PAGES, SCAN_LIMIT_NOTICE } from "@client/documents";
import { FILE_LIMIT_NOTICE, MAX_BYTES, MAX_FILES, SIZE_LIMIT_NOTICE, fitsInMessage, remainingBytes } from "@client/files";
import { AttachmentTray, TRAY_HEIGHT } from "@/components/AttachmentTray";
import { CameraPreview } from "@/components/CameraPreview";
import { IconButton } from "@/components/IconButton";
import { ScanReview } from "@/components/ScanReview";
import { cameraRequestFiles, pickedPhoto, scannedPdf, settleCameraRequest, type Picked } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { useTheme } from "@/lib/theme";

const SHUTTER = 76;
const FAILED = "The photo wasn't taken. Try again.";
const BROKEN = "The camera couldn't start.";
const UNMADE = "The PDF couldn't be made. Try again.";
const SCAN_HINT = "Hold the page flat and fill the frame.";
const QUALITY = { photo: 0.9, document: 0.6 };
const KINDS = { photo: "Photo", document: "Document" } as const;
type Kind = keyof typeof KINDS;
const CROWDED: Record<Kind, string> = {
  photo: "With the files already in your message, these photos come to more than it can carry. Remove some to add the rest.",
  document: "With the files already in your message, this PDF comes to more than it can carry. Remove some pages, or share the PDF instead.",
};

const numbered = (pages: Picked[]) => pages.map((page, index) => ({ ...page, name: `Page ${index + 1}.jpg` }));

/**
 * The camera, full screen over the chat: a live preview on black
 * that fades in once the camera is ready, Close and the flash above it, the
 * photos taken so far under it, and Add, the shutter and the switch between
 * the back and front cameras below. The shutter keeps the camera open and
 * adds each photo to the row, up to the room the message has left. Add hands
 * the photos to the composer and closes the camera, or keeps them and says
 * what to remove when they and the message's files come to more than a
 * message carries. Closing it any other way
 * hands over nothing, and asks first once a photo has been taken. A camera that
 * can't start says so and offers to try again, keeping the photos taken so far.
 * Document, chosen under the frame before the first shot, scans pages in
 * order instead: a tap on a page reviews it, to move, retake or delete it,
 * Share hands the pages on as one PDF, and Add PDF puts that PDF in the
 * message.
 */
export default function Camera() {
  const theme = useTheme();
  const { request: id } = useLocalSearchParams<{ request?: string }>();
  // Read once: a camera opened for no request has nothing to hand photos to.
  const [attached] = useState(() => cameraRequestFiles(id));
  useEffect(() => () => settleCameraRequest(id, []), [id]);

  if (attached === undefined) {
    return (
      <View style={[styles.screen, styles.empty, { backgroundColor: theme.viewer }]}>
        <Text style={[styles.notice, { color: theme.viewerInk }]}>The camera isn&apos;t open for a message.</Text>
        <IconButton icon={X} label="Close" variant="overlay" size={40} iconSize={20} onPress={() => router.back()} />
      </View>
    );
  }
  return <Viewfinder id={id} attached={attached} />;
}

function Viewfinder({ id, attached }: { id: string | undefined; attached: readonly Picked[] }) {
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
  const [warning, setWarning] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [kind, setKind] = useState<Kind>("photo");
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [retaking, setRetaking] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState<number | null>(null);
  const count = photos.length;
  const limit = MAX_FILES - attached.length;
  const scanning = kind === "document";
  const heavy = scanning && !fitsInMessage(photos);
  const full = retaking === null && (count >= (scanning ? MAX_SCAN_PAGES : limit) || heavy);
  const live = ready && !broken;
  const busy = taking || making;
  const notice = broken
    ? BROKEN
    : failed
      ? FAILED
      : warning
        ? warning
        : heavy
          ? SIZE_LIMIT_NOTICE
          : full
            ? scanning
              ? SCAN_LIMIT_NOTICE
              : FILE_LIMIT_NOTICE
            : retaking !== null
              ? `Take page ${retaking + 1} again.`
              : scanning && count === 0
                ? SCAN_HINT
                : null;

  // With photos taken, anything that would close the camera asks first.
  const [released, setReleased] = useState(false);
  const disablePrevention = usePreventRemove(count > 0 && !released, ({ repeat }) => {
    const what = scanning ? "page" : "photo";
    Alert.alert(count === 1 ? `Discard 1 ${what}?` : `Discard ${count} ${what}s?`, "They haven't been added to your message.", [
      { text: scanning ? "Keep scanning" : "Keep taking photos", style: "cancel" },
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
    if (!fitsInMessage([...attached, ...files])) {
      setWarning(CROWDED[kind]);
      return;
    }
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
    if (!live || shooting.current || full || making || !camera.current) return;
    shooting.current = true;
    setTaking(true);
    setFailed(false);
    setWarning(null);
    haptics.shutter();
    try {
      const picture = await camera.current.takePictureAsync({ quality: QUALITY[kind], exif: false });
      const asset = { uri: picture.uri, mimeType: "image/jpeg", fileSize: new File(picture.uri).size };
      const shot = pickedPhoto(asset, 0);
      if (!scanning) {
        setPhotos((current) => (current.length < limit ? [...current, pickedPhoto(asset, current.length)] : current));
      } else if (retaking !== null) {
        setPhotos((current) => numbered(current.map((page, index) => (index === retaking ? shot : page))));
        setRetaking(null);
      } else {
        setPhotos((current) => (current.length < MAX_SCAN_PAGES ? numbered([...current, shot]) : current));
      }
    } catch {
      setFailed(true);
    }
    shooting.current = false;
    setTaking(false);
  };

  const scan = async (action: "add" | "share") => {
    if (making || count === 0) return;
    setMaking(true);
    setWarning(null);
    try {
      const pdf = await scannedPdf(photos, action === "add" ? remainingBytes(attached) : MAX_BYTES);
      setMaking(false);
      if (action === "add") finish([pdf]);
      else await Share.share({ url: pdf.uri }).catch(() => undefined);
    } catch (failure) {
      setMaking(false);
      const warning = action === "add" && attached.length ? CROWDED.document : SIZE_LIMIT_NOTICE;
      setWarning(failure instanceof Error && failure.message === SIZE_LIMIT_NOTICE ? warning : UNMADE);
    }
  };

  const remove = (page: Picked) => {
    setPhotos((current) => {
      const left = current.filter((each) => each.uri !== page.uri);
      return scanning ? numbered(left) : left;
    });
    setRetaking(null);
    setWarning(null);
  };

  const move = (from: number, to: number) => {
    setPhotos((current) => {
      const next = [...current];
      const [page] = next.splice(from, 1);
      next.splice(to, 0, page);
      return numbered(next);
    });
    setReviewing(to);
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.viewer, paddingBottom: insets.bottom + 12 }]}>
      <View style={[styles.bar, { paddingTop: insets.top + 8, marginLeft: controls }]}>
        <IconButton icon={X} label="Close" variant="overlay" size={40} iconSize={20} disabled={busy} onPress={() => router.back()} />
        <View style={styles.barEnd}>
          {scanning && count > 0 ? (
            <IconButton
              icon={ShareIcon}
              label="Share as PDF"
              variant="overlay"
              size={40}
              iconSize={19}
              disabled={busy}
              onPress={() => void scan("share")}
            />
          ) : null}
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
      {/* The row's room is kept from the start, so the preview doesn't move when the first shot joins it. */}
      <View style={styles.row}>
        {count > 0 ? (
          <AttachmentTray
            files={photos}
            numbered={scanning}
            onRemove={remove}
            onOpen={scanning ? (page) => setReviewing(photos.findIndex((each) => each.uri === page.uri)) : undefined}
          />
        ) : (
          <View style={styles.kinds} accessibilityRole="tablist">
            {(Object.keys(KINDS) as Kind[]).map((each) => (
              <Pressable
                key={each}
                onPress={() => {
                  haptics.select();
                  setKind(each);
                }}
                accessibilityRole="tab"
                accessibilityLabel={KINDS[each]}
                accessibilityState={{ selected: kind === each }}
                hitSlop={8}
                style={styles.kind}>
                <Text style={[styles.kindLabel, { color: theme.viewerInk, opacity: kind === each ? 1 : 0.55 }]}>{KINDS[each].toUpperCase()}</Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
      <View style={styles.controls}>
        <View style={styles.side}>
          {retaking !== null ? (
            <Pressable
              onPress={() => setRetaking(null)}
              disabled={busy}
              accessibilityRole="button"
              style={({ pressed }) => [styles.pill, { backgroundColor: theme.viewerControl, opacity: pressed ? 0.85 : 1 }]}>
              <Text style={[styles.pillLabel, { color: theme.viewerInk }]}>Cancel</Text>
            </Pressable>
          ) : count > 0 ? (
            <Pressable
              onPress={() => (scanning ? void scan("add") : finish(photos))}
              disabled={busy || heavy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy || heavy, busy: making }}
              style={({ pressed }) => [styles.pill, { backgroundColor: theme.viewerInk, opacity: busy || heavy ? 0.5 : pressed ? 0.85 : 1 }]}>
              <Check size={18} strokeWidth={2.25} color={theme.viewer} />
              <Text style={[styles.pillLabel, { color: theme.viewer }]}>{scanning ? "Add PDF" : `Add ${count}`}</Text>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => void take()}
          disabled={!live || busy || full}
          accessibilityRole="button"
          accessibilityLabel={scanning ? (retaking !== null ? `Take page ${retaking + 1} again` : "Scan page") : "Take photo"}
          accessibilityState={{ disabled: !live || busy || full }}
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
            disabled={busy}
            onPress={() => {
              haptics.select();
              restart(facing === "back" ? "front" : "back");
            }}
          />
        </View>
      </View>
      {reviewing !== null ? (
        <ScanReview
          pages={photos}
          index={reviewing}
          onClose={() => setReviewing(null)}
          onMove={(to) => move(reviewing, to)}
          onRetake={() => {
            setRetaking(reviewing);
            setReviewing(null);
          }}
          onDelete={() => {
            const page = photos[reviewing];
            setReviewing(count > 1 ? Math.min(reviewing, count - 2) : null);
            if (page) remove(page);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { alignItems: "center", justifyContent: "center", gap: 16 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 12 },
  barEnd: { flexDirection: "row", alignItems: "center", gap: 12 },
  stage: { flex: 1, paddingHorizontal: 12 },
  notice: { textAlign: "center", paddingTop: 12, fontSize: 15, lineHeight: 20 },
  row: { height: TRAY_HEIGHT },
  kinds: { flex: 1, flexDirection: "row", alignItems: "flex-end", justifyContent: "center", gap: 28 },
  kind: { paddingVertical: 6 },
  kindLabel: { fontSize: 13, lineHeight: 16, fontWeight: "600", letterSpacing: 1 },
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
