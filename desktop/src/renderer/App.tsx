// The window: where the app stands with the server on the computer in use, and
// once it is ready, the agents and their chats, with the new agent and
// commitment dialogs over them. Settings opens over any of it, so the person
// can switch from a computer that is out of reach. Once the window holds a copy of the agents, it keeps
// showing them while the server is out of reach or starting, as the phone
// does, and only nobody set up or another version of the contract takes their
// place. Someone the computer has just set up is first shown the steps that
// come after setup.

import { useState } from "react";
import { useNotifications } from "./lib/notify.ts";
import { useAvatars, useConnection } from "./lib/store.ts";
import { useOpenChat } from "./lib/view.ts";
import { Settings } from "./settings/Settings.tsx";
import { CommitmentDialog } from "./shell/CommitmentDialog.tsx";
import { Frame } from "./shell/Frame.tsx";
import { NewAgent } from "./shell/NewAgent.tsx";
import { Failed, Setup, Starting } from "./shell/Screens.tsx";
import { Welcome } from "./shell/Welcome.tsx";
import { useShortcuts } from "./shell/shortcuts.ts";
import { ConfirmDialog } from "./ui/Confirm.tsx";
import { ToastProvider } from "./ui/Toast.tsx";
import { TooltipProvider } from "./ui/Tooltip.tsx";

export function App() {
  const connection = useConnection();
  // The avatars come with the server's first answer and are saved with the rest, so the window holds a copy once it has them.
  const held = useAvatars().length > 0;
  const kept = held && (connection.phase === "starting" || (connection.phase === "failed" && !connection.behind));
  const ready = connection.phase === "ready" || kept;
  useShortcuts(ready);
  return (
    <ToastProvider>
      <TooltipProvider>
        <div data-phase={connection.phase} className="h-full">
          {ready ? <Ready /> : connection.phase === "setup" ? <Setup /> : connection.phase === "failed" ? <Failed message={connection.message} /> : <Starting />}
        </div>
        <Settings />
        <ConfirmDialog />
      </TooltipProvider>
    </ToastProvider>
  );
}

function Ready() {
  useNotifications();
  const chat = useOpenChat();
  const [welcome, setWelcome] = useState(window.desktop.welcome);
  // The steps end when a chat opens: their last button opens the first agent's, and a click on a notification opens another.
  if (welcome && chat) setWelcome(false);
  return (
    <>
      {welcome && !chat ? <Welcome onNobody={() => setWelcome(false)} /> : <Frame />}
      <NewAgent />
      <CommitmentDialog />
    </>
  );
}
