import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Share as ShareIcon, X } from "lucide-react-native";
import { FILE_LIMIT_NOTICE, MAX_FILES, SIZE_LIMIT_NOTICE, fitsInMessage } from "@client/files";
import { PREVIEW_MAX_BYTES, PREVIEW_NOT_TEXT, PREVIEW_TOO_BIG, TABLE_COLUMNS, TABLE_ROWS, editedName, looksLikeText, parseTable, textFormat, textType, type TextFormat } from "@client/documents";
import { Choices } from "@/components/Choices";
import { IconButton } from "@/components/IconButton";
import { Markdown } from "@/components/Markdown";
import { problem } from "@/lib/alerts";
import type { Picked } from "@/lib/files";
import { haptics } from "@/lib/haptics";
import { useWindowControls } from "@/lib/layout";
import { updateDraft } from "@/lib/state";
import { useTheme, type Theme } from "@/lib/theme";

type Read = { state: "loading" } | { state: "shown"; text: string } | { state: "refused"; reason: string };
const MODES = { read: "Preview", edit: "Edit" } as const;
const CELL_SHORTEST = 64;
const CELL_WIDEST = 220;
const MONO = "Menlo";

/** Reads a text file on the phone, as long as it is small enough and is words. */
async function readText(uri: string): Promise<Read> {
  const file = new File(uri);
  if ((file.size ?? 0) > PREVIEW_MAX_BYTES) return { state: "refused", reason: PREVIEW_TOO_BIG };
  const text = await file.text();
  return looksLikeText(text) ? { state: "shown", text } : { state: "refused", reason: PREVIEW_NOT_TEXT };
}

/** Writes an edited copy under its own new name, in a folder of its own, so the original and earlier copies stay as they were. */
async function keepCopy(name: string, text: string): Promise<Picked> {
  const folder = new Directory(Paths.cache, "edited", String(Date.now()));
  folder.create({ idempotent: true, intermediates: true });
  const copy = new File(folder, editedName(name));
  await copy.write(text);
  return { uri: copy.uri, name: copy.name, type: textType(name), size: copy.size, photo: false };
}

/**
 * A text file a message carries, full screen: Markdown as rich text, CSV and
 * TSV as a table, anything else as plain words. Edit changes a copy, never
 * the file the message carries. Once it is changed, Add to message puts the
 * copy, under its new name, in the message being written to `agentId`, and
 * Share hands the copy on. Before any change Share hands on the file as it
 * came. A file too big to read or that isn't words says so and still shares.
 * `uri` is the copy of the file already on the phone.
 */
