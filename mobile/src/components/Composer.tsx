import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View, type TextInputInstance, type TextStyle } from "react-native";
import Animated, { FadeIn, LayoutAnimationConfig, useAnimatedStyle, useReducedMotion, withTiming } from "react-native-reanimated";
import { ArrowUp, Plus, Square } from "lucide-react-native";
import type { AgentWithLatest } from "@server/contract";
import { mentionAt, mentionable, sentTo, withMention } from "@client/mentions";
import { MessageMenuView, type MessageMenuAction } from "../../modules/message-menu/src";
import { AttachmentTray, TRAY_HEIGHT, TRAY_TILE_EXIT_MS } from "@/components/AttachmentTray";
import { ModelButton } from "@/components/ModelButton";
import { BUTTONS_ENTERING, BUTTONS_EXITING, DICTATION_ENTERING, DICTATION_EXITING, DictationBar, useFlipAway } from "@/components/DictationBar";
import { IconButton } from "@/components/IconButton";
import { Mentions } from "@/components/Mentions";
import { HoldWords, MicButton, type Hold } from "@/components/MicButton";
import { problem } from "@/lib/alerts";
import { canDictate, useDictation } from "@/lib/dictation";
import type { Picked, PickSource } from "@/lib/files";
import { EASE, HIDE, MOVE, SHOW } from "@/lib/motion";
import { useDictationAsked } from "@/lib/quickActions";
import { updateDraft, useAgents, useDraft } from "@/lib/state";
import { useTheme } from "@/lib/theme";

const FONT_SIZE = 16;
// About one line of the system font at 16pt. The field takes the line height
// the font gives it, as a set one sits the text low in an iOS text view.
const LINE_HEIGHT = 19.5;
const MAX_LINES = 6;
const FIELD_MAX_SCALE = 2;
const INSET = 6;
const BUTTON = 36;
const RADIUS = 28;
// Where the text sits in each shape. At rest it shares one line with the
// buttons; while typing it fills the card above them.
const TEXT_FRAME = {
  resting: { left: INSET + BUTTON + 8, right: INSET + BUTTON * 2 + 10, top: INSET },
  typing: { left: 16, right: 16, top: 16 },
};
// The tray sits at the card's top, its tiles' remove targets reaching to the
// card's edge, with the text below it.
const TRAY_SPACE = TRAY_HEIGHT;

const SKILLS: MessageMenuAction = { id: "skills", title: "Skills", systemImage: "wand.and.stars", group: "skills" };
const ATTACH_ACTIONS: (MessageMenuAction & { id: PickSource })[] = [
  { id: "photos", title: "Photos", systemImage: "photo.on.rectangle" },
  { id: "camera", title: "Camera", systemImage: "camera" },
  { id: "files", title: "Files", systemImage: "folder" },
];

// The most agents offered for a mention at once, which leaves the chat in view over the keyboard.
const MENTIONS = 4;

/**
 * The message field has a + menu for Photos, Camera, Files and the agent's Skills, the agent's
 * model and, on iOS 26 and later, a microphone. The model button shows its provider's logo and opens
 * the drawer where what the agent answers with is chosen. At rest the field
 * is one slim line between the buttons. With focus, a draft or attachments,
 * it shows the model and effort and opens into a card with the text above the
 * buttons, growing with the text up to about six lines, then scrolling;
 * picked photos and files sit in a tray above the text. A message can go
 * with only photos or files. While the agent works and there is nothing to
 * send, the field shows Stop. A tap on the microphone turns the buttons away for the
 * dictation row, whose ✓ adds what the person said to the end of the text.
 * Held down, the microphone records a voice note, which goes on release. An @
 * offers the person's other agents over the field, and a line there says when
 * the message goes straight to them.
 * The field keeps what the person has typed, so typing draws the field again
 * and nothing around it, and the words are there when they leave the chat
 * and come back.
 */
