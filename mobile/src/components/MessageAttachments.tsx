import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Image } from "expo-image";
import { Directory, File, Paths } from "expo-file-system";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { useLocalSearchParams } from "expo-router";
import { Maximize2, Pause, Play, RotateCw, Share as ShareIcon, X } from "lucide-react-native";
import { textFormat } from "@client/documents";
import { fileKind, fileMeta, pageStyle, pageTitle, soundLength, soundName } from "@client/files";
import { EdgeFade } from "@/components/EdgeFade";
import { IconButton } from "@/components/IconButton";
import { TextPreview } from "@/components/TextPreview";
import { problem } from "@/lib/alerts";
import { FILE_ICONS } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { openLink } from "@/lib/links";
import { playing } from "@/lib/sound";
import { type Theme, useTheme } from "@/lib/theme";

/** A photo or file a message carries: its address, the header the computer asks for before it sends one of its own, and its own name. */
export type Shown = { uri: string; headers?: Record<string, string>; name: string; size?: number | null; google?: true };

// A message's one photo fits this box; several are a row of square tiles.
const PHOTO_BOX = 228;
const PHOTO_TILE = 104;
const FILE_CARD_WIDTH = 280;
const VIEWER_TOP_BAR = 56;
/** How far a picture at rest is pulled down before the viewer lets it go. */
const DISMISS_PULL = 90;
// A page in the chat is as tall as what it holds, between these, and the third until it is measured. Full screen shows the rest of a longer one, whose last points in the chat fade out.
const PAGE_SHORTEST = 60;
const PAGE_TALLEST = 480;
const PAGE_UNMEASURED = 160;
const PAGE_FADE = 56;
// A touch on a page is a tap when the finger lifts this near to where it came down, and a link may open this long after one.
const TAP_SLOP = 10;
const TAP_MS = 1000;

// Each photo's shape once it has loaded, so a lone photo keeps its shape when the chat draws it again.
const shapes = new Map<string, { width: number; height: number }>();

// Pages without Google data keep their text, local copy and measured height between openings.
const pages = new Map<string, { html: string; file: string }>();
const pageHeights = new Map<string, number>();

/** A lone photo's frame: its own shape, kept between 3:4 and 4:3, fitted to the box. */
function photoFrame(shape: { width: number; height: number } | undefined, box: number): { width: number; height: number } {
  const ratio = shape ? shape.height / shape.width : 1;
  const clamped = Math.min(4 / 3, Math.max(3 / 4, ratio));
  return clamped > 1 ? { width: Math.round(box / clamped), height: box } : { width: box, height: Math.round(box * clamped) };
}

/** Saves a sent file on the phone, so the share sheet can hand it on and a page can be read. It fails, with words for the person, when the computer doesn't send it. */
async function local(item: Shown, folder = new Directory(Paths.cache, "sent")): Promise<string> {
  if (!item.uri.startsWith("http")) return item.uri;
  folder.create({ idempotent: true, intermediates: true });
  // A sent file never changes, and the computer gives each its own name, so one the phone has is the one asked for.
  const kept = new File(folder, item.uri.split("/").pop() ?? item.name);
  if (kept.exists) return kept.uri;
  // Two fetches of one file at once both land, the second in the first's place.
  const file = await File.downloadFileAsync(item.uri, kept, { idempotent: true, headers: item.headers }).catch(() => {
    throw new Error("Your phone couldn't get it from your computer. Check that the computer is on and Sidebots is running there, then try again.");
  });
  return file.uri;
}

/** Hands a sent file to the share sheet, and says why when the phone couldn't get it. */
async function share(item: Shown): Promise<void> {
  const temporary = item.google && item.uri.startsWith("http") ? new Directory(Paths.cache, "sent", String(Date.now())) : undefined;
  try {
    const file = await local(item, temporary).catch((failure) => problem("Couldn't open it", failure));
    if (file) await Share.share({ url: file }).catch(() => undefined);
  } finally {
    if (temporary?.exists) temporary.delete();
  }
}

/**
 * The photos a message carries, above its text: one
 * in its own shape, or a row of square tiles. A tap opens them full screen.
 */
