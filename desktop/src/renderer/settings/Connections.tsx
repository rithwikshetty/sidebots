import { useEffect, useState, type ReactNode } from "react";
import type { Connected } from "@server/contract.ts";
import { ApiError } from "@client/api.ts";
import { ACCOUNTS_NOTE, MAC_ONLY, connectionGroups, takesAccounts } from "@client/connections.ts";
import { confirmRemoveConnection, problem } from "../lib/alerts.ts";
import { UPDATE, connect, loadConnections, setLocalConnection, useConnections, useSignIn } from "../lib/store.ts";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Button } from "../ui/Button.tsx";
import { Spinner } from "../ui/Spinner.tsx";
import { Switch } from "../ui/Switch.tsx";
import { Failure, Group, Groups, Loading, SectionTitle } from "./Group.tsx";

/**
 * The apps the person's agents can use as them, in two groups. An app they
 * sign in to has what connecting it lets the agents do, or the accounts it is
 * connected as, and buttons that connect it through the app's own sign-in in
 * the browser, add an account or remove one. An app of the Mac's own has a
 * switch. It shows what the app last had while it asks the computer again.
 */
export function Connections() {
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
            <Group title="On this Mac">
              {groups.local.map((connected) => (
                <ConnectionRow key={connected.connection} connected={connected} />
              ))}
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

/** An app the person signs in to, with each account it is connected as under its name. */
function AccountsRow({ connected }: { connected: Connected }) {
  const { connection, name, accounts } = connected;
  const active = useSignIn();
  const waiting = active?.connection === connection ? active : null;
  const start = () => void connect(connection).catch((reason) => problem("Couldn't connect", reason));
  return (
    <div className="flex flex-col gap-1 px-0.5 py-3" data-testid={`connection-${connection}`}>
      <div className="flex items-center gap-3">
        <AppName connected={connected}>
          {waiting ? (
            <span role="status" className="flex items-center gap-1.5 text-xs text-ink2">
              <Spinner size={12} />
              {waiting.status}
            </span>
          ) : accounts.length ? null : (
            <AppNote>{connected.allows}</AppNote>
          )}
        </AppName>
        {waiting ? (
          <Button size="sm" onClick={waiting.cancel} disabled={!waiting.cancel} aria-label={`Cancel signing in to ${name}`}>
            Cancel
          </Button>
        ) : !accounts.length ? (
          <Button size="sm" onClick={start} disabled={!!active} aria-label={`Connect ${name}`}>
            Connect
          </Button>
        ) : takesAccounts(connected) ? (
          <Button size="sm" variant="ghost" className="text-tint-ink" onClick={start} disabled={!!active} aria-label={`Add account to ${name}`}>
            Add account
          </Button>
        ) : null}
      </div>
      {accounts.map(({ account }, index) => (
        <div key={account} className="flex animate-fade-in items-center gap-3 pl-9">
          <span data-selectable title={account} className="min-w-0 flex-1 truncate text-xs text-ink2">
            {accounts.length > 1 ? (index === 0 ? `${account} · Default` : account) : `Connected as ${account}`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            onClick={() => void confirmRemoveConnection(connected, account)}
            aria-label={accounts.length > 1 ? `Remove ${account} from ${name}` : `Remove ${name}`}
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
