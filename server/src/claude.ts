// Claude Code as a provider: the agent's turns run through the Claude Agent
// SDK, which starts the Claude Code the person installed. It is the only
// module that imports the SDK.

import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  createSdkMcpServer,
  query,
  tool,
  type ModelInfo,
  type Query,
  type SDKControlGetUsageResponse,
  type SDKControlInterruptResponse,
  type SDKMessage,
  type SDKRateLimitInfo,
  type SDKResultMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Servers } from "./connections.ts";
import { CONNECTIONS, PROVIDERS, type Connection, type Limit, type Question } from "./contract.ts";
import { environment, inFolder, program } from "./programs.ts";
import { REMOTE_TOOL_MS, runTool, short, toolQuestion, toolsFor, type Driver, type Prompt, type RunTurn } from "./runner.ts";

// Added to Claude Code's own prompt. An ask leads with a command's `description`, which Claude Code leaves the agent free to skip, and agents skip it unless told.
const DESCRIBE_COMMANDS =
  "With every Bash command, give `description`: one short line that says in plain words what the command does, such as \"Book the Friday repair slot\". The person may be asked to allow the command on their phone, and they read that line, not the command.";

// The longest a session stays open, after its replies are in, for background work the agent started.
const BACKGROUND_WAIT_MS = 30 * 60_000;
// The longest Claude Code is given to end a turn it was told to stop, before its process is ended for it.
const STOP_WAIT_MS = 10_000;
// The window Claude Code compacts a session to fit, in tokens. Its models hold a million, which costs too much to read anew.
const COMPACT_WINDOW = 350_000;
// How long Anthropic keeps what a session read, on a plan and on an API key. The first turn after that reads all the session holds anew, at the full price.
const KEPT_MS = { plan: 60 * 60_000, key: 5 * 60_000 };
// A session that holds less costs little to read anew, and compacting it would lose more than it saved.
const WORTH_COMPACTING = 200_000;

// Claude Code's names for the limits of a plan, and what it calls them in its own messages. Credit bought beyond the plan is no limit of the plan's, and has no name here.
const LIMITS: Record<string, string> = {
  five_hour: "5-hour limit",
  seven_day: "Weekly limit",
  seven_day_opus: "Opus limit",
  seven_day_sonnet: "Sonnet limit",
  seven_day_overage_included: "Fable limit",
};

const text = (words: string) => ({ content: [{ type: "text" as const, text: words }] });

/**
 * Where limits of the person's plan stand, from what Claude Code says of them
 * at `at`, as a turn runs: the part of each that is used and, in seconds,
 * when it resets. It names one limit, the one the turn is nearest or has
 * reached, and lists the plan's main limits in `unifiedWindows`, which the
 * SDK's types leave out. A limit that refuses the turn is all used.
 */
export function limitsIn(info: SDKRateLimitInfo, at: number): Limit[] {
  type Window = Pick<SDKRateLimitInfo, "status" | "utilization" | "resetsAt">;
  const windows: Record<string, Partial<Window>> = {
    ...(info.rateLimitType && { [info.rateLimitType]: info }),
    ...(info as { unifiedWindows?: Record<string, Partial<Window>> }).unifiedWindows,
  };
  return Object.entries(windows).flatMap(([window, { status, utilization, resetsAt }]) =>
    Object.hasOwn(LIMITS, window)
      ? [{ name: LIMITS[window], used: utilization ?? (status === "rejected" ? 1 : null), resets_at: resetsAt === undefined ? null : resetsAt * 1000, at }]
      : [],
  );
}

/**
 * Where limits of the person's plan stand, from Claude Code's answer when it
 * is asked at `at`: the part of each that is used, out of a hundred, and when
 * it resets. A limit one model has apart from the rest comes under the name
 * Anthropic gives the model, as "Fable" is. A login with no plan, as an API
 * key's is, has none.
 */
