import { X } from "lucide-react";
import { closePanel, type PanelView } from "../lib/view.ts";
import { TopBar } from "../shell/TopBar.tsx";
import { IconButton } from "../ui/Button.tsx";
import { AgentPage } from "./AgentPage.tsx";
import { Browser, BrowserTitle } from "./Browser.tsx";
import { ExchangeTitle, ExchangeView } from "./ExchangeView.tsx";
import { Images, ImagesActions, ImagesTitle } from "./Images.tsx";
import { Note, NoteTitle } from "./Note.tsx";
import { Pins } from "./Pins.tsx";
import { Page, PageActions } from "./Page.tsx";
import { Skills, SkillsTitle } from "./Skills.tsx";

export function Panel({ view }: { view: PanelView }) {
  if (view.kind === "agent") return <AgentPage agentId={view.agentId} tab={view.tab} jobId={view.jobId} factId={view.factId} />;
  return (
    <>
      <TopBar>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid="panel-title">
          <PanelTitle view={view} />
        </h2>
        {view.kind === "page" ? <PageActions view={view} /> : null}
        {view.kind === "images" ? <ImagesActions view={view} /> : null}
        <IconButton icon={X} label="Close" shortcut={["Esc"]} onClick={closePanel} data-testid="close-panel" />
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PanelContent view={view} />
      </div>
    </>
  );
}

type Content = Exclude<PanelView, { kind: "agent" }>;

/** The title the panel's top bar shows for what it shows. */
function PanelTitle({ view }: { view: Content }) {
  if (view.kind === "page") return view.title;
  if (view.kind === "note") return <NoteTitle agentId={view.agentId} />;
  if (view.kind === "exchange") return <ExchangeTitle view={view} />;
  if (view.kind === "pins") return "Pinned messages";

  if (view.kind === "browser") return <BrowserTitle />;
  if (view.kind === "skills") return <SkillsTitle agentId={view.agentId} />;
  return <ImagesTitle view={view} />;
}

/** What the panel at the right shows, under its top bar. */
function PanelContent({ view }: { view: Content }) {
  if (view.kind === "note") return <Note key={`${view.agentId}:${view.note.kind === "memory" ? view.note.name : view.note.kind}`} view={view} />;
  if (view.kind === "exchange") return <ExchangeView key={view.messageId} view={view} />;
  if (view.kind === "browser") return <Browser />;
  if (view.kind === "skills") return <Skills key={view.agentId} agentId={view.agentId} />;
  if (view.kind === "images") return <Images view={view} />;
  if (view.kind === "pins") return <Pins agentId={view.agentId} />;
  return <Page key={view.path} view={view} />;
}