export function MessagePhotos({ photos, end }: { photos: Shown[]; end: boolean }) {
  const [viewing, setViewing] = useState<number | null>(null);
  const [, redraw] = useState(0);
  const lone = photos.length === 1 ? photoFrame(shapes.get(photos[0].uri), PHOTO_BOX) : null;
  return (
    <View style={[styles.photos, { justifyContent: end ? "flex-end" : "flex-start" }]}>
      {photos.map((photo, index) => (
        <PhotoTile
          key={photo.uri}
          photo={photo}
          frame={lone ?? { width: PHOTO_TILE, height: PHOTO_TILE }}
          onOpen={() => setViewing(index)}
          onShape={lone ? () => redraw((n) => n + 1) : undefined}
        />
      ))}
      {viewing !== null ? <PhotoViewer photos={photos} start={viewing} onClose={() => setViewing(null)} /> : null}
    </View>
  );
}

/** One photo in a message. One that didn't load shows Try again in its place, and a tap loads it again. */
function PhotoTile({ photo, frame, onOpen, onShape }: { photo: Shown; frame: { width: number; height: number }; onOpen: () => void; onShape?: () => void }) {
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  return (
    <Pressable
      onPress={() => {
        haptics.select();
        if (!failed) return onOpen();
        setFailed(false);
        setTries((n) => n + 1);
      }}
      accessibilityRole={failed ? "button" : "imagebutton"}
      accessibilityLabel={failed ? `${photo.name} didn't load` : photo.name}
      accessibilityHint={failed ? "Loads it again" : "Opens it full screen"}
      style={[styles.tile, frame, { backgroundColor: theme.field }]}>
      {failed ? (
        <View style={styles.tileFailed}>
          <RotateCw size={18} strokeWidth={2} color={theme.ink2} />
          <Text maxFontSizeMultiplier={1.3} style={[styles.tileFailedText, { color: theme.ink2 }]}>
            Try again
          </Text>
        </View>
      ) : (
        <Image
          key={tries}
          source={{ uri: photo.uri, headers: photo.headers }}
          cachePolicy={photo.google ? "none" : "disk"}
          contentFit="cover"
          transition={120}
          style={StyleSheet.absoluteFill}
          onLoad={({ source }) => {
            if (shapes.has(photo.uri)) return;
            shapes.set(photo.uri, { width: source.width, height: source.height });
            onShape?.();
          }}
          onError={() => setFailed(true)}
        />
      )}
    </Pressable>
  );
}

/** One page of the viewer: pinch to zoom, pull down to close. A photo that didn't load offers to load it again. */
function ViewerPage({ photo, width, height, reservedTop, reservedBottom, onClose }: {
  photo: Shown;
  width: number;
  height: number;
  reservedTop: number;
  reservedBottom: number;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [state, setState] = useState<"loading" | "shown" | "failed">("loading");
  const [tries, setTries] = useState(0);
  const zoomed = useRef(false);
  const onScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, zoomScale } = event.nativeEvent;
    if (!zoomed.current && (zoomScale ?? 1) <= 1 && Math.abs(contentOffset.y) > DISMISS_PULL) onClose();
  };
  const shape = shapes.get(photo.uri);
  const roomHeight = Math.max(1, height - reservedTop - reservedBottom);
  const fit = shape ? Math.min(width / shape.width, roomHeight / shape.height) : 1;
  const box = shape ? { width: shape.width * fit, height: shape.height * fit } : { width, height: roomHeight };
  return (
    <ScrollView
      style={{ width, height }}
      contentContainerStyle={[styles.page, { paddingTop: reservedTop, paddingBottom: reservedBottom }]}
      maximumZoomScale={4}
      minimumZoomScale={1}
      bouncesZoom
      centerContent
      alwaysBounceVertical
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      onScrollEndDrag={onScrollEndDrag}
      onScroll={(event) => {
        zoomed.current = (event.nativeEvent.zoomScale ?? 1) > 1.01;
      }}
      scrollEventThrottle={32}>
      <View style={box}>
        {state === "failed" ? (
          <View style={styles.viewerFailed}>
            <Text style={[styles.viewerFailedText, { color: theme.viewerInk }]}>Couldn’t load this photo.</Text>
            <IconButton
              icon={RotateCw}
              label="Try again"
              onPress={() => {
                setState("loading");
                setTries((n) => n + 1);
              }}
              variant="overlay"
              iconSize={20}
              size={44}
            />
          </View>
        ) : (
          <>
            <Image
              key={tries}
              source={{ uri: photo.uri, headers: photo.headers }}
              cachePolicy={photo.google ? "none" : "disk"}
              contentFit="contain"
              transition={200}
              style={StyleSheet.absoluteFill}
              onLoad={() => setState("shown")}
              onError={() => setState("failed")}
              accessibilityLabel={photo.name}
            />
            {state === "shown" ? null : <ActivityIndicator style={StyleSheet.absoluteFill} color={theme.viewerInk} />}
          </>
        )}
      </View>
    </ScrollView>
  );
}

