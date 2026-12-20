import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { SERVER_NAME_CHARS, type Connected } from "@server/contract.ts";
import { ApiError } from "@client/api.ts";
import { ACCOUNTS_NOTE, MAC_ONLY, SERVERS_NOTE, connectedAs, connectionGroups, connectionProblem, takesAccounts } from "@client/connections.ts";
import { confirmRemoveConnection, problem } from "../lib/alerts.ts";
import { useActiveComputer } from "../lib/computers.ts";
import { cn } from "../lib/cn.ts";
import { UPDATE, addServer, connect, loadConnections, setLocalConnection, useConnections, useSignIn } from "../lib/store.ts";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose, DialogFooter, DialogHeader } from "../ui/Dialog.tsx";
import { Input } from "../ui/Input.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { Switch } from "../ui/Switch.tsx";
import { Failure, Group, Groups, Loading, SectionTitle } from "./Group.tsx";

/** Opens a connection's sign-in, and says so when it fails. */
const signIn = ({ connection }: Connected) => void connect(connection).catch((reason) => problem("Couldn't connect", reason));

/**
 * The apps the person's agents can use as them, in three groups. An app they
 * sign in to has what connecting it lets the agents do, or the accounts it is
 * connected as, and buttons that connect it through the app's own sign-in in
 * the browser, add an account or remove one. An app of the Mac's own has a
 * switch. A tool server is one the person adds by its address, signs in to
 * when it asks, and removes. It shows what the app last had while it asks the computer again.
 */
export function Connections() {
  const computer = useActiveComputer();
  const connections = useConnections();
  const groups = connections ? connectionGroups(connections) : null;
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    loadConnections().catch((reason) => {
      // A Sidebots on the computer that has no connections answers that it has no such thing.
      if (reason instanceof ApiError && reason.status === 404) return setFailure(`${UPDATE.computer} to connect your apps.`);
      setFailure(reason instanceof Error ? reason.message : "Something went wrong.");
    });
  }, []);
  return (
    <>
      <SectionTitle>Connections</SectionTitle>
      {groups ? (
        <div data-testid="connections">
          <p className="mb-6 px-0.5 text-sm text-pretty text-ink2">{ACCOUNTS_NOTE}</p>
          <Groups>
            <Group title="Cloud accounts">
              {groups.cloud.map((connected) => (
                <ConnectionRow key={connected.connection} connected={connected} />
              ))}
            </Group>
            <Group title={computer?.host ? `On ${computer.machine}` : "On this Mac"}>
              {groups.local.map((connected) => (
                <ConnectionRow key={connected.connection} connected={connected} />
              ))}
            </Group>
            <Group title="Tool servers" note={SERVERS_NOTE} action={<AddServer />} testId="servers">
              {groups.servers.length
                ? groups.servers.map((connected) => <ConnectionRow key={connected.connection} connected={connected} />)
                : null}
            </Group>
          </Groups>
        </div>
      ) : failure ? (
        <Failure>{failure}</Failure>
      ) : (
        <Loading label="Loading connections" />
      )}
    </>
  );
}

export function ConnectionRow({ connected }: { connected: Connected }) {
  return connected.kind === "local" ? <LocalRow connected={connected} /> : <AccountsRow connected={connected} />;
}