export function TextPreview({ name, uri, agentId, onClose }: { name: string; uri: string; agentId?: string; onClose: () => void }) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const controls = useWindowControls();
  const format = textFormat(name) ?? "text";
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [mode, setMode] = useState<keyof typeof MODES>("read");
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const original = read.state === "shown" ? read.text : "";
  const text = draft ?? original;
  const changed = draft !== null && draft !== original;

  useEffect(() => {
    let showing = true;
    readText(uri).then(
      (done) => showing && setRead(done),
      () => showing && setRead({ state: "refused", reason: PREVIEW_NOT_TEXT }),
    );
    return () => {
      showing = false;
    };
  }, [uri]);

  const close = () => {
    if (!changed) return onClose();
    Alert.alert("Discard your changes?", "The file in the message stays as it was.", [
      { text: "Keep editing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: onClose },
    ]);
  };

  const shareOriginal = () => void Share.share({ url: uri }).catch(() => undefined);

  const act = async (then: (copy: Picked) => Promise<void> | void) => {
    setBusy(true);
    try {
      await then(await keepCopy(name, text));
    } catch (failure) {
      problem("Couldn't keep your changes", failure);
    }
    setBusy(false);
  };

  const addToMessage = () =>
    act((copy) => {
      if (!agentId) return;
      updateDraft(agentId, (current) => {
        const files = [...current.files, copy];
        if (files.length > MAX_FILES) throw new Error(FILE_LIMIT_NOTICE);
        if (!fitsInMessage(files)) throw new Error(SIZE_LIMIT_NOTICE);
        return { files };
      });
      haptics.select();
      onClose();
    });

  const shareCopy = () => act((copy) => Share.share({ url: copy.uri }).then(() => undefined, () => undefined));

  return (
    <Modal visible animationType={reduceMotion ? "none" : "slide"} presentationStyle="fullScreen" onRequestClose={close}>
      <KeyboardAvoidingView behavior="padding" style={[styles.screen, { backgroundColor: theme.bg, paddingTop: insets.top }]}>
        <View style={[styles.bar, { marginLeft: controls }]}>
          <IconButton icon={X} label="Close" onPress={close} />
          <Text numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
            {name}
          </Text>
          <IconButton icon={ShareIcon} label={changed ? "Share the edited copy" : "Share"} onPress={changed ? () => void shareCopy() : shareOriginal} disabled={busy} />
        </View>
        {read.state === "shown" ? (
          <View style={styles.modes}>
            <Choices options={MODES} value={mode} onChange={setMode} />
          </View>
        ) : null}
        <View style={styles.body}>
          {read.state === "loading" ? (
            <ActivityIndicator style={StyleSheet.absoluteFill} color={theme.ink2} />
          ) : read.state === "refused" ? (
            <View style={styles.refused}>
              <Text style={[styles.refusedText, { color: theme.ink2 }]}>{read.reason}</Text>
            </View>
          ) : mode === "edit" ? (
            <TextInput
              value={text}
              onChangeText={setDraft}
              multiline
              autoFocus
              autoCorrect={format === "markdown" || format === "text"}
              autoCapitalize={format === "markdown" || format === "text" ? "sentences" : "none"}
              spellCheck={format === "markdown" || format === "text"}
              textAlignVertical="top"
              accessibilityLabel={`Edit ${name}`}
              style={[styles.editor, { color: theme.ink, fontFamily: format === "markdown" ? undefined : MONO }]}
            />
          ) : (
            <Reading text={text} format={format} theme={theme} />
          )}
        </View>
        {changed ? (
          <View style={[styles.foot, { borderTopColor: theme.line, paddingBottom: insets.bottom + 10 }]}>
            <Text style={[styles.footNote, { color: theme.ink2 }]}>{`Your changes are a copy, ${editedName(name)}. The file in the message stays as it was.`}</Text>
            <View style={styles.footButtons}>
              <Pill label="Discard" onPress={() => setDraft(null)} theme={theme} disabled={busy} />
              {agentId ? <Pill label="Add to message" onPress={() => void addToMessage()} theme={theme} primary disabled={busy} /> : null}
            </View>
          </View>
        ) : (
          <View style={{ height: insets.bottom }} />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** The text as it reads: Markdown as rich text, a table as rows and columns, anything else as plain words. */
function Reading({ text, format, theme }: { text: string; format: TextFormat; theme: Theme }) {
  if (format === "csv" || format === "tsv") return <TableView text={text} format={format} theme={theme} />;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {format === "markdown" ? (
        <Markdown text={text} on="page" />
      ) : (
        <Text selectable style={[styles.plain, { color: theme.ink }]}>
          {text}
        </Text>
      )}
    </ScrollView>
  );
}

/** CSV or TSV as a table that scrolls both ways, its first row as the header. Only the first rows and columns are drawn, and a line says when there are more. */
function TableView({ text, format, theme }: { text: string; format: "csv" | "tsv"; theme: Theme }) {
  const { rows, more } = useMemo(() => parseTable(text, format), [text, format]);
  const widths = useMemo(() => {
    const columns = Math.max(0, ...rows.map((row) => row.length));
    return Array.from({ length: columns }, (_, column) => {
      const longest = Math.max(0, ...rows.slice(0, 100).map((row) => Math.min(30, (row[column] ?? "").length)));
      return Math.min(CELL_WIDEST, Math.max(CELL_SHORTEST, longest * 8 + 24));
    });
  }, [rows]);
  if (rows.length === 0) return <Text style={[styles.refusedText, styles.refused, { color: theme.ink2 }]}>This table is empty.</Text>;
  const width = widths.reduce((total, each) => total + each, 0);
  return (
    <View style={styles.body}>
      {more ? <Text style={[styles.tableNote, { color: theme.ink2 }]}>{`Showing the first ${TABLE_ROWS} rows and ${TABLE_COLUMNS} columns. Share the file to see all of it.`}</Text> : null}
      <ScrollView horizontal contentContainerStyle={styles.tableRoom}>
        <FlatList
          style={{ width }}
          data={rows}
          keyExtractor={(_, index) => String(index)}
          stickyHeaderIndices={[0]}
          initialNumToRender={40}
          renderItem={({ item, index }) => (
            <View style={[styles.row, { borderBottomColor: theme.line, backgroundColor: index === 0 ? theme.field : theme.bg }]}>
              {widths.map((cellWidth, column) => (
                <Text key={column} selectable numberOfLines={3} style={[styles.cell, { width: cellWidth, color: theme.ink, fontWeight: index === 0 ? "600" : "400" }]}>
                  {item[column] ?? ""}
                </Text>
              ))}
            </View>
          )}
        />
      </ScrollView>
    </View>
  );
}

function Pill({ label, onPress, theme, primary = false, disabled = false }: { label: string; onPress: () => void; theme: Theme; primary?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.pill, { backgroundColor: primary ? theme.tint : theme.field, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}>
      <Text style={[styles.pillLabel, { color: primary ? theme.onTint : theme.ink }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { height: 56, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 },
  title: { flex: 1, textAlign: "center", fontWeight: "500", fontSize: 15, lineHeight: 20 },
  modes: { paddingHorizontal: 16, paddingBottom: 8 },
  body: { flex: 1 },
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 32 },
  plain: { fontFamily: MONO, fontSize: 14, lineHeight: 20 },
  editor: { flex: 1, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16, fontSize: 15, lineHeight: 21 },
  refused: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  refusedText: { fontSize: 15, lineHeight: 20, textAlign: "center" },
  tableNote: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingBottom: 6 },
  tableRoom: { paddingHorizontal: 12 },
  row: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { paddingHorizontal: 8, paddingVertical: 6, fontSize: 14, lineHeight: 19 },
  foot: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingTop: 10, gap: 10 },
  footNote: { fontSize: 13, lineHeight: 18 },
  footButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 10 },
  pill: { minHeight: 44, paddingHorizontal: 18, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  pillLabel: { fontSize: 16, lineHeight: 20, fontWeight: "600" },
});