/**
 * A message's photos full screen on black, as Assist's viewer: swipe between
 * them, pinch to zoom, pull down or Close to go back, and Share at the
 * bottom.
 */
function PhotoViewer({ photos, start, onClose }: { photos: Shown[]; start: number; onClose: () => void }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const [index, setIndex] = useState(start);
  const current = photos[index];
  const topRoom = insets.top + VIEWER_TOP_BAR;
  const bottomRoom = insets.bottom + 64;
  return (
    <Modal visible animationType={reduceMotion ? "none" : "fade"} presentationStyle="overFullScreen" transparent statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.viewer, { backgroundColor: theme.viewer }]}>
        {/* Pages are the window's width, so a window that changes width opens the pages again at the picture on screen. */}
        <FlatList
          key={width}
          data={photos}
          keyExtractor={(photo) => photo.uri}
          horizontal
          pagingEnabled
          initialScrollIndex={index}
          getItemLayout={(_, item) => ({ length: width, offset: width * item, index: item })}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(event) => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
          renderItem={({ item }) => (
            <ViewerPage photo={item} width={width} height={height} reservedTop={topRoom} reservedBottom={bottomRoom} onClose={onClose} />
          )}
        />
        <View style={[styles.viewerTop, { paddingTop: insets.top + 6, marginLeft: controls }]} pointerEvents="box-none">
          <IconButton icon={X} label="Close" onPress={onClose} variant="overlay" iconSize={18} />
          <Text numberOfLines={1} style={[styles.viewerTitle, { color: theme.viewerInk }]}>
            {photos.length > 1 ? `${index + 1} of ${photos.length}` : (current?.name ?? "")}
          </Text>
          <View style={styles.viewerSpacer} />
        </View>
        <View style={[styles.viewerBar, { paddingBottom: insets.bottom + 10 }]}>
          <IconButton icon={ShareIcon} label="Share" onPress={() => current && void share(current)} variant="overlay" iconSize={20} size={44} />
        </View>
      </View>
    </Modal>
  );
}

/**
 * One file a message carries, as Assist's file card: its kind's icon, its
 * name, and its kind and size. A tap on a text file, Markdown or a table
 * shows it in the app, where a copy can be edited and added to the message
 * being written in this chat. A sound plays where it is. A tap on any other file opens the share sheet,
 * which previews it and offers Save to Files.
 */
export function FileCard({ file }: { file: Shown }) {
  return fileKind(file.name) === "audio" ? <SoundCard file={file} /> : <OpenedFile file={file} />;
}

/** A voice note or another sound a message carries: a button that plays it where it is, its name, and how far it has played, which a tap along the line moves. */
function SoundCard({ file }: { file: Shown }) {
  const theme = useTheme();
  const player = useAudioPlayer(null);
  const { playing: sounding, currentTime, duration, didJustFinish } = useAudioPlayerStatus(player);
  const [loading, setLoading] = useState(false);
  const loaded = useRef(false);
  const ended = useRef<(() => void) | null>(null);
  const line = useRef(0);
  const name = soundName(file.name);
  useEffect(() => () => ended.current?.(), []);
  useEffect(() => {
    if (!didJustFinish) return;
    ended.current?.();
    player.pause();
    void player.seekTo(0);
  }, [didJustFinish, player]);
  const play = async () => {
    haptics.select();
    if (sounding) return player.pause();
    setLoading(true);
    try {
      const uri = await local(file);
      ended.current = await playing(() => player.pause());
      if (!loaded.current) player.replace({ uri });
      loaded.current = true;
      player.play();
    } catch (failure) {
      problem(`Couldn't play ${name}`, failure);
    } finally {
      setLoading(false);
    }
  };
  const move = (seconds: number) => duration > 0 && void player.seekTo(Math.min(Math.max(seconds, 0), duration));
  const Icon = sounding ? Pause : Play;
  return (
    <View style={[styles.card, { backgroundColor: theme.field }]}>
      <Pressable
        onPress={() => void play()}
        disabled={loading}
        accessibilityRole="button"
        accessibilityLabel={`${sounding ? "Pause" : "Play"} ${name}`}
        accessibilityState={{ busy: loading }}
        hitSlop={8}
        style={({ pressed }) => [styles.play, { backgroundColor: theme.tint, opacity: pressed ? 0.75 : 1 }]}>
        {loading ? <ActivityIndicator size="small" color={theme.onTint} /> : <Icon size={16} color={theme.onTint} fill={theme.onTint} />}
      </Pressable>
      <View style={styles.cardText}>
        <View style={styles.soundTitle}>
          <Text numberOfLines={1} style={[styles.name, styles.soundName, { color: theme.ink }]}>
            {name}
          </Text>
          {duration > 0 ? <Text style={[styles.meta, styles.soundTime, { color: theme.ink2 }]}>{soundLength(currentTime > 0 ? currentTime : duration)}</Text> : null}
        </View>
        <Pressable
          onLayout={({ nativeEvent }) => (line.current = nativeEvent.layout.width)}
          onPress={({ nativeEvent }) => move((nativeEvent.locationX / line.current) * duration)}
          accessible={duration > 0}
          accessibilityRole="adjustable"
          accessibilityLabel={`Place in ${name}`}
          accessibilityValue={{ text: `${soundLength(currentTime)} of ${soundLength(duration)}` }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => move(currentTime + (nativeEvent.actionName === "increment" ? 5 : -5))}
          hitSlop={8}
          style={styles.track}>
          <View pointerEvents="none" style={[styles.groove, { backgroundColor: theme.line }]}>
            <View style={[styles.groove, { width: `${duration > 0 ? Math.min(currentTime / duration, 1) * 100 : 0}%`, backgroundColor: theme.tintInk }]} />
          </View>
        </Pressable>
      </View>
    </View>
  );
}

