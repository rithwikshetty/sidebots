import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Keyboard, StyleSheet, View, useWindowDimensions } from "react-native";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Drawer, useDrawerProgress } from "react-native-drawer-layout";
import { GestureHandlerRootView, type LegacyPanGesture } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import Animated, { interpolate, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AgentList } from "@/components/AgentList";
import { BAR_HEIGHT } from "@/components/ChatHeader";
import { useFresh, usePaired } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { onOpenChat } from "@/lib/push";
import { SIDEBAR_WIDTH, SideMenu, useWindowLayout, WindowLayout } from "@/lib/layout";
import { startSync } from "@/lib/state";
import { useTheme } from "@/lib/theme";
import { WindowControlsRoom } from "../../modules/window-controls/src";

// Home is always the first screen, under the chat that is open.
export const unstable_settings = { anchor: "index" };

/**
 * Every screen, in one stack. A window of one column keeps the person's
 * agents in a side menu, which stays still while the screens slide aside to
 * uncover it. A window that splits keeps the agents in a column at its left,
 * with the stack beside it, and has no menu. Either way a chat takes the
 * place of the one before it without moving, and Back has nowhere to go. On
 * a chat and on the home screen, Today, a swipe right opens the menu,
 * diagonals included, and a sheet over either keeps its swipes to itself.
 * Their scroll waits for the menu to judge each drag
 * (`ScrollWaitsForMenuSwipe` in the list): more right than up or down is the
 * menu's, anything else is the list's or a message's. The menu gives a light
 * tap as it opens and lowers the keyboard, and shuts when a chat or Today
 * opens, as from a notification, and when the phone disconnects. The strip under the status bar where every
 * screen's top buttons sit measures the room the window's controls take
 * there.
 */
export default function Layout() {
  const theme = useTheme();
  const paired = usePaired();
  const fresh = useFresh();
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [controls, setControls] = useState(0);
  const layout = useWindowLayout(controls);
  // A phone that has just paired shows what it paired with across the whole window, before its agents.
  const split = layout.split && paired && !fresh;
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useMemo(() => ({ open: () => setMenuOpen(true) }), []);
  // The menu is behind a chat and behind Today.
  const overMenu = pathname === "/" || pathname.startsWith("/chat/");
  // The drawer builds its swipe with gesture-handler's legacy builder. Both
  // ends of the offset are set, since the builder keeps the drawer's own end
  // for any it isn't given; a screen's width either way is further than a
  // finger can go. While shut, whichever of 8pt right, 8pt left or 8pt up or
  // down comes first decides, so the menu takes a drag that heads more right
  // than up or down. Once open, a swipe across closes it.
  const swipeOpensMenu = useCallback(
    (swipe: LegacyPanGesture) =>
      menuOpen ? swipe.activeOffsetX([-14, 14]).failOffsetY([-10, 10]) : swipe.activeOffsetX([-width, 8]).failOffsetX([-8, width]).failOffsetY([-8, 8]),
    [menuOpen, width],
  );
  useEffect(startSync, []);
  useEffect(() => {
    if (!menuOpen) return;
    haptics.menu();
    Keyboard.dismiss();
  }, [menuOpen]);
  // The menu shuts when there is nothing for it to be over: the phone has disconnected, or the window has split.
  if (menuOpen && (!paired || split)) setMenuOpen(false);
  useEffect(() => onOpenChat(() => setMenuOpen(false)), []);

  const base = theme.dark ? DarkTheme : DefaultTheme;
  const navigation = {
    ...base,
    colors: { ...base.colors, primary: theme.tintInk, background: theme.bg, card: theme.bg, text: theme.ink, border: theme.line },
  };

  // The home screen and a chat float their own controls over their content. A sheet has the system's bar.
  // The gesture root is what lets a row and a message follow a swipe.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <ThemeProvider value={navigation}>
          <WindowLayout.Provider value={layout}>
            <StatusBar style="auto" />
            <SideMenu.Provider value={menu}>
              <Drawer
                open={menuOpen}
                onOpen={menu.open}
                onClose={() => setMenuOpen(false)}
                drawerType="back"
                swipeEnabled={!split && (menuOpen || overMenu)}
                swipeEdgeWidth={width}
                configureGestureHandler={swipeOpensMenu}
                style={{ backgroundColor: theme.field }}
                drawerStyle={{ width: Math.min(width * 0.8, 340), backgroundColor: theme.field }}
                overlayStyle={styles.overlay}
                renderDrawerContent={() => (split || !(menuOpen || overMenu) ? null : <Menu />)}>
                <Shell>
                  <View style={styles.columns}>
                    {split ? (
                      <View style={[styles.sidebar, { borderRightColor: theme.line }]}>
                        <AgentList />
                      </View>
                    ) : null}
                    <View style={styles.stack}>
                      <Stack screenOptions={{ headerShown: false }}>
                        {/* A phone that hasn't paired with a computer has the welcome and pairing screens and nothing else, and opens on welcome. Once paired, it has everything but those. */}
                        <Stack.Protected guard={paired} redirectTo="/welcome">
                          <Stack.Screen name="index" />
                          {/* What a phone that has just paired shows first, which only its own buttons leave. */}
                          <Stack.Screen name="paired" options={{ animation: "fade", gestureEnabled: false }} />
                          <Stack.Screen name="chat/[id]" options={CHAT_IN_PLACE} />
                          <Stack.Screen name="new-agent" options={{ ...SHEET_BAR, presentation: "formSheet", sheetAllowedDetents: [0.62, 1], sheetGrabberVisible: true }} />
                          {/* The drawer where what an agent answers with is chosen, which comes up over its chat and pulls up to show all of a long list. */}
                          <Stack.Screen name="model/[id]" options={{ ...SHEET_BAR, presentation: "formSheet", sheetAllowedDetents: [0.75, 1], sheetGrabberVisible: true }} />
                          {/* The drawer of the skills an agent works with, which puts the one chosen in the message being written. */}
                          <Stack.Screen name="skills/[id]" options={{ ...SHEET_BAR, presentation: "formSheet", sheetAllowedDetents: [0.75, 1], sheetGrabberVisible: true }} />
                          {/* An agent's page and Settings, each a sheet over what is behind with screens of its own, which bring their bars. */}
                          <Stack.Screen name="agent/[id]" options={{ presentation: "modal" }} />
                          <Stack.Screen name="settings" options={{ presentation: "modal" }} />
                          {/* A job, a commitment, a fact, a chat's pins and an exchange between two agents, each a sheet of one screen. */}
                          <Stack.Screen name="job" options={{ ...SHEET_BAR, presentation: "modal" }} />
                          <Stack.Screen name="commitment" options={{ ...SHEET_BAR, presentation: "modal" }} />
                          <Stack.Screen name="fact" options={{ ...SHEET_BAR, presentation: "modal" }} />
                          <Stack.Screen name="pins" options={{ ...SHEET_BAR, presentation: "modal" }} />
                          <Stack.Screen name="exchange" options={{ ...SHEET_BAR, ...CLEAR_BAR, presentation: "modal" }} />
                          {/* The scanner over Settings that adds a computer, up as the camera is. */}
                          <Stack.Screen name="add-computer" options={{ presentation: "fullScreenModal", animation: "fade", contentStyle: { backgroundColor: theme.viewer }, statusBarStyle: "light" }} />
                          <Stack.Screen
                            name="camera"
                            // Full screen and a quick fade, so the camera is up the moment it's chosen. The status bar is light on its black.
                            options={{ presentation: "fullScreenModal", animation: "fade", animationDuration: 150, contentStyle: { backgroundColor: theme.viewer }, statusBarStyle: "light" }}
                          />
                        </Stack.Protected>
                        <Stack.Protected guard={!paired}>
                          <Stack.Screen name="(unpaired)" options={{ animation: "fade" }} />
                        </Stack.Protected>
                      </Stack>
                    </View>
                  </View>
                </Shell>
              </Drawer>
            </SideMenu.Provider>
            <WindowControlsRoom pointerEvents="none" onRoom={({ nativeEvent }) => setControls(nativeEvent.leading)} style={[styles.controls, { top: insets.top }]} />
          </WindowLayout.Provider>
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

// A sheet of one screen shows the system's bar, with its title and buttons.
const SHEET_BAR = { headerShown: true, title: "" } as const;

// An exchange draws its own header and the fade under it, so its bar is clear over them.
const CLEAR_BAR = { headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" } } as const;

// A chat shows in place, and has no swipe back to the home screen under it.
const CHAT_IN_PLACE = { animation: "none", gestureEnabled: false } as const;

/** The side menu the screens slide off: the person's agents, which fade up from faint as the screens uncover them. */
function Menu() {
  const progress = useDrawerProgress();
  const fade = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0, 1], [0.3, 1], "clamp") }));
  return (
    <Animated.View style={[styles.menu, fade]}>
      <AgentList />
    </Animated.View>
  );
}