export function Composer({
  agent,
  onSend,
  onNote,
  onSkills,
  onStop,
  placeholder,
  attachments,
  onAttach,
  onRemoveAttachment,
  attachDisabled = false,
}: {
  agent: AgentWithLatest;
  onSend: () => Promise<void>;
  /** Takes a voice note: what it says, and its sound. */
  onNote: (words: string, sound: Picked) => void;
  onSkills: () => void;
  /** Stops the agent's work. Given while the agent works. */
  onStop?: () => void;
  placeholder: string;
  attachments: readonly Picked[];
  /** Opens a picker from the + menu; settles once the picks are in the tray. */
  onAttach: (source: PickSource) => Promise<void>;
  onRemoveAttachment: (file: Picked) => void;
  /** The + rests, as once the message holds as many files as it can. */
  attachDisabled?: boolean;
}) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const inputRef = useRef<TextInputInstance>(null);
  // What the person has typed, which stays with the agent's chat when they leave it and come back.
  const value = useDraft(agent.id, "text");
  const setValue = (text: string) => updateDraft(agent.id, { text });
  const [typing, setTyping] = useState(false);
  // The tray keeps its room until its last tile has faded out, then the card
  // closes over it with its own transition, so the text never runs under a
  // tile that is still going.
  const [hasTray, setHasTray] = useState(attachments.length > 0);
  if (attachments.length > 0 && !hasTray) setHasTray(true);
  useEffect(() => {
    if (attachments.length > 0 || !hasTray) return;
    const timer = setTimeout(() => setHasTray(false), reduceMotion ? 0 : TRAY_TILE_EXIT_MS);
    return () => clearTimeout(timer);
  }, [attachments.length, hasTray, reduceMotion]);
  const open = typing || hasTray || value.length > 0;
  // An invisible copy of the text, laid out at the text's width, gives the field its height.
  const [contentHeight, setContentHeight] = useState(0);
  // The field's font as this phone draws it, which says where its capitals sit.
  const [font, setFont] = useState<LineFont | null>(null);
  const { fontScale } = useWindowDimensions();
  const lineHeight = LINE_HEIGHT * Math.min(fontScale, FIELD_MAX_SCALE);
  const maxHeight = lineHeight * MAX_LINES;
  const canSend = value.trim().length > 0 || attachments.length > 0;
  // With nothing to send, the button stops the agent's work instead.
  const stops = !canSend && onStop !== undefined;
  // Send brightens as there comes to be something to send, and dims as the field empties. Stop is bright.
  const sendStyle = useAnimatedStyle(() => ({ opacity: withTiming(canSend || stops ? 1 : 0.4, EASE) }));
  const dictation = useDictation();
  // A voice note the microphone is held for, which keeps the microphone where it is in place of the dictation row.
  const [hold, setHold] = useState<Hold | null>(null);
  const starting = useRef<Promise<boolean>>(Promise.resolve(false));
  const dictating = dictation.state !== "idle" && !hold;
  const agents = useAgents();
  const [caret, setCaret] = useState(0);
  const mention = typing ? mentionAt(value, Math.min(caret, value.length)) : null;
  const offered = mention ? mentionable(agents, agent.id, mention.typed).slice(0, MENTIONS) : [];
  const replying = useDraft(agent.id, "replyTo") !== null;
  const others = replying ? [] : sentTo(value, agents, agent.id);
  // Asked to dictate from outside the app, it listens, or takes the cursor on a phone that can't turn speech into text.
  useDictationAsked(agent.id, () => {
    if (!canDictate) inputRef.current?.focus();
    else if (!hold && !dictating) void dictation.start();
  });
  // At rest the line of text shares the row the dictation row takes, so it turns away with the buttons.
  const textAway = useFlipAway((dictating || hold !== null) && !open);
  // The words land after whatever the person typed while they were being made.
  const latestValue = useRef(value);
  useEffect(() => {
    latestValue.current = value;
  }, [value]);

  const frame = open ? TEXT_FRAME.typing : TEXT_FRAME.resting;
  const right = frame.right + (!open && stops && canDictate ? BUTTON + 4 : 0);
  const textTop = hasTray ? TRAY_SPACE + 10 : frame.top;
  const textHeight = open ? Math.min(Math.max(contentHeight, lineHeight * 2), maxHeight) : Math.max(BUTTON, lineHeight);
  const fieldHeight = open ? textTop + textHeight + 4 + BUTTON + INSET : textHeight + INSET * 2;
  const layout = reduceMotion ? undefined : MOVE;
  const turn = <T,>(animation: T) => (reduceMotion ? undefined : animation);

  // A picker covers the app and takes the keyboard away while the field
  // still counts itself focused, so asking it to focus again does nothing.
  // Once the picker has gone the field lets go and takes focus back, which
  // brings the keyboard up where the person was typing.
  const attach = (source: PickSource) => {
    const focused = inputRef.current?.isFocused() ?? false;
    void onAttach(source).finally(() => {
      if (!focused) return;
      inputRef.current?.blur();
      requestAnimationFrame(() => inputRef.current?.focus());
    });
  };

  const finishDictating = async () => {
    const said = await dictation.stop();
    if (!said) return;
    const { words, sound } = said;
    if (sound) return onNote(words, sound);
    const text = latestValue.current;
    setValue(text === "" || /\s$/.test(text) ? text + words : `${text} ${words}`);
  };

  const onHold = (next: Hold) => {
    setHold(next);
    if (!hold) starting.current = dictation.start(true);
  };
  const onRelease = async (send: boolean) => {
    setHold(null);
    if (send && dictation.state === "listening") return finishDictating();
    if (!(await starting.current)) return;
    dictation.cancel();
    if (send) problem("No voice note sent", new Error("Hold the microphone until the time starts, then speak."));
  };

  const pickMention = ({ name }: AgentWithLatest) => {
    const next = withMention(value, mention!, name);
    setValue(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => inputRef.current?.setSelection(next.caret, next.caret));
  };

  return (
    <>
      {offered.length ? (
        <Mentions agents={offered} onPick={pickMention} />
      ) : others.length ? (
        <Animated.View entering={SHOW} exiting={HIDE}>
          <Text accessibilityLiveRegion="polite" style={[styles.sentTo, { color: theme.ink2 }]}>
            Goes straight to <Text style={[styles.sentName, { color: theme.ink }]}>{others.join(" and ")}</Text>. The answer comes back here.
          </Text>
        </Animated.View>
      ) : null}
      <Animated.View layout={layout} style={[styles.field, { height: fieldHeight, backgroundColor: theme.field }]}>
        <View
          style={[styles.measure, { left: frame.left, right }]}
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden>
          <Text
            style={styles.text}
            maxFontSizeMultiplier={FIELD_MAX_SCALE}
            onLayout={(event) => setContentHeight(event.nativeEvent.layout.height)}
            onTextLayout={(event) => {
              const line = event.nativeEvent.lines[0];
              if (line) {
                setFont((current) =>
                  current?.ascender === line.ascender && current.capHeight === line.capHeight ? current : { ascender: line.ascender, capHeight: line.capHeight },
                );
              }
            }}>
            {value}
            {"​"}
          </Text>
        </View>
        <Animated.View layout={layout} style={[styles.textFrame, { left: frame.left, right, top: textTop, height: textHeight }]}>
          <Animated.View style={[styles.turning, textAway]} pointerEvents={dictating && !open ? "none" : "auto"}>
            <TextInput
              ref={inputRef}
              value={value}
              onChangeText={setValue}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
              onSelectionChange={({ nativeEvent }) => setCaret(nativeEvent.selection.end)}
              placeholder={placeholder}
              placeholderTextColor={theme.ink2}
              multiline
              scrollEnabled={open && contentHeight > maxHeight}
              style={[styles.text, styles.input, { color: theme.ink }, open ? styles.openLines : restingLine(font, lineHeight)]}
              selectionColor={theme.tintInk}
              maxFontSizeMultiplier={FIELD_MAX_SCALE}
              // iOS reads an empty field's placeholder after its label, so the
              // placeholder names the field until there is text to read.
              accessibilityLabel={value ? placeholder : undefined}
              enablesReturnKeyAutomatically
            />
          </Animated.View>
        </Animated.View>
        {hasTray ? (
          <Animated.View entering={reduceMotion ? undefined : FadeIn.duration(180)} style={styles.tray}>
            <AttachmentTray files={attachments} onRemove={onRemoveAttachment} />
          </Animated.View>
        ) : null}
        {/* Mounted with the field, the row shows without turning; it turns only as dictation starts and ends. */}
        <LayoutAnimationConfig skipEntering>
          {dictating ? (
            <Animated.View entering={turn(DICTATION_ENTERING)} exiting={turn(DICTATION_EXITING)} style={styles.dictation}>
              <DictationBar
                state={dictation.state}
                note={dictation.note}
                levels={dictation.levels}
                seconds={dictation.seconds}
                onCancel={dictation.cancel}
                onConfirm={() => void finishDictating()}
              />
            </Animated.View>
          ) : (
            <>
              <Animated.View entering={turn(BUTTONS_ENTERING)} exiting={turn(BUTTONS_EXITING)} pointerEvents={hold ? "none" : "auto"} style={[styles.corner, styles.leading, hold && styles.away]}>
                {/* The native menu button over the + takes the tap and reads to VoiceOver. */}
                <MessageMenuView
                  actions={attachDisabled ? [SKILLS] : [...ATTACH_ACTIONS, SKILLS]}
                  opensOnTap
                  label="Add photos, files and skills"
                  onAction={({ nativeEvent }) => (nativeEvent.id === SKILLS.id ? onSkills() : attach(nativeEvent.id as PickSource))}
                  style={styles.attach}>
                  <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" >
                    <IconButton icon={Plus} label="Add photos, files and skills" iconSize={22} color={theme.ink} onPress={() => undefined} />
                  </View>
                </MessageMenuView>
              </Animated.View>
              <Animated.View entering={turn(BUTTONS_ENTERING)} exiting={turn(BUTTONS_EXITING)} style={[styles.corner, styles.trailing, open && styles.openTrailing, hold && styles.holding]}>
                {hold ? <HoldWords hold={hold} listening={dictation.state === "listening"} seconds={dictation.seconds} /> : <ModelButton agent={agent} display={open ? "short" : "icon"} />}
                {canDictate ? (
                  <MicButton
                    hold={hold}
                    onTap={() => void dictation.start()}
                    onHold={onHold}
                    onRelease={(send) => void onRelease(send)}
                    onNote={() => void dictation.start(true)}
                  />
                ) : null}
                {open || stops || !canDictate ? (
                  <Animated.View style={[sendStyle, hold && styles.away]}>
                    <Pressable
                      onPress={() => (stops ? onStop() : canSend && void onSend())}
                      disabled={!canSend && !stops}
                      accessibilityRole="button"
                      accessibilityLabel={stops ? "Stop" : "Send message"}
                      accessibilityState={{ disabled: !canSend && !stops }}
                      hitSlop={8}
                      style={({ pressed }) => [styles.round, { backgroundColor: theme.tint, opacity: pressed ? 0.75 : 1 }]}>
                      {/* The arrow and the square fade through each other as the button changes what it does. */}
                      {stops ? (
                        <Animated.View key="stop" entering={SHOW} exiting={HIDE} style={styles.glyph}>
                          <Square size={13} strokeWidth={2.5} color={theme.onTint} fill={theme.onTint} />
                        </Animated.View>
                      ) : (
                        <Animated.View key="send" entering={SHOW} exiting={HIDE} style={styles.glyph}>
                          <ArrowUp size={18} strokeWidth={2.5} color={theme.onTint} />
                        </Animated.View>
                      )}
                    </Pressable>
                  </Animated.View>
                ) : null}
              </Animated.View>
            </>
          )}
        </LayoutAnimationConfig>
      </Animated.View>
    </>
  );
}

