import { useEffect, useMemo, useState } from "react";
import { PREVIEW_MAX_BYTES, PREVIEW_NOT_TEXT, PREVIEW_TOO_BIG, TABLE_COLUMNS, TABLE_ROWS, editedName, looksLikeText, parseTable, textFormat, textType, type TextFormat } from "@client/documents.ts";
import { problem } from "../lib/alerts.ts";
import { updateDraft } from "../lib/store.ts";
import { useOpenChat } from "../lib/view.ts";
import { Button } from "../ui/Button.tsx";
import { confirm } from "../ui/Confirm.tsx";
import { Dialog, DialogHeader } from "../ui/Dialog.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { showToast } from "../ui/Toast.tsx";
import { attachmentUrl, openFile, saveFile, withAdded } from "./files.ts";
import { Markdown } from "./Markdown.tsx";

type Read = { state: "loading" } | { state: "shown"; text: string } | { state: "refused"; reason: string };
const MODES = { read: "Preview", edit: "Edit" } as const;

/** Reads a sent file from the server as text, as long as it is small enough and is words. A file the server says is too big isn't read at all. */
async function readSent(agentId: string, path: string, signal: AbortSignal): Promise<Read> {
  const answer = await fetch(attachmentUrl(agentId, path), { signal }).catch(() => undefined);
  if (!answer?.ok) return { state: "refused", reason: "Sidebots couldn't read that file. Try again once Sidebots is back." };
  if (Number(answer.headers.get("Content-Length")) > PREVIEW_MAX_BYTES) {
    void answer.body?.cancel();
    return { state: "refused", reason: PREVIEW_TOO_BIG };
  }
  const text = await answer.text();
  if (text.length > PREVIEW_MAX_BYTES) return { state: "refused", reason: PREVIEW_TOO_BIG };
  return looksLikeText(text) ? { state: "shown", text } : { state: "refused", reason: PREVIEW_NOT_TEXT };
}

/** Saves text where the person chooses, as the system's own save dialog asks, under `name`. */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: textType(name) }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * A text file a message carries, in a dialog over the window: Markdown as
 * rich text, CSV and TSV as a table, anything else as plain words. Edit
 * changes a copy, never the file the message carries. Once it is changed the
 * copy, under its new name, can go in the message being written in the open
 * chat, be copied, or be saved where the person chooses. Before any change
 * the file opens in the computer's own app or saves as it came. A file too
 * big to read or that isn't words says so, and still opens and saves.
 */