export function limitsAnswered({ rate_limits: plan }: Pick<SDKControlGetUsageResponse, "rate_limits">, at: number): Limit[] {
  if (!plan) return [];
  const windows = [
    ...(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"] as const).map((window) => ({ name: LIMITS[window], window: plan[window] })),
    ...(plan.model_scoped ?? []).map((window) => ({ name: `${window.display_name} limit`, window })),
  ];
  return windows.flatMap(({ name, window }) =>
    typeof window?.utilization === "number" ? [{ name, used: window.utilization / 100, resets_at: window.resets_at ? Date.parse(window.resets_at) : null, at }] : [],
  );
}

/** Where a message sent to Claude Code stands, such as `started` once Claude Code hands it to the model. The SDK's types leave this frame out. */
type Lifecycle = { type: "command_lifecycle"; command_uuid: string; state: string };

/** The messages a frame from Claude Code says it has read, by the ids they were sent with: the one a lifecycle frame says Claude Code started, or the ones a frame names. */
export const readIds = (message: SDKMessage): string[] => {
  const frame = message as SDKMessage | Lifecycle;
  if (frame.type === "command_lifecycle") return frame.state === "started" ? [frame.command_uuid] : [];
  return ("user_message_uuids" in frame && frame.user_message_uuids) || [];
};

/** Whether a result ends a turn that was stopped part way. It carries no reply. */
const stoppedPartWay = (result: SDKResultMessage) => result.terminal_reason === "aborted_streaming" || result.terminal_reason === "aborted_tools";

/** The tokens a result says its session has used so far: all its models read and wrote, the agent's subagents counted, and what they read again from the cache too. */
const tokensIn = (result: SDKResultMessage) =>
  Object.values(result.modelUsage).reduce((sum, used) => sum + used.inputTokens + used.outputTokens + used.cacheReadInputTokens + used.cacheCreationInputTokens, 0);

/**
 * A query whose `interrupt` also drops the messages queued behind the turn.
 * The option is the interrupt request's `cancel_queued`, which the SDK's own
 * type for the method leaves out.
 */
type Interruptible = { interrupt(options: { cancelQueued: true }): Promise<SDKControlInterruptResponse | undefined> };

/** Messages for Claude Code, handed over as they come, until `end`. */
function inbox() {
  const waiting: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  return {
    push(message: SDKUserMessage) {
      waiting.push(message);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *messages(): AsyncGenerator<SDKUserMessage> {
      for (;;) {
        while (waiting.length) yield waiting.shift()!;
        if (ended) return;
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
      }
    },
  };
}

/**
 * What a call to one of Claude Code's tools would do, in the parts the person
 * reads to say yes or no. A command leads with the agent's own account of it,
 * the `description` Claude Code lets an agent give with a command, and with
 * the command's first line when the agent gave none. A page leads with its
 * site, a file with its name, and a connection's tool with what it is called. `connection` is the
 * connection the tool comes from, when it comes from one: one in the person's Claude Code, or one
 * made in Sidebots whose maker serves its tools.
 */
export function question(toolName: string, input: Record<string, unknown>, connection: string | undefined, why: string | undefined): Question {
  const given = (name: string) => (typeof input[name] === "string" ? input[name] : "");
  // Claude Code's reason can carry a terminal's colour codes.
  const ask = (kind: Question["kind"], title: string, what: string, detail: string, facts: Question["facts"] = []): Question => ({
    kind,
    title,
    what,
    facts: facts.filter(([, value]) => value),
    detail,
    ...(why ? { why: stripVTControlCharacters(why) } : {}),
  });
  const path = given("file_path");
  const folder = dirname(path).replace(homedir(), "~");
  const where: [string, string] = ["In", path.includes("/") ? folder : ""];
  const lines = (mark: string, text: string) => text.split("\n").map((line) => `${mark} ${line}`).join("\n");
  const count = (text: string) => `${text.split("\n").length} ${text.includes("\n") ? "lines" : "line"}`;
  if (toolName === "Bash") {
    const command = given("command");
    return ask("command", "Run a command", given("description").trim() || short(command.split("\n")[0]), command);
  }
  if (toolName === "WebFetch") {
    const url = given("url");
    return ask("page", "Open a page", URL.parse(url)?.host || url, url, [["Looking for", short(given("prompt"))]]);
  }
  if (toolName === "Read") return ask("file", "Read a file", basename(path), path, [where]);
  if (toolName === "Write") return ask("file", "Write a file", basename(path), `${path}\n\n${given("content")}`, [where, ["Size", count(given("content"))]]);
  if (toolName === "Edit") {
    const [before, after] = [given("old_string"), given("new_string")];
    const title = input.replace_all === true ? "Change every match in a file" : "Change a file";
    return ask("file", title, basename(path), `${path}\n\n${lines("-", before)}\n${lines("+", after)}`, [where, ["Changes", count(before.length > after.length ? before : after)]]);
  }
  // A connection's tool is named mcp__<connection>__<tool>. A connection made in Sidebots goes by the name the apps show for it.
  const from = connection && (Object.hasOwn(CONNECTIONS, connection) ? CONNECTIONS[connection as Connection].name : connection);
  const { title, what, facts, detail } = toolQuestion(from, connection ? toolName.split("__").slice(2).join("__") : toolName, input);
  return ask("tool", title, what, detail, facts);
}

/** The tool servers of a person's connections, as Claude Code takes them. */
const remote = (servers: Servers) => Object.fromEntries(Object.entries(servers).map(([name, { url, token }]) => [name, { type: "http" as const, url, timeout: REMOTE_TOOL_MS, headers: { Authorization: `Bearer ${token}` } }]));

/**
 * Runs a turn through Claude Code. A message the person sends while the turn
 * runs goes into its session: Claude Code reads it at its next pause between
 * steps, and its reply answers both. One that arrives as the turn is finishing
 * gets a reply of its own in the same session. The session closes once every
 * message sent to it has its reply and no background work the agent started,
 * such as a long command, is still running. When such work finishes, Claude
 * Code wakes the agent by itself, and what it says then is a reply too. The
 * session waits for that work for half an hour at most.
 *
 * A turn that is stopped ends through Claude Code's own interrupt, which ends
 * the command it was running and writes into the session that the person
 * interrupted it. The session stays whole, so the next turn resumes it and
 * the agent knows it was stopped. A message that was sent into the turn and
 * not yet read is dropped from it unread, and one that comes after the stop
 * is left for the next turn.
 */
const runTurn: RunTurn = async (turn) => {
  const { prompt, followUps, seen, replied, ask, limits, compacted, cwd, sessionId, configDir, apiKey, model, effort, fast, keepSession, stop } = turn;
  const filterFresh = (fetched: Servers, before: Record<string, string> | null, after: Record<string, string> | null): Servers => {
    if (!after) return fetched;
    return Object.fromEntries(
      Object.entries(fetched).filter(([name]) => name in after && (before === null || (name in before && before[name] === after[name]))),
    );
  };
  const beforeStartAccounts = turn.allowedServers ? turn.allowedServers() : null;
  const [claudeCode, env, fetchedInitial] = [await program("claude"), await environment(), await turn.servers()];
  const afterStartAccounts = turn.allowedServers ? turn.allowedServers() : null;
  const initialServers = filterFresh(fetchedInitial, beforeStartAccounts, afterStartAccounts);
  let attachedServers = initialServers;
  let attachedAccounts = afterStartAccounts;
  let serverSync = Promise.resolve();
  // A turn that was stopped while a connection's token was asked for never starts.
  if (stop.signal.aborted) throw new Error("The turn was stopped before it started");
  const syncServers = () => {
    serverSync = serverSync.then(async () => {
      if (stop.signal.aborted) return;
      const before = turn.allowedServers ? turn.allowedServers() : null;
      const fetched = await turn.servers();
      const after = turn.allowedServers ? turn.allowedServers() : null;
      const freshNext = filterFresh(fetched, before, after);
      const dropped = after
        ? Object.keys(attachedServers).filter((name) => !(name in after) || (attachedAccounts !== null && after[name] !== attachedAccounts[name]))
        : [];
      const effectiveNext: Servers = after
        ? Object.fromEntries(
            Object.entries(attachedServers)
              .filter(([name]) => name in after && (attachedAccounts === null || after[name] === attachedAccounts[name]))
              .concat(Object.entries(freshNext)),
          )
        : freshNext;
      const effectiveDropped = after ? dropped : Object.keys(attachedServers).filter((name) => !(name in effectiveNext));
      const changed =
        effectiveDropped.length > 0 ||
        Object.keys(effectiveNext).length !== Object.keys(attachedServers).length ||
        Object.keys(effectiveNext).some((name) => effectiveNext[name]?.token !== attachedServers[name]?.token || effectiveNext[name]?.url !== attachedServers[name]?.url);
      if (!changed) return;
      attachedServers = effectiveNext;
      attachedAccounts = after;
      try {
        const result = await run.setMcpServers({ sidebots, ...remote(effectiveNext) });
        const removed = new Set(result?.removed ?? []);
        // Outside cloud sessions, setMcpServers does not disconnect HTTP servers passed at startup; abort if removal is unconfirmed.
        if (effectiveDropped.length > 0 && effectiveDropped.some((name) => !removed.has(name))) {
          stop.abort([]);
          end.abort();
        }
      } catch {
        if (effectiveDropped.length > 0) {
          stop.abort([]);
          end.abort();
        }
      }
    });
    return serverSync;
  };
  // A connection the agent's `connect` makes, to an app whose maker serves its tools, gives the agent those tools in the same turn. `setMcpServers` takes the place of every server the query had from here, Sidebots' own among them, so that one goes with the rest.
  const tools = toolsFor({
    ...turn,
    connect: async (app, options) => {
      const said = await turn.connect(app, options);
      await syncServers();
      return said;
    },
  });
  const sidebots = createSdkMcpServer({
    name: "sidebots",
    tools: tools.map((each) => tool(each.name, each.description, each.input, async (input, extra) => {
      const result = await runTool(turn, each, input, (extra as { signal?: AbortSignal } | undefined)?.signal ?? stop.signal);
      return { ...text(result.text), isError: !result.ok };
    })),
  });
  const input = inbox();
  // Sent to Claude Code and not yet answered.
  const unanswered = new Set<string>();
  let open = true;
  // The session the replies came from, once there is one, and the background work it has running.
  let session: string | null = null;
  let background = 0;
  let waitForBackground: ReturnType<typeof setTimeout> | null = null;
  const close = () => {
    if (waitForBackground) clearTimeout(waitForBackground);
    open = false;
    input.end();
  };
  // Closes the session when nothing is left for it to do, or waits for its background work.
  const settle = () => {
    if (!open || session === null || unanswered.size > 0) return;
    if (background === 0) close();
    else waitForBackground ??= setTimeout(close, BACKGROUND_WAIT_MS);
  };
  const send = ({ id, text: words }: Prompt) => {
    if (waitForBackground) clearTimeout(waitForBackground);
    waitForBackground = null;
    unanswered.add(id);
    input.push({ type: "user", message: { role: "user", content: words }, parent_tool_use_id: null, uuid: id as SDKUserMessage["uuid"], priority: "next" });
  };
  const takeFollowUps = () => {
    if (open) followUps?.take().forEach(send);
  };
  send(prompt);
  takeFollowUps();
  const stopListening = followUps?.onArrival(takeFollowUps);

  // Ends Claude Code's process, for a turn that was told to stop and hasn't.
  const end = new AbortController();
  let endLate: ReturnType<typeof setTimeout> | null = null;
  const run = query({
    prompt: input.messages(),
    options: {
      cwd,
      resume: sessionId ?? undefined,
      persistSession: keepSession,
      model,
      // A Claude Code agent's effort is one of Claude Code's own, since the API takes no other for it. Claude Code runs a model that hasn't that level at the highest it has.
      effort: effort as keyof typeof PROVIDERS.claude.efforts,
      abortController: end,
      pathToClaudeCodeExecutable: claudeCode,
      // Claude Code uses a key in its environment ahead of a login in the config folder.
      env: { ...inFolder("claude", configDir, env), ENABLE_CLAUDEAI_MCP_SERVERS: "false", ...(apiKey && { ANTHROPIC_API_KEY: apiKey }) },
      settingSources: ["user", "project"],
      // Claude Code's full prompt. Left out, the SDK gives a short one that says nothing of memory.
      systemPrompt: { type: "preset", preset: "claude_code", append: turn.instructions ? `${turn.instructions}\n\n${DESCRIBE_COMMANDS}` : DESCRIBE_COMMANDS },
      // Claude Code's own memory, kept in the agent's folder so it outlives
      // every session. It is on for a Sidebots agent even when its owner has
      // turned it off for their own Claude Code.
      // Fast mode is the agent's own too, whatever its owner's Claude Code has it at, and so is the window its session is compacted to fit.
      settings: { autoMemoryEnabled: true, autoMemoryDirectory: join(cwd, "memory"), disableClaudeAiConnectors: true, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0", ENABLE_CLAUDEAI_MCP_SERVERS: "false" }, fastMode: fast, autoCompactWindow: COMPACT_WINDOW },
      skills: "all",
      strictMcpConfig: true,
      mcpServers: { sidebots, ...remote(initialServers) },
      allowedTools: tools.filter((each) => each.checked !== "reads").map((each) => `mcp__sidebots__${each.name}`),
      permissionMode: "auto",
      disallowedTools: ["AskUserQuestion"],
      // Connection actions ask at execution, including when auto mode allows them.
      canUseTool: async (toolName, input, { signal, mcpServer, decisionReason }) => {
        if (mcpServer && Object.hasOwn(attachedServers, mcpServer.name)) return { behavior: "allow", updatedInput: input };
        if (tools.some((each) => each.checked === "acts" && toolName === `mcp__sidebots__${each.name}`)) return { behavior: "allow", updatedInput: input };
        const answer = toolName.startsWith("mcp__sidebots__")
          ? await turn.askTool(toolName.slice("mcp__sidebots__".length), input, signal, decisionReason && stripVTControlCharacters(decisionReason))
          : await ask(question(toolName, input, mcpServer && (attachedServers[mcpServer.name]?.name ?? mcpServer.name), decisionReason), signal);
        return answer.allowed ? { behavior: "allow", updatedInput: answer.updatedInput ?? input } : { behavior: "deny", message: answer.words };
      },
    },
  });
  const onStop = () => {
    open = false;
    endLate = setTimeout(() => end.abort(), STOP_WAIT_MS);
    void (run as Interruptible)
      .interrupt({ cancelQueued: true })
      .then((interrupted) => {
        // With no message left that Claude Code read and hasn't answered, there is no turn to end, and Claude Code would wait on for one.
        const dropped = new Set(interrupted?.cancelled);
        if ([...unanswered].every((id) => dropped.has(id))) end.abort();
      })
      .catch(() => undefined)
      .finally(close);
  };
  stop.signal.addEventListener("abort", onStop);
  const stopServers = turn.onServersChanged?.(() => void syncServers());
  void syncServers();
  let contextTokens = 0;
  let cost = 0;
  let tokens = 0;
  try {
    for await (const message of run) {
      const read = readIds(message).filter((id) => unanswered.has(id));
      if (read.length) seen(read);
      if (message.type === "assistant" && message.parent_tool_use_id === null) {
        // Each of the agent's own steps reports everything the model read for it, which is the session so far.
        const usage = message.message.usage;
        contextTokens = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + usage.output_tokens;
      }
      if (message.type === "system" && message.subtype === "background_tasks_changed") {
        background = message.tasks.filter((task) => !task.ambient).length;
        settle();
      }
      if (message.type === "rate_limit_event") limits(limitsIn(message.rate_limit_info, Date.now()));
      if (message.type === "system" && message.subtype === "compact_boundary") compacted();
      if (message.type !== "result") continue;
      if (stoppedPartWay(message)) {
        session = message.session_id;
        cost = message.total_cost_usd;
        tokens = tokensIn(message);
        continue;
      }
      if (message.subtype !== "success") throw new Error(message.errors.join("; ") || message.subtype);
      if (message.is_error) throw new Error(message.result || "Claude Code returned an error");
      // A result names the messages it answers. One for finished background work names none.
      read.forEach((id) => unanswered.delete(id));
      replied(message.result, read);
      session = message.session_id;
      // Each result carries what the session has cost and used so far, the turns before this one included.
      cost = message.total_cost_usd;
      tokens = tokensIn(message);
      settle();
    }
  } catch (error) {
    // Claude Code exits with an error after a turn it was told to stop.
    if (!stop.signal.aborted) throw error;
  } finally {
    if (waitForBackground) clearTimeout(waitForBackground);
    if (endLate) clearTimeout(endLate);
    stop.signal.removeEventListener("abort", onStop);
    open = false;
    stopServers?.();
    stopListening?.();
    input.end();
  }
  if (session !== null && (unanswered.size === 0 || stop.signal.aborted)) return { sessionId: session, contextTokens, cost, tokens };
  throw new Error("Claude Code stopped without a reply");
};

/**
 * Why a turn failed, in words for the person on their phone. Claude Code's
 * words for the common causes are instructions for its own terminal, such as
 * "Not logged in · Please run /login", so those say what to do on the computer
 * instead. Anything else keeps Claude Code's words.
 */
function failure(words: string): string {
  if (/invalid api key|invalid x-api-key/i.test(words)) return "Anthropic refused your API key. Save a new one on your computer.";
  if (/not logged in|please run \/login|sign in again/i.test(words)) return "Claude Code on your computer is signed out. Sign in to it there.";
  if (/you've (?:hit|reached) your|usage limit/i.test(words)) {
    const resets = /resets ([^·\n]+)/.exec(words)?.[1].trim();
    return `Your Claude usage limit is reached. ${resets ? `It resets at ${resets}.` : "Try again once it resets."}`;
  }
  return words;
}

/**
 * Claude Code keeps a folder's sessions in its config folder, under
 * `projects`, in a folder named after the path with every other character
 * turned into a dash.
 */
function forget(cwd: string, configDir: string): void {
  rmSync(join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-")), { recursive: true, force: true });
}

export function modelsIn(models: ModelInfo[]) {
  return models.flatMap(({ value, displayName, supportsFastMode }) => {
    if (!value?.trim() || value === "default") return [];
    const fast = supportsFastMode ?? PROVIDERS.claude.fast.some((id) => id === value);
    return [{ id: value, name: displayName?.trim() || value, fast }];
  });
}

async function inspect<T>(configDir: string, apiKey: string | undefined, giveUp: AbortSignal, read: (run: Query) => Promise<T>): Promise<T> {
  const [claudeCode, env] = [await program("claude"), await environment()];
  giveUp.throwIfAborted();
  const input = inbox();
  const end = new AbortController();
  giveUp.addEventListener("abort", () => end.abort());
  const run = query({
    prompt: input.messages(),
    options: { abortController: end, pathToClaudeCodeExecutable: claudeCode, env: { ...inFolder("claude", configDir, env), ...(apiKey && { ANTHROPIC_API_KEY: apiKey }) }, settingSources: [], persistSession: false },
  });
  try {
    return await read(run);
  } finally {
    input.end();
    end.abort();
  }
}

const modelsNow: Driver["models"] = (configDir, apiKey, giveUp) => inspect(configDir, apiKey, giveUp, async (run) => modelsIn(await run.supportedModels()));

const limitsNow: Driver["limits"] = (configDir, giveUp) => inspect(configDir, undefined, giveUp, async (run) =>
  limitsAnswered(await run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), Date.now()),
);

/** Claude Code's own command compacts a large session that has sat until Anthropic keeps nothing of it, so the turn after reads the summary. */
const compactFirst: Driver["compactFirst"] = ({ held, idleMs, onKey }) => (held >= WORTH_COMPACTING && idleMs >= (onKey ? KEPT_MS.key : KEPT_MS.plan) ? "/compact" : null);

export const claude: Driver = { runTurn, failure, forget, models: modelsNow, limits: limitsNow, compactFirst };