/** Where a font's capitals sit in its line: the baseline's depth from the line's top, and their height. */
type LineFont = { ascender: number; capHeight: number };

/**
 * At rest the one line's capitals sit in the middle of the buttons' row, as
 * the + and Send do. The padding comes from the phone's own font, since a
 * fixed one fits only the font it was measured on. Until the font is
 * measured the line takes half the room it leaves.
 */
function restingLine(font: LineFont | null, lineHeight: number): TextStyle {
  const paddingTop = Math.max(0, font ? BUTTON / 2 + font.capHeight / 2 - font.ascender : (BUTTON - lineHeight) / 2);
  return { paddingTop, textAlignVertical: "top" };
}

const styles = StyleSheet.create({
  field: { borderRadius: RADIUS, borderCurve: "continuous", overflow: "hidden" },
  measure: { position: "absolute", top: 0, opacity: 0 },
  text: { includeFontPadding: false, fontWeight: "400", fontSize: FONT_SIZE },
  textFrame: { position: "absolute" },
  tray: { position: "absolute", top: 0, left: 0, right: 0 },
  input: { flex: 1, padding: 0, paddingBottom: 0 },
  turning: { flex: 1 },
  // Open, the lines start at the top; Android's field centres them unless told.
  openLines: { paddingTop: 0, textAlignVertical: "top" },
  corner: { position: "absolute", bottom: INSET, flexDirection: "row", alignItems: "center" },
  leading: { left: INSET },
  // The + takes a full 44pt tap around its 36pt button, reaching past it into the card's edge.
  attach: { width: 44, height: 44, margin: -4, alignItems: "center", justifyContent: "center" },
  trailing: { right: INSET, gap: 4 },
  openTrailing: { left: INSET + BUTTON + 8, justifyContent: "flex-end" },
  // A held microphone stays where it was, with its words from the field's edge to it.
  holding: { left: INSET, justifyContent: "flex-end" },
  away: { opacity: 0 },
  sentTo: { fontSize: 13, lineHeight: 18, paddingHorizontal: 10, paddingBottom: 8 },
  sentName: { fontWeight: "600" },
  dictation: { position: "absolute", left: INSET, right: INSET, bottom: INSET },
  round: { width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: "center", justifyContent: "center" },
  glyph: { position: "absolute" },
});