function OpenedFile({ file }: { file: Shown }) {
  const theme = useTheme();
  const { id: agentId } = useLocalSearchParams<{ id?: string }>();
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const Icon = FILE_ICONS[fileKind(file.name)];
  const meta = fileMeta(file.name, file.size ?? null);
  const readable = textFormat(file.name) !== null;
  const open = () => {
    setBusy(true);
    if (!readable) return void share(file).finally(() => setBusy(false));
    local(file)
      .then(setPreviewing, (failure) => problem("Couldn't open it", failure))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Pressable
        onPress={open}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={`${file.name}, ${meta}`}
        accessibilityHint={readable ? "Shows the file" : "Opens the file"}
        accessibilityState={{ busy }}
        style={({ pressed }) => [styles.card, { backgroundColor: pressed ? theme.line : theme.field }]}>
        <View style={styles.icon}>
          {busy ? <ActivityIndicator size="small" color={theme.ink2} /> : <Icon size={18} color={theme.tintInk} />}
        </View>
        <View style={styles.cardText}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
            {file.name}
          </Text>
          <Text numberOfLines={1} style={[styles.meta, { color: theme.ink2 }]}>
            {meta}
          </Text>
        </View>
      </Pressable>
      {previewing ? <TextPreview name={file.name} uri={previewing} agentId={agentId} onClose={() => setPreviewing(null)} /> : null}
    </>
  );
}

/**
 * What a page is given before its own content loads: a phone's width to lay
 * out in, and the chat's colours, as its defaults and as CSS variables for its
 * own styles. Run again, it gives the page the colours of the other mode.
 */
function dress(theme: Theme): string {
  const css = pageStyle({ scheme: theme.dark ? "dark" : "light", bg: theme.bg, ink: theme.ink, ink2: theme.ink2, line: theme.line, field: theme.field, tint: theme.tint, link: theme.tintInk });
  return `(function(){var d=document,r=d.documentElement,s=d.getElementById("sidebots");if(!s){var m=d.createElement("meta");m.name="viewport";m.content="width=device-width,initial-scale=1";r.appendChild(m);s=d.createElement("style");s.id="sidebots";r.appendChild(s);}s.textContent=${JSON.stringify(css)};})();true;`;
}

// Tells the app how tall the page's content is, now and as it changes.
const MEASURE = `(function(){var r=document.documentElement,last;function tell(){var h=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height);if(h!==last){last=h;window.ReactNativeWebView.postMessage(String(h));}}new ResizeObserver(tell).observe(r);if(document.body)new ResizeObserver(tell).observe(document.body);window.addEventListener("load",tell);tell();})();true;`;

