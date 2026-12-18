import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CalendarClock, ChevronDown, ChevronLeft, Ellipsis, Phone } from "lucide-react-native";
import type { AvatarState } from "@server/contract";
import { Glass } from "@/components/Glass";
import { AvatarView } from "@/components/AvatarView";
import { EdgeFade } from "@/components/EdgeFade";
import { useWindowControls } from "@/lib/layout";
import { POP_IN, POP_OUT } from "@/lib/motion";
import { useTheme } from "@/lib/theme";
import { MessageMenuView, type MessageMenuAction } from "../../modules/message-menu/src";

/** The height of the bar the menu button and the avatar sit in, under the status bar. */
export const BAR_HEIGHT = 44;
/** How far the avatars' names reach below the exchange bar. */
export const HEADER_OVERHANG = 14;
/** The room the messages leave below the header. */
export const HEADER_CLEARANCE = 16;

export const CHAT_HEADER_HEIGHT = 50;
// The unread count keeps its size, and its text fits it up to this text size.
const COUNT_MAX_SCALE = 1.3;

/** What the chat's menu offers. The image is one of the system's symbols. */
const MENU_ACTIONS: MessageMenuAction[] = [
  { id: "pins", title: "Pinned messages", systemImage: "pin" },
  { id: "fresh-start", title: "Fresh start", subtitle: "Clears what the agent has in mind. Your chat and its memory stay.", systemImage: "sparkles" },
];

/**
 * The top of a chat. Its phone calls the agent, and rests while a call with
 * another agent is on; a call with this one shows in the call bar below.
 */
export function ChatHeader({ name, avatarId, avatarState, dimmed, unread = 0, call, onMenu, onAbout, onCall, onJobs, onPins, onFreshStart }: {
  name: string;
  avatarId: string;
  avatarState: AvatarState;
  dimmed: boolean;
  unread?: number;
  call: "none" | "here" | "elsewhere";
  onMenu?: () => void;
  onAbout: () => void;
  onCall: () => void;
  onJobs: () => void;
  onPins: () => void;
  onFreshStart: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const { width } = useWindowDimensions();
  const compact = onMenu && width - controls < 300;
  const height = insets.top + CHAT_HEADER_HEIGHT;
  return (
    <>
      <EdgeFade edge="top" height={height + HEADER_CLEARANCE} solid={height} />
      <View style={[styles.header, { top: insets.top, paddingLeft: onMenu ? controls + 4 : 20 }]}>
        {onMenu ? (
          <Pressable
            onPress={onMenu}
            accessibilityRole="button"
            accessibilityLabel={unread ? `Agents, ${unread} unread` : "Agents"}
            style={({ pressed }) => [styles.button, { opacity: pressed ? 0.5 : 1 }]}>
            <ChevronLeft size={24} color={theme.ink} />
            {unread ? (
              <Animated.View entering={POP_IN} exiting={POP_OUT} pointerEvents="none" style={[styles.count, { backgroundColor: theme.tint }]}>
                <Text maxFontSizeMultiplier={COUNT_MAX_SCALE} style={[styles.countText, { color: theme.onTint }]}>
                  {unread > 99 ? "99+" : unread}
                </Text>
              </Animated.View>
            ) : null}
          </Pressable>
        ) : null}
        <Pressable
          onPress={onAbout}
          accessibilityRole="button"
          accessibilityLabel={`About ${name}`}
          style={({ pressed }) => [styles.title, { opacity: pressed ? 0.5 : 1 }]}>
          <AvatarView avatarId={avatarId} state={avatarState} size={32} dimmed={dimmed} />
          <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.agent, { color: theme.ink }]}>{name}</Text>
          <ChevronDown size={14} color={theme.ink2} />
        </Pressable>
        <View style={styles.space} />
        {call === "here" ? null : (
          <Pressable
            onPress={onCall}
            disabled={call === "elsewhere" || dimmed}
            accessibilityRole="button"
            accessibilityLabel={call === "elsewhere" ? "On a call with another agent" : `Call ${name}`}
            accessibilityState={{ disabled: call === "elsewhere" || dimmed }}
            style={({ pressed }) => [styles.button, { opacity: call === "elsewhere" || dimmed ? 0.35 : pressed ? 0.5 : 1 }]}>
            <Phone size={20} color={theme.ink} />
          </Pressable>
        )}
        <Pressable
          onPress={onJobs}
          accessibilityRole="button"
          accessibilityLabel="Jobs"
          style={({ pressed }) => [styles.jobs, { opacity: pressed ? 0.5 : 1 }]}>
          <CalendarClock size={20} color={theme.ink} />
          {compact ? null : <Text maxFontSizeMultiplier={1.4} style={[styles.jobsText, { color: theme.ink }]}>Jobs</Text>}
        </Pressable>
        <MessageMenuView
          actions={MENU_ACTIONS}
          opensOnTap
          label="Chat menu"
          onAction={({ nativeEvent }) => (nativeEvent.id === "pins" ? onPins() : onFreshStart())}
          style={styles.button}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none">
            <Ellipsis size={22} color={theme.ink} />
          </View>
        </MessageMenuView>
      </View>
    </>
  );
}

/**
 * Who a header is for: the avatars, in a row, with the name in a glass pill
 * under them. The pill of one that a tap opens is `interactive`.
 */
export function Named({ name, interactive = false, children }: { name: string; interactive?: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.about}>
      <View style={styles.avatar}>{children}</View>
      <Glass interactive={interactive} style={styles.pill}>
        <Text numberOfLines={1} style={[styles.name, { color: theme.ink }]}>
          {name}
        </Text>
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { position: "absolute", left: 0, right: 0, height: CHAT_HEADER_HEIGHT, paddingRight: 6, flexDirection: "row", alignItems: "center", zIndex: 2 },
  button: { width: BAR_HEIGHT, height: BAR_HEIGHT, alignItems: "center", justifyContent: "center" },
  title: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: BAR_HEIGHT, flexShrink: 1 },
  agent: { flexShrink: 1, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 },
  space: { flexGrow: 1 },
  jobs: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: BAR_HEIGHT, minHeight: BAR_HEIGHT, paddingHorizontal: 8, justifyContent: "center" },
  jobsText: { fontSize: 15, fontWeight: "500" },
  count: { position: "absolute", top: -2, right: 0, minWidth: 19, minHeight: 19, borderRadius: 12, paddingHorizontal: 4, alignItems: "center", justifyContent: "center" },
  countText: { fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] },
  about: { alignItems: "center" },
  avatar: { flexDirection: "row", alignItems: "center", gap: 7, shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  pill: {
    marginTop: -5,
    paddingHorizontal: 11,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: "hidden",
    maxWidth: 220,
  },
  name: { fontWeight: "600", fontSize: 12, lineHeight: 16 },
});
