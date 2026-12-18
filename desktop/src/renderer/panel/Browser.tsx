import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Download, Ellipsis, Eraser, Globe, RotateCw, X } from "lucide-react";
import { moveBrowser, useBrowser, useHandBack, usePlace } from "../lib/browser.ts";
import { cn } from "../lib/cn.ts";
import { useAgent } from "../lib/store.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { Button, IconButton } from "../ui/Button.tsx";
import { confirm } from "../ui/Confirm.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Input } from "../ui/Input.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Spinner } from "../ui/Spinner.tsx";

/** What the browser's page is called, in the panel's top bar. */
export function BrowserTitle() {
  return useBrowser().title || "Browser";
}

/** Forgets every sign-in and all that sites keep in the shared browser. */
async function forget(): Promise<void> {
  const yes = await confirm({ title: "Clear all website data?", message: "You'll be signed out of every site in this browser. Your own browsers aren't affected.", action: "Clear data", destructive: true });
  if (yes) moveBrowser("forget");
}

/**
 * The browser the agents share with the person: where it is, who has the
 * page, and the page itself. While an agent has it the person watches, and
 * takes it over with one button. While they have it, the same place hands it
 * back, with what the agent asked them to do and the files it gets.
 */
export function Browser() {
  const browser = useBrowser();
  const { url, loading, back, forward, failed } = browser;
  const locked = browser.agentId !== null && !browser.mine;
  const open = failed === null && (url !== "" || loading);
  const place = usePlace(open);
  return (
    <div className="flex h-full flex-col" data-testid="browser">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2">
        <IconButton icon={ArrowLeft} label="Back" tooltipSide="top" disabled={locked || !back} onClick={() => moveBrowser("back")} />
        <IconButton icon={ArrowRight} label="Forward" tooltipSide="top" disabled={locked || !forward} onClick={() => moveBrowser("forward")} />
        <IconButton icon={loading ? X : RotateCw} label={loading ? "Stop loading" : "Reload"} tooltipSide="top" disabled={locked || (!url && !loading)} onClick={() => moveBrowser(loading ? "stop" : "reload")} />
        <AddressField url={url} locked={locked} />
        {open ? (
          <Button size="sm" onClick={() => moveBrowser("focus")} className="not-focus-visible:sr-only">
            Go to page, F6 returns
          </Button>
        ) : null}
        <Menu
          align="end"
          trigger={<IconButton icon={Ellipsis} label="Browser menu" tooltipSide="top" disabled={locked} data-testid="browser-menu" />}
          entries={[{ label: "Clear website data", icon: Eraser, onSelect: () => void forget(), danger: true }]}
        />
      </div>
      {browser.agentId ? <Holder agentId={browser.agentId} /> : null}
      <div ref={place} className="relative min-h-0 flex-1 border-t border-line" data-testid="browser-page">
        {open ? null : failed ? (
          <EmptyState className="h-full" title="This page isn't available" note={failed}>
            {locked ? null : <Button onClick={() => moveBrowser("reload")}>Try again</Button>}
          </EmptyState>
        ) : (
          <EmptyState
            className="h-full"
            art={<Globe aria-hidden className="size-8 text-ink3" strokeWidth={1.5} />}
            title="One browser for you and your agents"
            note="Open a site here, or ask an agent to. Sites you sign in to stay signed in, apart from your own browsers."
          />
        )}
      </div>
    </div>
  );
}

/** Where the page is, and where the person types where to go. It reads as the site's address until they start to type. */
function AddressField({ url, locked }: { url: string; locked: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [url]);
  return (
    <Input
      aria-label="Web address"
      placeholder="Type a web address"
      value={typed ?? url}
      readOnly={locked}
      spellCheck={false}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={() => setTyped(null)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && typed !== null) {
          event.preventDefault();
          setTyped(null);
        }
        if (event.key !== "Enter" || event.nativeEvent.isComposing || locked || !event.currentTarget.value.trim()) return;
        moveBrowser({ go: event.currentTarget.value });
      }}
      className="mx-1 min-w-0 flex-1"
      data-testid="browser-address"
    />
  );
}

/** Who has the page: the agent, with the button that takes it over, or the person, with what they were asked to do, the files they downloaded for the agent and the button that hands it back. */
function Holder({ agentId }: { agentId: string }) {
  const { mine, reason, files } = useBrowser();
  const agent = useAgent(agentId);
  const handBack = useHandBack();
  const name = agent?.name ?? "The agent";
  return (
    <div className={cn("shrink-0 border-t border-line px-3 py-2.5 transition-colors", mine && "bg-field")} data-testid="browser-holder">
      <div className="flex items-center gap-2.5">
        {agent ? <Avatar avatarId={agent.avatar_id} state={mine ? "resting" : "working"} size={28} /> : null}
        <div role="status" className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{mine ? "You have the page" : `${name} is using the page`}</p>
          <p className="text-sm wrap-anywhere text-ink2">{mine ? (reason ?? `${name} waits, and can't see what you type.`) : "You can watch and scroll."}</p>
        </div>
        {mine ? (
          <Button variant="primary" onClick={handBack} data-testid="hand-back">
            Hand back
          </Button>
        ) : (
          <Button onClick={() => moveBrowser("take-over")} data-testid="take-over">
            Take over
          </Button>
        )}
      </div>
      {mine && files.length ? (
        <ul className="mt-2 flex flex-col gap-0.5" aria-label={`Files ${name} gets`}>
          {files.map(({ id, name: file, saved }) => (
            <li key={id} className="flex animate-fade-in items-center gap-2 text-sm">
              {saved ? <Download aria-hidden className="size-3.5 shrink-0 text-ink2" /> : <Spinner size={14} />}
              <span className="min-w-0 flex-1 truncate">{file}</span>
              <IconButton icon={X} size="sm" label={`Don't give ${name} this file`} tooltipSide="top" onClick={() => moveBrowser({ drop: id })} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