export function TextPreview({ agentId, path, name, onClose }: { agentId: string; path: string; name: string; onClose: () => void }) {
  const format = textFormat(name) ?? "text";
  const chat = useOpenChat();
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [mode, setMode] = useState<keyof typeof MODES>("read");
  const [draft, setDraft] = useState<string | null>(null);
  const original = read.state === "shown" ? read.text : "";
  const text = draft ?? original;
  const changed = draft !== null && draft !== original;
  const copyName = editedName(name);

  useEffect(() => {
    const reading = new AbortController();
    void readSent(agentId, path, reading.signal).then(
      (done) => !reading.signal.aborted && setRead(done),
      () => !reading.signal.aborted && setRead({ state: "refused", reason: PREVIEW_NOT_TEXT }),
    );
    return () => reading.abort();
  }, [agentId, path]);

  const close = async () => {
    if (changed && !(await confirm({ title: "Discard your changes?", message: "The file in the message stays as it was.", action: "Discard", destructive: true }))) return;
    onClose();
  };

  const addToMessage = () => {
    if (!chat) return;
    try {
      updateDraft(chat.agentId, (current) => {
        const { files, refused } = withAdded(current.files, [new File([text], copyName, { type: textType(name) })]);
        if (refused) throw new Error(refused);
        return { files };
      });
      onClose();
    } catch (failure) {
      problem("Can't add that", failure);
    }
  };

  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => showToast({ title: "Copied" }),
      (failure) => problem("Couldn't copy it", failure),
    );

  return (
    <Dialog open onOpenChange={(open) => !open && void close()} width="sections" className="h-[min(760px,100%)] overflow-hidden" testId="text-preview">
      <DialogHeader title={name} className="border-b border-line" />
      {read.state === "shown" ? (
        <div className="shrink-0 border-b border-line px-5">
          <Segmented options={MODES} value={mode} onChange={setMode} label="Show the file or edit a copy" className="w-56" />
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 overflow-auto">
        {read.state === "loading" ? (
          <div className="grid h-full place-items-center text-ink3">
            <Spinner label={`Loading ${name}`} />
          </div>
        ) : read.state === "refused" ? (
          <p className="grid h-full place-items-center px-10 text-center text-sm text-ink2" data-testid="preview-refused">
            {read.reason}
          </p>
        ) : mode === "edit" ? (
          <textarea
            value={text}
            onChange={(event) => setDraft(event.target.value)}
            autoFocus
            spellCheck={format === "markdown" || format === "text"}
            aria-label={`Edit ${name}`}
            className="block size-full resize-none bg-transparent px-5 py-4 font-mono text-sm leading-relaxed text-ink outline-none"
            data-testid="preview-editor"
          />
        ) : (
          <Reading text={text} format={format} />
        )}
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-5 py-3">
        {changed ? (
          <>
            <p className="min-w-0 flex-1 truncate text-xs text-ink2">Your changes are a copy, {copyName}. The file in the message stays as it was.</p>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Discard
            </Button>
            <Button onClick={() => void copy()}>Copy</Button>
            <Button onClick={() => download(copyName, text)}>Save as…</Button>
            {chat ? (
              <Button variant="primary" onClick={addToMessage} data-testid="preview-add">
                Add to message
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span className="flex-1" />
            <Button onClick={() => saveFile(agentId, path)}>Save as…</Button>
            <Button onClick={() => void openFile(agentId, path)}>Open</Button>
          </>
        )}
      </footer>
    </Dialog>
  );
}

/** The text as it reads: Markdown as rich text, a table as rows and columns, anything else as plain words. */
function Reading({ text, format }: { text: string; format: TextFormat }) {
  if (format === "csv" || format === "tsv") return <TableView text={text} format={format} />;
  if (format === "markdown")
    return (
      <div className="mx-auto max-w-[680px] px-5 py-4">
        <Markdown text={text} />
      </div>
    );
  return <pre data-selectable className="px-5 py-4 font-mono text-sm leading-relaxed whitespace-pre-wrap text-ink">{text}</pre>;
}

/** CSV or TSV as a table that scrolls both ways under a header that stays, its first row. Only the first rows and columns are drawn, and a line says when there are more. */
function TableView({ text, format }: { text: string; format: "csv" | "tsv" }) {
  const { rows, more } = useMemo(() => parseTable(text, format), [text, format]);
  if (rows.length === 0) return <p className="grid h-full place-items-center text-sm text-ink2">This table is empty.</p>;
  const [head, ...body] = rows;
  const columns = Math.max(...rows.map((row) => row.length));
  const cells = (row: string[]) => Array.from({ length: columns }, (_, column) => row[column] ?? "");
  return (
    <div data-selectable data-testid="preview-table">
      {more ? <p className="px-5 pt-3 pb-1 text-xs text-ink2">{`Showing the first ${TABLE_ROWS} rows and ${TABLE_COLUMNS} columns. Open the file to see all of it.`}</p> : null}
      <table className="min-w-full border-collapse text-sm">
        <thead className="sticky top-0 bg-field">
          <tr>
            {cells(head).map((cell, column) => (
              <th key={column} className="max-w-[280px] truncate border-b border-line px-3 py-2 text-left font-semibold">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, index) => (
            <tr key={index} className="border-b border-line">
              {cells(row).map((cell, column) => (
                <td key={column} className="max-w-[280px] truncate px-3 py-1.5 align-top" title={cell}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