/**
 * A page the agent wrote, drawn from its text. The page is closed off from
 * the app: it loads as a document of no site, so it holds none of the phone's
 * keys, keeps nothing between openings, can't use the camera or microphone,
 * and can't leave for another page. A web link opens over the app, as a link
 * in a reply does, and only just after the person taps the page, so neither
 * a page's own script nor a scroll opens one. Where a tap leads is the
 * page's to say, as it is any link's. Its scripts run, and it may fetch from
 * the web.
 * `onHeight` hears how tall its content is.
 */
function PageView({ html, scrolls, onHeight }: { html: string; scrolls: boolean; onHeight?: (height: number) => void }) {
  const theme = useTheme();
  const view = useRef<WebView<object>>(null);
  // The web view is made again when iOS ends the process that draws it.
  const [life, setLife] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // The life whose page has begun to load. Nothing replaces the page after that.
  const begun = useRef(-1);
  // Where the person's finger came down on the page, and when a tap of theirs ended.
  const down = useRef({ x: 0, y: 0 });
  const tapped = useRef(0);
  // The colours follow the phone into light or dark while the page is open.
  useEffect(() => view.current?.injectJavaScript(dress(theme)), [theme]);
  const open = (url: string) => {
    if (Date.now() - tapped.current < TAP_MS && /^https?:\/\//i.test(url)) void openLink(url, theme);
  };
  return (
    <View
      style={styles.pageView}
      onTouchStart={({ nativeEvent }) => {
        down.current = { x: nativeEvent.pageX, y: nativeEvent.pageY };
      }}
      onTouchEnd={({ nativeEvent }) => {
        if (Math.hypot(nativeEvent.pageX - down.current.x, nativeEvent.pageY - down.current.y) < TAP_SLOP) tapped.current = Date.now();
      }}>
      <WebView<object>
        key={life}
        ref={view}
        source={{ html }}
        // Every address comes to onShouldStartLoadWithRequest, which lets none of them replace the page.
        originWhitelist={["*"]}
        injectedJavaScriptBeforeContentLoaded={dress(theme)}
        injectedJavaScript={onHeight ? MEASURE : undefined}
        onMessage={({ nativeEvent }) => {
          const height = Number(nativeEvent.data);
          if (height > 0) onHeight?.(height);
        }}
        onShouldStartLoadWithRequest={(request) => {
          // The page's own first load, and no other. Its other forms, such as a place further down the page, bring back an empty page on a reload.
          if (request.url.startsWith("about:blank")) {
            if (request.url !== "about:blank" || begun.current === life) return false;
            begun.current = life;
            return true;
          }
          // A frame inside the page loads as it is.
          if (!request.isTopFrame) return true;
          if (request.navigationType === "click") open(request.url);
          return false;
        }}
        onContentProcessDidTerminate={() => {
          setLoaded(false);
          setLife((lives) => lives + 1);
        }}
        onLoadEnd={() => setLoaded(true)}
        incognito
        mediaCapturePermissionGrantType="deny"
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        scrollEnabled={scrolls}
        style={styles.pageWeb}
      />
      {loaded ? null : <ActivityIndicator style={StyleSheet.absoluteFill} color={theme.ink2} />}
    </View>
  );
}

/**
 * A page the agent sent, as T3 Code shows one: drawn in the chat above the
 * reply, in the chat's colours, as tall as what it holds up to a limit. The
 * button beside its name opens it full screen, where a longer page scrolls.
 * A longer page fades out at that limit, over "Show all", which opens it too.
 * A page the phone can't fetch shows as its file card.
 */
export function MessagePage({ page }: { page: Shown }) {
  const theme = useTheme();
  const [saved, setSaved] = useState(page.google ? undefined : pages.get(page.uri));
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState(page.google ? undefined : pageHeights.get(page.uri));
  const [full, setFull] = useState(false);
  const fetchPage = useEffectEvent(async () => {
    if (page.google) {
      const response = await fetch(page.uri, { headers: { ...page.headers, "Cache-Control": "no-store" } });
      if (!response.ok) throw new Error(response.statusText);
      return { html: await response.text(), file: page.uri };
    }
    const file = await local(page);
    return { html: await new File(file).text(), file };
  });
  useEffect(() => {
    if (!page.google && pages.has(page.uri)) return;
    let showing = true;
    fetchPage().then(
      (fetched) => {
        if (!page.google) pages.set(page.uri, fetched);
        if (showing) setSaved(fetched);
      },
      () => showing && setFailed(true),
    );
    return () => {
      showing = false;
    };
    // The page is the same one for as long as its address is.
  }, [page.uri, page.google]);
  if (failed) return <FileCard file={page} />;
  const title = pageTitle(page.name);
  const height = measured === undefined ? PAGE_UNMEASURED : Math.min(PAGE_TALLEST, Math.max(PAGE_SHORTEST, measured));
  const cut = measured !== undefined && measured > PAGE_TALLEST;
  return (
    <View style={styles.pageCard}>
      <View style={styles.pageHead}>
        <Text numberOfLines={1} style={[styles.pageName, { color: theme.ink2 }]}>
          {title}
        </Text>
        <IconButton icon={Maximize2} label={`Open ${title} full screen`} onPress={() => setFull(true)} disabled={!saved} size={28} iconSize={16} color={theme.ink2} />
      </View>
      <View style={{ height }}>
        {saved ? (
          <PageView
            html={saved.html}
            scrolls={false}
            onHeight={(tall) => {
              if (!page.google) pageHeights.set(page.uri, tall);
              setMeasured(tall);
            }}
          />
        ) : (
          <ActivityIndicator style={StyleSheet.absoluteFill} color={theme.ink2} />
        )}
        {cut ? <EdgeFade edge="bottom" height={PAGE_FADE} solid={0} /> : null}
      </View>
      {cut ? (
        <Pressable onPress={() => setFull(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Show all of ${title}`} style={styles.pageMore}>
          <Text style={[styles.pageMoreText, { color: theme.tintInk }]}>Show all</Text>
        </Pressable>
      ) : null}
      {full && saved ? <FullScreenPage page={{ ...page, uri: saved.file }} title={title} html={saved.html} onClose={() => setFull(false)} /> : null}
    </View>
  );
}

/** A page full screen, on the page's own colour: it scrolls and zooms, with Close and Share above it. */
function FullScreenPage({ page, title, html, onClose }: { page: Shown; title: string; html: string; onClose: () => void }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  return (
    <Modal visible animationType={reduceMotion ? "none" : "slide"} presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.viewer, { backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[styles.pageBar, { marginLeft: controls }]}>
          <IconButton icon={X} label="Close" onPress={onClose} />
          <Text numberOfLines={1} style={[styles.viewerTitle, { color: theme.ink }]}>
            {title}
          </Text>
          <IconButton icon={ShareIcon} label="Share" onPress={() => void share(page)} />
        </View>
        <View style={styles.pageRoom}>
          <PageView html={html} scrolls />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  photos: { flexShrink: 1, flexDirection: "row", flexWrap: "wrap", gap: 4, maxWidth: PHOTO_TILE * 3 + 8 },
  tile: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  tileFailed: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, padding: 6 },
  tileFailedText: { fontSize: 13, lineHeight: 18, fontWeight: "500", textAlign: "center" },
  page: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  viewer: { flex: 1 },
  viewerFailed: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 14, paddingHorizontal: 24 },
  viewerFailedText: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  viewerTop: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  viewerTitle: { flex: 1, textAlign: "center", fontWeight: "500", fontSize: 15, lineHeight: 20 },
  viewerSpacer: { width: 36 },
  viewerBar: { position: "absolute", left: 0, right: 0, bottom: 0, flexDirection: "row", justifyContent: "space-evenly", alignItems: "center", paddingTop: 12 },
  card: {
    width: FILE_CARD_WIDTH,
    maxWidth: "100%",
    flexShrink: 1,
    minHeight: 56,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  icon: { width: 30, height: 36, alignItems: "center", justifyContent: "center" },
  play: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  soundTitle: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  soundName: { flex: 1 },
  soundTime: { fontVariant: ["tabular-nums"] },
  track: { height: 16, justifyContent: "center" },
  groove: { height: 3, borderRadius: 1.5, overflow: "hidden" },
  cardText: { flex: 1, minWidth: 0, gap: 1 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  meta: { fontSize: 13, lineHeight: 18 },
  // A page ends where its content does, so it keeps its own distance from the text under it.
  pageCard: { alignSelf: "stretch", marginBottom: 10 },
  pageHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 2 },
  pageName: { flex: 1, fontSize: 13, lineHeight: 18 },
  pageMore: { alignSelf: "flex-start", paddingLeft: 2, paddingVertical: 4 },
  pageMoreText: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  pageView: { flex: 1 },
  pageWeb: { flex: 1, backgroundColor: "transparent" },
  pageBar: { height: VIEWER_TOP_BAR, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  pageRoom: { flex: 1, paddingHorizontal: 16 },
});
