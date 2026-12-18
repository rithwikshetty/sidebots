import { useEffect, useRef, useState } from "react";
import { Download, FolderOpen, Pause, Play } from "lucide-react";
import { isVoiceNote } from "@server/contract.ts";
import { fileMeta, fileName, soundLength, soundName } from "@client/files.ts";
import { problem } from "../lib/alerts.ts";
import { playing } from "../lib/sound.ts";
import { ContextMenu } from "../ui/Menu.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { attachmentUrl, openFile, saveFile, useSentFile } from "./files.ts";

/** A voice note or another sound a message carries: a button that plays it where it is, its name, and how far it has played, which can be dragged. */
export function SoundCard({ agentId, path }: { agentId: string; path: string }) {
  const name = soundName(fileName(path));
  const size = useSentFile(agentId, path)?.size ?? null;
  const player = useRef<HTMLAudioElement>(null);
  const ended = useRef<(() => void) | null>(null);
  const [url, setUrl] = useState<string>();
  const [state, setState] = useState<"still" | "loading" | "playing">("still");
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  useEffect(() => {
    const audio = player.current;
    return () => {
      audio?.pause();
      ended.current?.();
    };
  }, []);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  const still = () => {
    ended.current?.();
    ended.current = null;
    setState("still");
  };
  async function play(): Promise<void> {
    const audio = player.current;
    if (!audio) return;
    if (state !== "still") return audio.pause();
    ended.current = playing(() => audio.pause());
    setState("loading");
    try {
      if (!url) {
        const answer = await fetch(attachmentUrl(agentId, path));
        if (!answer.ok) throw new Error("Sidebots couldn't read that file.");
        const loaded = URL.createObjectURL(await answer.blob());
        if (!player.current) return URL.revokeObjectURL(loaded);
        setUrl(loaded);
        audio.src = loaded;
      }
      await audio.play();
      setState("playing");
    } catch (failure) {
      still();
      if (!(failure instanceof DOMException && failure.name === "AbortError")) problem(`Couldn't play ${name}`, failure);
    }
  }

  const Icon = state === "playing" ? Pause : Play;
  return (
    <ContextMenu
      entries={[
        { label: "Open", icon: FolderOpen, onSelect: () => void openFile(agentId, path) },
        { label: "Save as…", icon: Download, onSelect: () => saveFile(agentId, path) },
      ]}
      className="max-w-full"
    >
      <div className="flex w-[280px] max-w-full items-center gap-2.5 rounded-xl border border-line bg-raised py-2 pr-3 pl-2" data-testid="message-sound">
        <audio
          ref={player}
          onLoadedMetadata={({ currentTarget }) => Number.isFinite(currentTarget.duration) && setLength(currentTarget.duration)}
          onTimeUpdate={({ currentTarget }) => setAt(currentTarget.currentTime)}
          onPause={still}
          onEnded={() => setAt(0)}
        />
        <button
          type="button"
          onClick={() => void play()}
          aria-label={`${state === "still" ? "Play" : "Pause"} ${name}`}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-field text-tint-ink transition-[background-color,scale] hover:bg-hover active:scale-95"
        >
          {state === "loading" ? <Spinner className="text-ink2" /> : <Icon aria-hidden className="size-4 fill-current" strokeWidth={1.75} />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
            <span className="shrink-0 text-xs text-ink2 tabular-nums">{length ? soundLength(at > 0 ? at : length) : isVoiceNote(path) ? "" : fileMeta(name, size)}</span>
          </div>
          <input
            type="range"
            aria-label={`Place in ${name}`}
            aria-valuetext={`${soundLength(at)} of ${soundLength(length)}`}
            min={0}
            max={length || 1}
            step="any"
            value={at}
            disabled={!length}
            onChange={({ currentTarget }) => {
              setAt(currentTarget.valueAsNumber);
              if (player.current) player.current.currentTime = currentTarget.valueAsNumber;
            }}
            className="block h-4 w-full accent-(--tint-ink) disabled:opacity-60"
          />
        </div>
      </div>
    </ContextMenu>
  );
}
