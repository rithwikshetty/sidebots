import { createContext, useContext, useMemo } from "react";
import { useColorScheme } from "react-native";

const light = {
  dark: false,
  bg: "#FFFFFF",
  ink: "#000000",
  ink2: "#6D6D72",
  line: "#E5E5EA",
  field: "#F2F2F7",
  card: "#FFFFFF",
  // What sits raised on a field, as the selected tab, set apart from the field in either mode.
  raised: "#FFFFFF",
  faint: "rgba(0, 0, 0, 0.42)",
  bubble: "#E9E9EB",
  tint: "#1F5FD6",
  tintInk: "#1F5FD6",
  onTint: "#FFFFFF",
  // What rules off a quote on the tint.
  onTintQuiet: "rgba(255, 255, 255, 0.6)",
  // The tint as words, marks and dots on the page, as a wash behind a mark, and as the edge of what waits on the person.
  chatInk: "#1F5FD6",
  chatWash: "rgba(31, 95, 214, 0.13)",
  chatLine: "rgba(31, 95, 214, 0.32)",
  // Something that went wrong, or that can't be undone.
  danger: "#D0342C",
  // Something that is working, as a computer within reach.
  ok: "#2E9E4F",
  // The camera and the photo viewer: a picture on black with white controls, in either mode.
  viewer: "#000000",
  viewerInk: "#FFFFFF",
  viewerControl: "rgba(255, 255, 255, 0.14)",
  // A shade over a photo, under the viewer's white marks.
  scrim: "rgba(0, 0, 0, 0.45)",
};

const dark: typeof light = {
  dark: true,
  bg: "#000000",
  ink: "#FFFFFF",
  ink2: "#98989F",
  line: "#2C2C2E",
  field: "#1C1C1E",
  card: "#1C1C1E",
  raised: "#3A3A3C",
  faint: "rgba(255, 255, 255, 0.38)",
  bubble: "#262629",
  tint: "#2A62D4",
  tintInk: "#7EAAFF",
  onTint: "#FFFFFF",
  onTintQuiet: "rgba(255, 255, 255, 0.6)",
  chatInk: "#7EAAFF",
  chatWash: "rgba(42, 98, 212, 0.22)",
  chatLine: "rgba(42, 98, 212, 0.48)",
  danger: "#FF5A4F",
  ok: "#34C759",
  viewer: "#000000",
  viewerInk: "#FFFFFF",
  viewerControl: "rgba(255, 255, 255, 0.14)",
  scrim: "rgba(0, 0, 0, 0.5)",
};

export type Theme = typeof light;

const ChatTint = createContext<string | null>(null);

/**
 * Gives what is inside it one agent's chat colour, as its `tint`: the
 * person's messages, the send button and dictation, and what the chat marks
 * and frames with it, as an ask's card. Back, links and the rest stay the
 * app's blue.
 */
export const ChatColor = ChatTint.Provider;

// How much of a chat's colour shows in a wash of it and at the edge of what it frames, in light and in dark, and how far it is lifted toward white to write with in dark, so the darkest colours read.
const WASH = { light: 0.13, dark: 0.22 };
const LINE = { light: 0.32, dark: 0.48 };
const LIFT = 0.5;

/** The red, green and blue of a colour written `#RRGGBB`, as every chat colour is. */
const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

export function useTheme(): Theme {
  const theme = useColorScheme() === "dark" ? dark : light;
  const chat = useContext(ChatTint);
  return useMemo(() => {
    if (!chat) return theme;
    const mode = theme.dark ? "dark" : "light";
    const [red, green, blue] = channels(chat);
    const lifted = [red, green, blue].map((channel) => Math.round(channel + (255 - channel) * LIFT));
    return {
      ...theme,
      tint: chat,
      chatInk: theme.dark ? `rgb(${lifted.join(", ")})` : chat,
      chatWash: `rgba(${red}, ${green}, ${blue}, ${WASH[mode]})`,
      chatLine: `rgba(${red}, ${green}, ${blue}, ${LINE[mode]})`,
    };
  }, [theme, chat]);
}
