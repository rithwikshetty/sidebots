import { useEffect, useState, type FormEvent } from "react";
import { Check, Laptop, Monitor } from "lucide-react";
import type { Computer } from "../../bridge.ts";
import { problem } from "../lib/alerts.ts";
import { cn } from "../lib/cn.ts";
import { loadComputers, useComputers } from "../lib/computers.ts";
import { useConnection, useOnline } from "../lib/store.ts";
import { Button } from "../ui/Button.tsx";
import { confirm } from "../ui/Confirm.tsx";
import { Input } from "../ui/Input.tsx";
import { Failure, Group, Loading, SectionTitle } from "./Group.tsx";

const words = (reason: unknown) => (reason instanceof Error ? reason.message : "Something went wrong.");

/**
 * The computers whose agents this app can show: the one it runs on, and the
 * others it has paired with. The one in use says how the app stands with it,
 * and each other has a button that switches to it, for which the app closes
 * and opens again. It needs no server, so a person whose computer is out of
 * reach can leave it here. Removing one tells it first, and when it can't be
 * told, asks whether to remove it from this Mac alone.
 */
export function Computers() {
  const computers = useComputers();
  const [failure, setFailure] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The computer just added, whose Switch is then the next thing to do.
  const [added, setAdded] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; with: "switch" | "remove" } | null>(null);
  useEffect(() => void loadComputers().catch((reason) => setFailure(words(reason))), []);

  async function switchTo({ id, machine }: Computer) {
    setBusy({ id, with: "switch" });
    // The button stays busy until the app closes.
    await window.desktop.switchComputer(id).catch((reason) => {
      problem(`Couldn't switch to ${machine}`, reason);
      setBusy(null);
    });
  }

  async function remove({ id, machine }: Computer) {
    if (!(await confirm({ title: `Remove ${machine}?`, message: "Its agents and their chats stay on it. To use it from here again, pair it with a new link.", action: "Remove", destructive: true }))) return;
    setBusy({ id, with: "remove" });
    try {
      await window.desktop.removeComputer(id).catch(async () => {
        if (await confirm({ title: `Couldn't tell ${machine}`, message: `It may be asleep, off or offline. If you remove it anyway, only this Mac forgets it, and ${machine} lists this Mac under Phones until you remove it there.`, action: "Remove anyway", destructive: true })) await window.desktop.removeComputer(id, true);
      });
      await loadComputers();
    } catch (reason) {
      problem(`Couldn't remove ${machine}`, reason);
    }
    setBusy(null);
  }

  return (
    <>
      <SectionTitle>Computers</SectionTitle>
      <p className="mb-4 px-0.5 text-sm text-pretty text-ink2">Each computer has its own agents, chats and connections. Sidebots shows one computer at a time, and reopens when you switch.</p>
      {computers.length ? (
        <div className="flex flex-col gap-4">
          <Group testId="computers">
            {computers.map((computer) => (
              <Row
                key={computer.id}
                computer={computer}
                fresh={computer.id === added}
                busy={busy?.id === computer.id ? busy.with : undefined}
                disabled={busy !== null}
                onSwitch={() => void switchTo(computer)}
                onRemove={() => void remove(computer)}
              />
            ))}
          </Group>
          {adding ? (
            <AddComputer
              onAdded={(id) => {
                setAdded(id);
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          ) : (
            <Button className="self-start" disabled={busy !== null} onClick={() => setAdding(true)} data-testid="add-computer">
              Add a computer
            </Button>
          )}
        </div>
      ) : failure ? (
        <Failure>{failure}</Failure>
      ) : (
        <Loading label="Loading computers" />
      )}
    </>
  );
}

/** A computer: its name, and under it how the app stands with it while it is in use, or which one it is. */
function Row({ computer, fresh, busy, disabled, onSwitch, onRemove }: { computer: Computer; fresh: boolean; busy?: "switch" | "remove"; disabled: boolean; onSwitch: () => void; onRemove: () => void }) {
  const { id, machine, host, active } = computer;
  const connection = useConnection();
  const online = useOnline();
  const reached = online && connection.phase === "ready";
  const Icon = host ? Monitor : Laptop;
  const standing = { starting: "Connecting…", setup: "Not set up yet", ready: online ? "Connected" : "Out of reach", failed: connection.phase === "failed" ? connection.message : "" }[connection.phase];
  return (
    <div className="flex animate-fade-in items-center gap-3 px-0.5 py-3" aria-current={active || undefined} data-testid={`computer-${id}`}>
      <span className="grid size-7 shrink-0 place-items-center text-ink2">
        <Icon aria-hidden className="size-4" strokeWidth={2} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span data-selectable className="truncate text-sm font-medium">
          {machine}
        </span>
        {active ? (
          <span role="status" className="flex items-center gap-1.5 text-xs text-ink2">
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full transition-colors duration-200", reached ? "bg-ok" : "bg-ink3")} />
            {standing}
          </span>
        ) : (
          <span data-selectable title={host ?? undefined} className="truncate text-xs text-ink2">
            {host ?? "This computer"}
          </span>
        )}
      </div>
      {active ? (
        <span className="flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-sm font-medium text-ink2">
          <Check aria-hidden className="size-4 text-tint-ink" strokeWidth={2.25} />
          In use
        </span>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          {host ? (
            <Button size="sm" variant="ghost" className="text-danger" busy={busy === "remove"} disabled={disabled} onClick={onRemove} aria-label={`Remove ${machine}`}>
              Remove
            </Button>
          ) : null}
          <Button size="sm" variant={fresh ? "primary" : "secondary"} busy={busy === "switch"} disabled={disabled} onClick={onSwitch} aria-label={`Switch to ${machine}`}>
            Switch
          </Button>
        </div>
      )}
    </div>
  );
}

/** Pairs the app with another computer, from the link that computer makes. `onAdded` hears its id once it is in the list. */
function AddComputer({ onAdded, onCancel }: { onAdded: (id: string) => void; onCancel: () => void }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy || !link.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const id = await window.desktop.addComputer(link.trim());
      await loadComputers();
      onAdded(id);
    } catch (reason) {
      setError(words(reason));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={add} className="flex max-w-[520px] animate-fade-in flex-col px-0.5 py-2" data-testid="add-computer-form">
      <h3 className="text-base font-semibold">Add a computer</h3>
      <p className="mt-1 text-sm text-pretty text-ink2">On the other computer, open Settings in Sidebots, choose Phones, then Pair a phone, and copy the link. Each link works once.</p>
      <Input
        autoFocus
        value={link}
        onChange={(event) => setLink(event.target.value)}
        placeholder="Paste the pairing link"
        aria-label="Pairing link"
        aria-invalid={error !== null || undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        className="mt-3"
        data-testid="computer-link"
      />
      {error ? (
        <p role="alert" className="mt-2 animate-fade-in text-xs text-pretty wrap-anywhere text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!link.trim()}>
          Add
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