const SHELL_RADIUS = 48;

/**
 * The screens as they slide aside off the side menu: their corners round off
 * early in the slide, and a soft shadow and a hairline edge draw in, so they
 * read as a card lifted over the menu's colour. The shadow sits on an outer
 * view, since the inner one clips the screens to the rounded corners and a
 * clipped view drops its shadow.
 */
function Shell({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const progress = useDrawerProgress();
  const rounded = useAnimatedStyle(() => ({ borderRadius: interpolate(progress.value, [0, 0.15], [0, SHELL_RADIUS], "clamp") }));
  const lifted = useAnimatedStyle(() => ({ shadowOpacity: interpolate(progress.value, [0, 1], [0, 0.14], "clamp") }));
  const edge = useAnimatedStyle(() => ({ opacity: interpolate(progress.value, [0, 0.15], [0, 1], "clamp") }));
  return (
    <Animated.View style={[styles.lift, { backgroundColor: theme.bg }, rounded, lifted]}>
      <Animated.View style={[styles.shell, rounded]}>
        {children}
        <Animated.View pointerEvents="none" style={[styles.edge, { borderColor: theme.line }, rounded, edge]} />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: { backgroundColor: "transparent" },
  menu: { flex: 1 },
  controls: { position: "absolute", left: 0, right: 0, height: BAR_HEIGHT },
  columns: { flex: 1, flexDirection: "row" },
  sidebar: { width: SIDEBAR_WIDTH, borderRightWidth: StyleSheet.hairlineWidth },
  stack: { flex: 1 },
  lift: { flex: 1, shadowColor: "#000", shadowRadius: 28, shadowOffset: { width: -6, height: 0 } },
  shell: { flex: 1, overflow: "hidden" },
  edge: { ...StyleSheet.absoluteFill, borderWidth: StyleSheet.hairlineWidth },
});