/** The button that adds a tool server, with the dialog it opens, which starts afresh each time. */
function AddServer() {
  const [open, setOpen] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        Add server
      </Button>
      <Dialog open={open} onOpenChange={setOpen} initialFocus={address} testId="add-server">
        <AddServerForm address={address} onAdded={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

/** A tool server's address and the name the person gives it. One that asks for a sign-in has its page opened once it is added. */
function AddServerForm({ address, onAdded }: { address: RefObject<HTMLInputElement | null>; onAdded: () => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signingIn = useSignIn() !== null;
  const ready = Boolean(url.trim() && name.trim());

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await addServer(name.trim(), url.trim());
      onAdded();
      if (added.account === null && !signingIn) signIn(added);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={add} className="flex min-h-0 flex-col">
      <DialogHeader title="Add server" />
      <div className="flex flex-col gap-4 overflow-y-auto px-5 pt-1 pb-3">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Address
          <Input ref={address} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://mcp.example.com/mcp" inputMode="url" spellCheck={false} autoComplete="off" disabled={busy} aria-invalid={error ? true : undefined} aria-describedby="add-server-note" className="font-normal" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Name
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={SERVER_NAME_CHARS} spellCheck={false} autoComplete="off" disabled={busy} className="font-normal" />
        </label>
        <p id="add-server-note" role={error ? "alert" : undefined} className={cn("text-sm text-pretty", error ? "text-danger" : "text-ink2")}>
          {error ?? "If the server asks for a sign-in, its page opens next."}
        </p>
      </div>
      <DialogFooter>
        <DialogClose render={<Button>Cancel</Button>} />
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>
          Add server
        </Button>
      </DialogFooter>
    </form>
  );
}

/** An app or a server the person signs in to, with each account it is connected as under its name. */
function AccountsRow({ connected }: { connected: Connected }) {
  const { connection, name, accounts, kind } = connected;
  const active = useSignIn();
  const waiting = active?.connection === connection ? active : null;
  const start = () => signIn(connected);
  const issue = connectionProblem(connected);
  return (
    <div className="flex flex-col gap-1 px-0.5 py-3" data-testid={`connection-${connection}`}>
      <div className="flex items-center gap-3">
        <AppName connected={connected}>
          {waiting ? (
            <span role="status" className="flex items-center gap-1.5 text-xs text-ink2">
              <Spinner size={12} />
              {waiting.status}
            </span>
          ) : issue ? (
            <AppNote>{issue}</AppNote>
          ) : accounts.length ? null : (
            <AppNote>{connected.allows}</AppNote>
          )}
        </AppName>
        {waiting ? (
          <Button size="sm" onClick={waiting.cancel} disabled={!waiting.cancel} aria-label={`Cancel signing in to ${name}`}>
            Cancel
          </Button>
        ) : !accounts.length ? (
          <Button size="sm" onClick={start} disabled={!!active || connected.available === false} aria-label={kind === "server" ? `Sign in to ${name}` : `Connect ${name}`}>
            {kind === "server" ? "Sign in" : "Connect"}
          </Button>
        ) : takesAccounts(connected) ? (
          <Button size="sm" variant="ghost" className="text-tint-ink" onClick={start} disabled={!!active || connected.available === false} aria-label={`Add account to ${name}`}>
            Add account
          </Button>
        ) : null}
      </div>
      {connectedAs(connected).map(({ account, words, remove }) => (
        <div key={account ?? connection} className="flex animate-fade-in items-center gap-3 pl-9">
          <span data-selectable title={words} className="min-w-0 flex-1 truncate text-xs text-ink2">
            {words}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            onClick={() => void confirmRemoveConnection(connected, account)}
            disabled={waiting !== null}
            aria-label={remove}
          >
            Remove
          </Button>
        </div>
      ))}
    </div>
  );
}

/** One of the Mac's own apps, which is on or off. A click anywhere on the row flips it, and the switch shows where it is going while the computer answers. */
function LocalRow({ connected }: { connected: Connected }) {
  const { connection, name, allows, available } = connected;
  const [pending, setPending] = useState<boolean | null>(null);
  const flip = (next: boolean) => {
    setPending(next);
    setLocalConnection(connection, next)
      .catch((reason) => problem(next ? "Couldn't turn it on" : "Couldn't turn it off", reason))
      .finally(() => setPending(null));
  };
  return (
    <label className="flex items-center gap-3 px-0.5 py-3" data-testid={`connection-${connection}`}>
      <AppName connected={connected}>
        <AppNote>{available === false ? MAC_ONLY : allows}</AppNote>
      </AppName>
      <Switch label={name} checked={pending ?? connected.account !== null} onChange={flip} disabled={pending !== null || available === false} />
    </label>
  );
}

/** An app's logo and name, with what is said of it under the name. */
function AppName({ connected, children }: { connected: Connected; children: ReactNode }) {
  return (
    <>
      <BrandLogo logo={connected.logo} size={24} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-medium">{connected.name}</span>
        {children}
      </span>
    </>
  );
}

function AppNote({ children }: { children: string }) {
  return <span className="text-xs text-pretty text-ink2">{children}</span>;
}
