import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { Stack, useNavigation, useRouter } from "expo-router";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import type { Connected } from "@server/contract";
import { ACCOUNTS_NOTE, MAC_ONLY, SERVERS_NOTE, connectedAs, connectionGroups, connectionProblem, takesAccounts } from "@client/connections";
import { BrandLogo } from "@/components/BrandLogo";
import { FadingText } from "@/components/FadingText";
import { Rule, Section } from "@/components/Section";
import { SheetDone } from "@/components/SheetBar";
import { confirmRemoveConnection, problem } from "@/lib/alerts";
import { ApiError, UPDATE, useMachine } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { HIDE, MOVE, SHOW } from "@/lib/motion";
import { connect, loadConnections, setLocalConnection, useConnections, useSignIn } from "@/lib/state";
import { useTheme } from "@/lib/theme";

/**
 * The apps the person's agents can use as them, which Settings opens, and
 * Today opens as a sheet of its own with Done. An app they sign in to has
 * what connecting it lets the agents do, or the accounts it is connected as,
 * and buttons that connect it through the app's own sign-in, add an account
 * or remove one. An app of the Mac's own has a switch. A tool server is one
 * the person adds by its address on a page of its own, signs in to when it
 * asks, and removes. It opens on what the phone last had, and what the computer then says fades in.
 */
export default function ConnectionsPage() {
  const theme = useTheme();
  const router = useRouter();
  const first = useNavigation().getState()?.index === 0;
  const machine = useMachine();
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
      <Stack.Title>Connections</Stack.Title>
      {first ? <SheetDone /> : null}
      <LayoutAnimationConfig skipEntering>
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.page}>
          {groups ? (
            <Animated.View entering={SHOW}>
              <Section title="Cloud accounts" note={ACCOUNTS_NOTE}>
                <Rows connections={groups.cloud} />
              </Section>
              <Section title={`On ${machine ?? "your computer"}`}>
                <Rows connections={groups.local} />
              </Section>
              <Section title="Tool servers" note={SERVERS_NOTE}>
                <Rows connections={groups.servers} />
                <Animated.View layout={MOVE} style={styles.add}>
                  <Action label="Add server" spoken="Add server" onPress={() => router.push("/settings/server")} />
                </Animated.View>
              </Section>
            </Animated.View>
          ) : failure ? (
            <FadingText style={[styles.failure, { color: theme.ink2 }]}>{failure}</FadingText>
          ) : null}
        </ScrollView>
      </LayoutAnimationConfig>
    </>
  );
}

function Rows({ connections }: { connections: Connected[] }) {
  return connections.map((connected, index) => (
    <Animated.View key={connected.connection} layout={MOVE}>
      {index > 0 ? <Rule /> : null}
      {connected.kind === "local" ? <LocalRow connected={connected} /> : <AccountsRow connected={connected} />}
    </Animated.View>
  ));
}

/** An app or a server the person signs in to, with each account it is connected as under its name. */
function AccountsRow({ connected }: { connected: Connected }) {
  const theme = useTheme();
  const { connection, name, allows, accounts, kind } = connected;
  const active = useSignIn();
  const waiting = active?.connection === connection ? active : null;
  const start = () => void connect(connection).catch((reason) => problem("Couldn't connect", reason));
  return (
    <View style={styles.row}>
      <AppName connected={connected} note={waiting?.status ?? (accounts.length ? connectionProblem(connected) : allows)}>
        {waiting ? (
          <Action label="Cancel" spoken={`Cancel signing in to ${name}`} disabled={!waiting.cancel} onPress={() => waiting.cancel?.()} />
        ) : !accounts.length ? (
          <Action label={kind === "server" ? "Sign in" : "Connect"} spoken={kind === "server" ? `Sign in to ${name}` : `Connect ${name}`} disabled={!!active || connected.available === false} onPress={start} />
        ) : takesAccounts(connected) ? (
          <Action label="Add account" spoken={`Add account to ${name}`} disabled={!!active || connected.available === false} onPress={start} />
        ) : null}
      </AppName>
      {connectedAs(connected).map(({ account, words, remove }) => (
        <Animated.View key={account ?? connection} entering={SHOW} exiting={HIDE} layout={MOVE} style={styles.account}>
          <FadingText numberOfLines={1} ellipsizeMode="middle" style={[styles.note, styles.accountName, { color: theme.ink2 }]}>
            {words}
          </FadingText>
          <Action label="Remove" spoken={remove} color={theme.danger} disabled={waiting !== null} onPress={() => confirmRemoveConnection(connected, account)} />
        </Animated.View>
      ))}
    </View>
  );
}

/** One of the Mac's own apps, which is on or off. The switch shows where it is going while the computer answers. */
function LocalRow({ connected }: { connected: Connected }) {
  const theme = useTheme();
  const { connection, name, allows, available } = connected;
  const [pending, setPending] = useState<boolean | null>(null);
  const flip = (next: boolean) => {
    setPending(next);
    setLocalConnection(connection, next)
      .catch((reason) => problem(next ? "Couldn't turn it on" : "Couldn't turn it off", reason))
      .finally(() => setPending(null));
  };
  return (
    <View style={styles.row}>
      <AppName connected={connected} note={available === false ? MAC_ONLY : allows}>
        <Switch
          value={pending ?? connected.account !== null}
          onValueChange={flip}
          disabled={pending !== null || available === false}
          trackColor={{ true: theme.tint }}
          accessibilityLabel={name}
        />
      </AppName>
    </View>
  );
}

/** An app's logo and name, with what is said of it under the name, and what acts on it at the end. */
function AppName({ connected, note, children }: { connected: Connected; note?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <Animated.View layout={MOVE} style={styles.app}>
      <BrandLogo logo={connected.logo} size={LOGO} />
      <View style={styles.about}>
        <Text style={[styles.name, { color: theme.ink }]}>{connected.name}</Text>
        {note ? <FadingText style={[styles.note, { color: theme.ink2 }]}>{note}</FadingText> : null}
      </View>
      {children}
    </Animated.View>
  );
}

/** A word that acts on an app or on one of its accounts. `spoken` names which for VoiceOver. */
function Action({ label, spoken, color, disabled = false, onPress }: { label: string; spoken: string; color?: string; disabled?: boolean; onPress: () => void }) {
  const theme = useTheme();
  const press = () => {
    haptics.select();
    onPress();
  };
  return (
    <Pressable onPress={press} disabled={disabled} accessibilityRole="button" accessibilityLabel={spoken} hitSlop={10} style={({ pressed }) => ({ opacity: pressed || disabled ? 0.6 : 1 })}>
      <FadingText style={[styles.action, { color: color ?? theme.tintInk }]}>{label}</FadingText>
    </Pressable>
  );
}

const LOGO = 28;
const GAP = 12;

const styles = StyleSheet.create({
  page: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 32 },
  failure: { fontSize: 15, lineHeight: 20, marginTop: 24, paddingHorizontal: 4 },
  row: { gap: 4, paddingHorizontal: 4, paddingVertical: 14 },
  add: { alignItems: "flex-start", paddingHorizontal: 4, paddingVertical: 14 },
  app: { flexDirection: "row", alignItems: "center", gap: GAP },
  account: { flexDirection: "row", alignItems: "center", gap: GAP, minHeight: 36, paddingLeft: LOGO + GAP },
  accountName: { flex: 1 },
  about: { flex: 1, gap: 3 },
  name: { fontSize: 16, lineHeight: 21 },
  note: { fontSize: 14, lineHeight: 19 },
  action: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
});
