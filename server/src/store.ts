// The store owns the database and the agent folders. Nothing else touches
// SQLite or ~/.sidebots.

import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { COLOR, PAGE, PROVIDERS, RUN, USAGE_DAYS, WORK_LISTED, betweenAgents, nextRun, plainText, readableColor, selectionOf, startsOnEvent } from "./contract.ts";
import type { About, Agent, AgentWithLatest, Ask, Avatar, Commitment, CommitmentInput, CommitmentOwner, CommitmentPatch, CommitmentStatus, ConnectionId, Day, Diagnostics, Fact, FactCategory, Found, Job, JobFields, Limit, Memory, Message, Plan, Provider, PushToken, Question, Schedule, SearchAll, Selection, Sender, ServerId, Skill, Status, Switched, TurnKind, Usage, Used, WebhookKey } from "./contract.ts";
import { secretFile, type Key } from "./secrets.ts";

export type Person = { id: string; name: string };
/** How a person's agents sign in to a provider: the provider's config folder of the person's own, which holds their login, rules, skills and sessions. */
export type Account = { person_id: string; provider: Provider; config_dir: string };
/** What a paired device is: a phone, or the desktop app on the computer the server runs on. */
export type DeviceKind = "phone" | "desktop";
/** A device that has paired with this server, and the person whose agents it reaches. */
export type Device = { id: string; person_id: string; name: string; kind: DeviceKind; paired_at: number; remote?: true };
type DeviceRow = Omit<Device, "remote"> & { remote: number };
const toDevice = ({ remote, ...device }: DeviceRow): Device => remote ? { ...device, remote: true } : device;
/** Where Apple delivers a phone's notifications, and the key, in base64, that only that phone can read them with. */
export type PushTarget = PushToken & { notificationKey: string };
/** What Sidebots keeps of a connection a person made: the account they signed in to the app with, and the token the app gave for acting as them from then on. */
export type Kept = {
  account: string;
  identity?: string;
  token: string;
  client?: string;
  grant?: string;
  problem?: string;
  /** Where the token is renewed and what it is for, for a server the person added. */
  auth?: { token: string; resource: string };
  /** There when the app gave no token that outlasts the one it is asked with: `token` is that one, good until this time, or until the app refuses it when null. */
  expires?: number | null;
};
/** A tool server a person added: what they call it, its address, and whether it is open to anyone, with no sign-in. */
export type McpServer = { id: ServerId; name: string; url: string; open: boolean; registration?: { issuer: string; client: string } };
/** A file as it arrives with a message. */
export type Upload = { name: string; bytes: Uint8Array };
/** What a message can carry besides its text: files, the message it answers, the job that sent it, when it is an ask, where the ask stands and what it asks, the other agent when it is between two, and the change it tells of when it is a notice of one. */
export type Extras = { id?: string; google?: ReadonlySet<string>; sendId?: string; requestId?: string; files?: Upload[]; replyTo?: string; jobId?: string; interim?: boolean; ask?: Ask; question?: Question; peerId?: string; switched?: Switched };
/** What the person can change about an agent. */
export type AgentChanges = Partial<Pick<Agent, "name" | "avatar_id" | "provider" | "model" | "effort" | "fast" | "muted" | "hidden" | "color" | "allowed_connections" | "approval_mode" | "approvals">>;
/**
 * What the store tells its listeners about: a message that was added, changed
 * status or had its ask closed, with the agents whose chats it is in, or an
 * agent that was added or changed, each as the chat list now shows it, or an
 * agent that was deleted, or how a person signs in to a provider, as a
 * provider just said.
 */
export type Change =
  | { message: Message; agents: AgentWithLatest[]; pinOnly?: true }
  | { agent: AgentWithLatest; deleted: false }
  | { agent: Agent; deleted: true }
  | { person_id: string; plan: Plan }
  | { person_id: string; connections: true; removedSources?: string[] }
  | { person_id: string; shared_memory: string }
  | { person_id: string; agentId: string; instructions: string }
  | { person_id: string; job: Job }
  | { person_id: string; removedJob: string; agentId: string }
  | { person_id: string; commitments: true }
  | { person_id: string; facts: true };
/** How this server is known to the relay: its signing key, and the id, the address phones reach it at and the token its tunnel runs with, which the relay gives it once it has registered. */
export type Machine = { privateKey: string; id?: string; address?: string; tunnelToken?: string };
/**
 * How much this server is used, which it tells the relay as it registers: how
 * many agents and paired phones it has, and how many turns its agents ran on
 * each of the last days, by provider and kind of turn. It names nobody and
 * holds nothing anyone said.
 */
type Counts = { agents: number; phones: number; turns: { day: string; provider: Provider; kind: TurnKind; turns: number }[] };

// The app's blue, for an avatar with no colour of its own and no design to take one from.
const DEFAULT_COLOR = "#1F5FD6";

// What a job is, which the table of jobs is made with, from the start or as it changed.
const JOB_COLUMNS = `
  id          text primary key,
  agent_id    text not null references agents(id),
  title       text not null,
  what        text not null,
  schedule    text not null,
  enabled     integer not null default 1,
  next_at     integer,
  last_run_at integer,
  last_run_status text not null default 'never' check (last_run_status in ('never', 'running', 'succeeded', 'failed')),
  last_run_error text,
  run_count   integer not null default 0,
  created_at  integer not null`;

const REFRESH_CODEX_TOOLS = "insert into messages (id, agent_id, sender, body, status, created_at) select lower(hex(randomblob(16))), id, 'sidebots', 'Fresh start', 'queued', cast(unixepoch('subsec') * 1000 as integer) from agents where provider = 'codex' and coalesce(json_extract(ran_on, '$.provider'), provider) = 'codex' and session_id is not null and not exists (select 1 from messages where agent_id = agents.id and sender = 'sidebots' and status in ('queued', 'running'))";

/**
 * The changes made to the tables since the first published version, in order.
 * A database records how many it has had in \`user_version\`. One made from
 * SCHEMA, which has every change in it, starts with all of them. A change to
 * a table that SCHEMA brought in after the first published version names the
 * table: a database that only now gets the table from SCHEMA has the change
 * in it, and skips it. A database that a newer Sidebots has changed keeps the
 * newer count when this one opens it, so the newer one doesn't make its
 * changes a second time.
 */

const TABLE_CHANGES: (string | { table: string; column?: string; change: string })[] = [
  "alter table devices add column app text",
  "alter table agents add column color text",
  "insert into accounts (person_id, provider, config_dir) select id, 'claude', claude_config_dir from people",
  "alter table people drop column claude_config_dir",
  "alter table agents add column provider text not null default 'claude'",
  "alter table messages add column ask text check (ask in ('waiting', 'allowed', 'refused', 'unanswered'))",
  "alter table messages add column question text",
  "alter table messages add column peer_id text references agents(id)",
  { table: "usage", change: "alter table usage add column tokens integer not null default 0" },
  { table: "usage", change: "alter table usage add column session_tokens integer" },
  // A Codex session keeps the tools it started with, so each one from before the connections' tools gets a fresh start.
  "insert into messages (id, agent_id, sender, body, status, created_at) select lower(hex(randomblob(16))), id, 'sidebots', 'Fresh start', 'queued', cast(unixepoch('subsec') * 1000 as integer) from agents where provider = 'codex' and session_id is not null",
  "alter table devices add column kind text not null default 'phone' check (kind in ('phone', 'desktop'))",
  // A Codex session from before `calendar_event` and `calendar_list`, and before the calendar's tools took the calendar an event is on, gets a fresh start too, unless one waits for it already.
  "insert into messages (id, agent_id, sender, body, status, created_at) select lower(hex(randomblob(16))), id, 'sidebots', 'Fresh start', 'queued', cast(unixepoch('subsec') * 1000 as integer) from agents where provider = 'codex' and session_id is not null and not exists (select 1 from messages where agent_id = agents.id and sender = 'sidebots' and status in ('queued', 'running'))",
  "alter table agents add column fast integer not null default 0",
  "alter table agents add column ran_on text",
  "alter table messages add column switched text",
  // An agent in the middle of a session ran its last turn on what it answers with now.
  "update agents set ran_on = json_object('provider', provider, 'model', model, 'effort', effort, 'fast', json('false')) where session_id is not null",
  "alter table agents add column chat_changes integer not null default 0",
  // What an agent's jobs sent before its chat's latest reply, that reply's session was told of as its turn began.
  "update messages set seen_at = created_at where job_id is not null and seen_at is null and rowid < coalesce((select max(said.rowid) from messages said where said.agent_id = messages.agent_id and said.sender = 'agent' and said.job_id is null and (said.peer_id is null or said.ask is not null)), 0)",
  // The brief a person's first agent starts with offers the work it finds with \`suggest\`. A brief the agent has since written in its own words stays as it is.
  `update jobs set what = replace(what, 'then the rest in a few short lines. When you have tools', 'then the rest in a few short lines. When something in it is work you could do for them, offer it with \`suggest\`. When you have tools') where what like 'Brief % on their day. Read today''s calendar, the mail that has come since your last brief and needs an answer from them, and what is due in Notion, from whichever of those you have tools for. Lead with the one or two things that most need them today, then the rest in a few short lines. When you have tools for none of them, tell % once that saying "connect my calendar" or "connect my Gmail" gives you their day to brief them on, note in your memory that you told them, and stay silent on later runs until you have one.'`,
  // A Codex session from before \`suggest\` gets a fresh start too, unless one waits for it already. A session on its way to another provider is replaced as it hands over.
  REFRESH_CODEX_TOOLS,
  { table: "usage", change: "alter table usage add column session_held integer" },
  // A job has a title, can be paused, keeps how its last run went, and stays once it has run its one time, with no next run. Each job is named for what it is for: the brief a person's first agent starts with as "Morning brief", any other by the first sentence of what it does, or "Job" when it has none.
  `create table jobs_next (${JOB_COLUMNS});
insert into jobs_next (id, agent_id, title, what, schedule, next_at, created_at)
  select id, agent_id, iif(what like 'Brief % on their day.%', 'Morning brief', iif(first = '', 'Job', iif(length(first) > 60, rtrim(substr(first, 1, 59)) || '…', first))), what, schedule, next_at, created_at
  from (select *, trim(substr(replace(what, char(10), ' '), 1, instr(replace(what, char(10), ' ') || '.', '.') - 1)) as first from jobs);
drop table jobs;
alter table jobs_next rename to jobs;`,
  // A Codex session from before jobs had titles, could be paused and run now gets a fresh start too, for the tools that do it, unless one waits for it already.
  REFRESH_CODEX_TOOLS,
  `alter table jobs add column gmail_query text;
alter table jobs add column gmail_check text;
alter table jobs add column gmail_error text;
update jobs set next_at = null where last_run_status = 'running' and next_at <= last_run_at;`,
  "alter table messages add column send_id text",
  "alter table jobs add column scheduled_runs integer not null default 0",
  REFRESH_CODEX_TOOLS,
  "alter table messages add column request_id text",
  `alter table jobs add column meeting_minutes integer;
alter table jobs rename column gmail_check to last_check;
alter table jobs rename column gmail_error to check_error;`,
  REFRESH_CODEX_TOOLS,
  // Existing unmodified morning brief jobs now check connected apps rather than assuming tool presence.
  `update jobs set what = replace(replace(what, 'from whichever of those you have tools for.', 'from whichever of those are connected.'), 'When you have tools for none of them,', 'When none of them are connected,') where what like 'Brief % on their day. Read today''s calendar, the mail that has come since your last brief and needs an answer from them, and what is due in Notion, from whichever of those you have tools for.%'`,
  REFRESH_CODEX_TOOLS,
  { table: "agents", column: "allowed_connections", change: "alter table agents add column allowed_connections text" },
  REFRESH_CODEX_TOOLS,
  { table: "messages", column: "pinned", change: "alter table messages add column pinned integer not null default 0" },
  REFRESH_CODEX_TOOLS,
  { table: "jobs", column: "meeting_ended_minutes", change: "alter table jobs add column meeting_ended_minutes integer" },
  { table: "jobs", column: "unanswered_days", change: "alter table jobs add column unanswered_days integer" },
  { table: "pairings", column: "local", change: "alter table pairings add column local integer not null default 0" },
  { table: "devices", column: "remote", change: "alter table devices add column remote integer not null default 0" },
  { table: "jobs", column: "webhook_hash", change: "alter table jobs add column webhook_hash text" },
  REFRESH_CODEX_TOOLS,
  REFRESH_CODEX_TOOLS,
  { table: "messages", column: "google_sources", change: "alter table messages add column google_sources text" },
  REFRESH_CODEX_TOOLS,
  { table: "agents", column: "approval_mode", change: "alter table agents add column approval_mode text not null default 'auto'" },
  { table: "agents", column: "approvals", change: "alter table agents add column approvals text not null default '[]'" },
  REFRESH_CODEX_TOOLS,
];

const SCHEMA = `
create table if not exists people (
  id          text primary key,
  name        text not null unique
);
create table if not exists accounts (
  person_id   text not null references people(id),
  provider    text not null,
  config_dir  text not null,
  primary key (person_id, provider)
);
create table if not exists agents (
  id          text primary key,
  person_id   text not null references people(id),
  name        text not null,
  avatar_id   text not null,
  provider    text not null default 'claude',
  model       text not null default 'opus',
  effort      text not null default 'medium',
  fast        integer not null default 0,
  ran_on      text,
  muted       integer not null default 0,
  hidden      integer not null default 0,
  color       text,
  allowed_connections text,
  approval_mode text not null default 'auto',
  approvals text not null default '[]',
  session_id  text,
  read_at     integer not null default 0,
  chat_changes integer not null default 0,
  created_at  integer not null
);
create table if not exists messages (
  id          text primary key,
  agent_id    text not null references agents(id),
  sender      text not null check (sender in ('person', 'agent', 'sidebots')),
  body        text not null,
  attachments text not null default '[]',
  status      text not null check (status in ('queued', 'running', 'done', 'failed')),
  seen_at     integer,
  reply_to    text,
  job_id      text,
  interim     integer not null default 0,
  ask         text check (ask in ('waiting', 'allowed', 'refused', 'unanswered')),
  question    text,
  peer_id     text references agents(id),
  switched    text,
  send_id     text,
  request_id  text,
  google_sources text,
  pinned      integer not null default 0,
  created_at  integer not null
);
create table if not exists google_files (
  agent_id text not null references agents(id) on delete cascade,
  path text not null,
  stamp text not null,
  sources text not null,
  primary key (agent_id, path)
);
create virtual table if not exists messages_fts using fts5(body, attachments, content='messages', content_rowid='rowid', tokenize='unicode61');
create table if not exists commitments (
  id                text primary key,
  person_id         text not null references people(id),
  agent_id          text references agents(id),
  title             text not null,
  owner             text not null default 'me' check (owner in ('me', 'other')),
  counterparty      text,
  due_at            integer,
  status            text not null default 'open' check (status in ('open', 'done', 'snoozed')),
  snoozed_until     integer,
  notes             text,
  source_message_id text,
  created_at        integer not null,
  updated_at        integer not null
);
create table if not exists facts (
  id              text primary key,
  person_id       text not null references people(id),
  category        text not null default 'other' check (category in ('preference', 'person', 'project', 'routine', 'other')),
  key             text not null,
  value           text not null,
  source_agent_id text references agents(id),
  updated_at      integer not null
);
create table if not exists jobs (${JOB_COLUMNS}, gmail_query text, meeting_minutes integer, last_check text, check_error text, scheduled_runs integer not null default 0, meeting_ended_minutes integer, unanswered_days integer, webhook_hash text);
create table if not exists job_events (
  id      integer primary key,
  job_id  text not null,
  key     text not null,
  body    text not null,
  size    integer not null,
  state   text not null check (state in ('waiting', 'taken', 'failed', 'done')),
  at      integer not null
);
create table if not exists devices (
  id          text primary key,
  person_id   text not null references people(id),
  name        text not null,
  key_hash    text not null unique,
  notification_key text not null,
  push_token  text,
  environment text check (environment in ('sandbox', 'production')),
  app         text,
  kind        text not null default 'phone' check (kind in ('phone', 'desktop')),
  remote      integer not null default 0,
  paired_at   integer not null
);
create table if not exists pairings (
  code_hash  text primary key,
  local      integer not null default 0,
  person_id  text not null references people(id),
  expires_at integer not null
);
create table if not exists usage (
  agent_id     text not null references agents(id),
  kind         text not null check (kind in ('reply', 'job', 'memory')),
  cost         real not null,
  session_id   text not null,
  session_cost real not null,
  at           integer not null,
  tokens       integer not null default 0,
  session_tokens integer,
  session_held integer
);
create table if not exists limits (
  person_id  text not null references people(id),
  provider   text not null,
  name       text not null,
  used       real,
  resets_at  integer,
  at         integer not null,
  primary key (person_id, provider, name)
);
create table if not exists activities (
  device_id   text not null references devices(id) on delete cascade,
  agent_id    text not null references agents(id) on delete cascade,
  token       text not null,
  environment text not null check (environment in ('sandbox', 'production')),
  app         text,
  primary key (device_id, agent_id)
);
create table if not exists settings (
  name   text primary key,
  value  text not null
);
`;

/**
 * The indexes, made once the tables have every change, since one may be on a
 * column a change brought in. Each serves queries that run with every message
 * or every look at a chat, which without it read every message there is.
 */
const INDEXES = `
-- An agent's own messages in the order they came: the latest, a page of its chat, what was said before a turn.
create index if not exists messages_agent on messages (agent_id);
create index if not exists messages_progress on messages (request_id) where interim = 1 and ask is null;
create index if not exists messages_decision on messages (agent_id) where ask = 'waiting' and interim = 0;
create index if not exists messages_failure on messages (agent_id, created_at) where sender = 'sidebots' and status = 'failed';
create index if not exists messages_result on messages (agent_id) where sender = 'agent' and peer_id is null and ask is null and interim = 0 and status = 'done';
create index if not exists jobs_agent on jobs (agent_id);
create index if not exists jobs_running on jobs (agent_id) where last_run_status = 'running';
create index if not exists jobs_next on jobs (agent_id, next_at) where enabled = 1 and next_at is not null;
create index if not exists jobs_due on jobs (next_at, agent_id) where enabled = 1 and next_at is not null;
create index if not exists jobs_failed on jobs (agent_id, last_run_at) where enabled = 1 and (last_run_status = 'failed' or check_error is not null);
create index if not exists job_events_key on job_events (job_id, key);
create index if not exists job_events_open on job_events (job_id, state) where state != 'done';
create unique index if not exists messages_send on messages (agent_id, send_id) where send_id is not null;
-- An agent's messages by when they came: the ones since the person last read its chat.
create index if not exists messages_agent_created on messages (agent_id, created_at);
-- What other agents sent an agent, which is in its chat too. Most messages name no other agent, and it leaves them out.
create index if not exists messages_peer on messages (peer_id) where peer_id is not null;
-- The few messages whose turn hasn't ended: what waits on an agent, and whether it works.
create index if not exists messages_unfinished on messages (status) where status = 'queued' or status = 'running';
-- The few messages an agent's own runs sent that its chat's session hasn't been told of.
create index if not exists messages_untold on messages (agent_id) where job_id is not null and seen_at is null;
create index if not exists messages_pinned on messages (agent_id) where pinned = 1;
create index if not exists commitments_person on commitments (person_id, status, due_at);
create unique index if not exists facts_person_key on facts (person_id, category, lower(key));
`;

/**
 * What keeps each agent's count of the changes to its chat, made once the
 * tables have every change. A message that is added, changed or removed
 * counts once for its agent, and once for the other agent when it is between
 * two, whose chat it is in too. The database does the counting, so nothing
 * changes a message without moving the count of each chat it is in.
 */
const TRIGGERS = `
create trigger if not exists messages_added after insert on messages begin
  update agents set chat_changes = chat_changes + 1 where id in (new.agent_id, new.peer_id);
end;
create trigger if not exists messages_changed after update on messages begin
  update agents set chat_changes = chat_changes + 1 where id in (new.agent_id, new.peer_id, old.peer_id);
end;
create trigger if not exists messages_removed after delete on messages begin
  update agents set chat_changes = chat_changes + 1 where id in (old.agent_id, old.peer_id);
end;
create trigger if not exists messages_fts_ai after insert on messages begin
  insert into messages_fts(rowid, body, attachments) values (new.rowid, new.body, new.attachments);
end;
create trigger if not exists messages_fts_ad after delete on messages begin
  insert into messages_fts(messages_fts, rowid, body, attachments) values ('delete', old.rowid, old.body, old.attachments);
end;
create trigger if not exists messages_fts_au after update of body, attachments on messages begin
  insert into messages_fts(messages_fts, rowid, body, attachments) values ('delete', old.rowid, old.body, old.attachments);
  insert into messages_fts(rowid, body, attachments) values (new.rowid, new.body, new.attachments);
end;
`;

const SEARCH_LIMIT = 20;
const FOUND = `select messages.id, messages.agent_id, agents.name as agent, messages.sender,
                  trim(messages.body || coalesce(char(10) || (select group_concat(substr(value, instr(value, '-') + 1), ', ') from json_each(messages.attachments)), ''), char(10)) as body, messages.created_at`;
const AVATAR_ID = /^[a-z0-9-]+$/;
// A stored attachment's file name: no folders, and never a dot first.
const ATTACHMENT_NAME = /^[\w-][\w.-]*$/;
// How long a pairing code works, unless whoever makes it says.
const PAIRING_MS = 10 * 60_000;

/** A pairing code or a device key: 32 random bytes, as text that fits in a link. */
const secret = () => randomBytes(32).toString("base64url");
/** What the database keeps of a secret, so that nobody who reads the database can use it. */
const hashOf = (value: string) => createHash("sha256").update(value).digest("hex");
export const googleSource = (person: string, app: ConnectionId, account: string) => hashOf(JSON.stringify([person, app, account.trim().toLowerCase()]));

// Which messages a query means, as conditions on a row. `?1` is an agent's id.
// A message between the agent and the person, or an ask, which is the person's to answer whoever it was raised for.
const WITH_PERSON = "(peer_id is null or ask is not null)";
// A message one agent sent another that asks something, as apart from one that answers.
const ASKED = "peer_id is not null and ask is null and reply_to is null";
// What is in an agent's chat: its own messages, and what another agent said to it or asked the person while working for it.
const IN_CHAT = "(agent_id = ?1 or peer_id = ?1)";
/**
 * The same for a page of the chat: the newest `limit` of its messages that
 * `where` leaves, or the oldest. The agent's own messages and the ones that
 * name it as the other agent are each read in order from their own index and
 * merged, so a page costs what it holds however long the chat is. Asked as
 * one condition, SQLite gathers the whole chat and sorts it.
 */
const pageOfChat = (where: string, limit: string, end: "newest" | "oldest" = "newest") =>
  `rowid in (select rowid from messages where agent_id = ?1 and ${where} union select rowid from messages where peer_id = ?1 and ${where} order by 1 ${end === "newest" ? "desc" : "asc"} limit ${limit})`;
// What waits on an agent's turn in its chat: the messages in its chat that aren't for another agent, and other agents' messages to it. An ask waits on the person, and a suggestion they started runs beside the chat.
const FOR_AGENT = "(ask is null and ((agent_id = ?1 and peer_id is null) or peer_id = ?1))";
// A suggestion, as the contract's \`isSuggestion\` tells one: an ask that came quietly, with the reply it was offered with. An ask a turn waits on never comes quietly, so only a suggestion is both.
const SUGGESTION = "(interim = 1 and ask is not null)";
// A message whose turn hasn't ended: it waits to be read, or the agent works on it. It is worded as `messages_unfinished` is, which is how SQLite knows the index holds every such message.
const UNFINISHED = "(status = 'queued' or status = 'running')";

// A message's columns, with its row's place in the table as the order it came in.
const MESSAGE = 'rowid as "order", *';
// What an agent's own runs sent the person that its chat's session hasn't been told of, among the agent's messages. `?1` is the agent's id. It is worded as `messages_untold` is, which is how SQLite knows the index holds every such message.
const UNTOLD = `agent_id = ?1 and (job_id is not null and seen_at is null) and ${WITH_PERSON}`;
// The place a new message takes: above every message there is, and above every one there has been. Left to itself SQLite gives a new row the place after the last one there is, which a deleted agent's message had when its messages were the last.
const NEXT_ORDER = "(select max((select coalesce(max(rowid), 0) from messages), coalesce((select cast(value as integer) from settings where name = 'order'), 0)) + 1)";
/** A message as SQLite holds it, with its attachments, its question and its change as JSON text and yes and no as 1 and 0. */
type Row = Omit<Message, "google" | "attachments" | "interim" | "question" | "switched" | "pinned"> & { google_sources: string | null; send_id: string | null; request_id: string | null; attachments: string; interim: number; question: string | null; switched: string | null; pinned: number };
const toMessage = ({ send_id: _sendId, request_id: _requestId, google_sources, pinned, ...row }: Row): Message => ({
  ...row,
  ...(google_sources && { google: true as const }),
  attachments: JSON.parse(row.attachments) as string[],
  interim: row.interim === 1,
  question: row.question === null ? null : (JSON.parse(row.question) as Question),
  switched: row.switched === null ? null : (JSON.parse(row.switched) as Switched),
  pinned: pinned === 1,
});
/** An agent as SQLite holds it, with yes and no as 1 and 0 and what it last answered with as JSON text. */
type AgentRow = Omit<Agent, "fast" | "muted" | "hidden" | "ran_on" | "allowed_connections" | "approvals"> & { approvals: string; fast: number; muted: number; hidden: number; ran_on: string | null; allowed_connections: string | null };
const toAgent = (row: AgentRow): Agent => ({
  ...row,
  fast: row.fast === 1,
  muted: row.muted === 1,
  hidden: row.hidden === 1,
  ran_on: row.ran_on === null ? null : (JSON.parse(row.ran_on) as Selection),
  approvals: JSON.parse(row.approvals),
  allowed_connections: row.allowed_connections === null ? null : (JSON.parse(row.allowed_connections) as ConnectionId[]),
});
export const jobRunId = (job: Job) => `${job.id}/${job.run_count}`;

export function nextScheduledRun(job: Job, now: number, checkedAt = job.next_at): number | null {
  if (!job.meeting_minutes || job.schedule.type !== "every") return nextRun(job.schedule, now, job.scheduled_runs);
  const due = checkedAt ?? job.last_run_at ?? now;
  return Math.max(now, due + job.schedule.minutes * 60_000);
}
/**
 * What a job's last check for its condition found: the account it looked as,
 * when, and the ids of the mail that matched or of the meetings about to
 * start. For mail with no answer and meetings that ended, `at` is the time up
 * to which every one sent or ended has been looked at. For a folder, it says
 * that the files already there have been noted.
 */
export type ConditionCheck = { disconnected?: string; account: string; at?: number; ids: string[] };
/** Where the server answers on this computer. */
export const PORT = Number(process.env.PORT ?? 4317);
/** Something that arrived for a job: a file in its folder, by name, or the body of a call to its webhook. Its `key` tells a repeat of it. */
export type JobEvent = { key: string; body: string; size: number };
/** One of those that waits for a run, with when it came, or that a failed run was given. */
export type OpenEvent = JobEvent & { id: number; at: number; state: "waiting" | "failed" };
type JobRow = Omit<Job, "schedule" | "enabled" | "waiting" | "webhook_url"> & { schedule: string; enabled: number; last_check: string | null; check_error: string | null; webhook_hash: string | null };
// What makes a job with something waiting for it due: when the first of it came.
const ARRIVED = "(select min(at) from job_events where job_id = jobs.id and state = 'waiting')";
// The most calls that wait for a job at once, and the most of a failed run's that are kept for Run now.
const EVENTS_KEPT = 100;
// How long a repeat of a call is known by the name its sender gave the delivery, and by its body alone, which a sender may well mean to send again.
const DELIVERY_MS = 7 * 24 * 60 * 60_000;
const SAME_BODY_MS = 10 * 60_000;

/** A file that starts with fields between `---` lines, as a memory and a skill do: one of its fields by name, empty when it has none, and what comes after them. A field whose words start on the next lines, as after `>`, is read as one line. */
function withFields(text: string): { field: (name: string) => string; body: string } {
  const [, head = "", body = text] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text) ?? [];
  const field = (name: string) => {
    const [, said = "", below = ""] = new RegExp(`^${name}:[ \\t]*(.*)((?:\\r?\\n[ \\t]+.*)*)`, "m").exec(head) ?? [];
    return `${said.replace(/^[>|][+-]?\s*$/, "")} ${below}`.replace(/\s+/g, " ").trim().replace(/^(["'])(.*)\1$/, "$2");
  };
  return { field, body: body.trim() };
}

/** A memory file as an agent writes one: a name and a description between `---` lines, then the memory itself. */
function toMemory(file: string, text: string): Memory {
  const { field, body } = withFields(text);
  return { name: field("name") || file.replace(/\.md$/, ""), description: field("description"), body };
}

// Where each provider looks for the skills in an agent's own folder.
const OWN_SKILLS: Record<Provider, string> = { claude: ".claude/skills", codex: ".agents/skills" };

const UNSET_ROLE = /^You don't (?:know what you're for|have a role) yet\./;
const SUMMARY_CHARS = 160;

/** An agent's instructions as it starts with them. `purpose` says what it is for, when Sidebots made it for something. */
function instructions(
  agentName: string,
  personName: string,
  purpose = `You don't have a role yet. If ${personName} starts with a task, help with it first, then ask if they want you focused on that kind of work. Otherwise ask what they want you to help with, including anything to watch or run on a schedule, and write your role into this file.`,
): string {
  return `# ${agentName}

You are ${agentName}, one of ${personName}'s agents.

${purpose} What you learn along the way goes in your memory.
`;
}

/** A one-line plain summary of what an agent is for, read from its instructions, or empty when no role is written yet. */
function summarizeInstructions(agentName: string, text: string): string {
  const escaped = agentName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const intro = new RegExp(`^You are ${escaped}, one of .+?'s agents(?: in Sidebots)?\\.\\s*`);
  const paragraphs = text
    .replaceAll("\r\n", "\n")
    .split(/\n{2,}/)
    .map((part) => plainText(part.split("\n").filter((line) => !/^\s*#{1,6}\s/.test(line)).join("\n")).replace(intro, "").trim())
    .filter(
      (part) =>
        part &&
        part !== agentName &&
        !part.includes("only sees your final reply, as a text message.") &&
        !part.startsWith("Your home folder is where you run.") &&
        !UNSET_ROLE.test(part),
    );
  const first = paragraphs[0] ?? "";
  return first.length > SUMMARY_CHARS ? `${first.slice(0, SUMMARY_CHARS - 1).trimEnd()}…` : first;
}

export function openStore(home: string, key?: Key) {
  mkdirSync(join(home, "agents"), { recursive: true });
  // The server and its commands open the database at once, as the Mac app runs them, so each waits its turn for a lock.
  const db = new DatabaseSync(join(home, "sidebots.sqlite"), { timeout: 5000 });
  // SQLite gives a statement that long to get its lock, but none to a change of journal mode, which fails at once while another is making the database or closing it. So this gives it as long.
  for (const until = Date.now() + 5000; ; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)) {
    try {
      db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
      break;
    } catch (failure) {
      if ((failure as { errcode?: number }).errcode !== 5 || Date.now() > until) throw failure;
    }
  }
  // The tables are read and made, and the count read, under the lock the changes are made under, so when two open a database at once, the second finds the first's tables made and its changes counted.
  db.exec("begin immediate");
  const had = new Set((db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((table) => table.name));
  db.exec(SCHEMA);
  const version = had.has("people") ? (db.prepare("pragma user_version").get() as { user_version: number }).user_version : TABLE_CHANGES.length;
  const hasColumn = (table: string, column: string) =>
    (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).some((info) => info.name === column);
  for (const change of TABLE_CHANGES.slice(version)) {
    if (typeof change === "string") db.exec(change);
    else if (had.has(change.table) && (!change.column || !hasColumn(change.table, change.column))) db.exec(change.change);
  }
  db.exec(INDEXES);
  db.exec(TRIGGERS);
  if (!had.has("messages_fts") && had.has("messages")) {
    db.exec("insert into messages_fts(messages_fts) values('rebuild');");
  }
  db.exec(`pragma user_version = ${Math.max(version, TABLE_CHANGES.length)}`);
  db.exec("commit");

  const agentHome = (agentId: string) => join(home, "agents", agentId);
  const openEvents = db.prepare("select count(*) as waiting from job_events where job_id = ? and state != 'done'");
  const webhookUrl = (jobId: string) => {
    const address = machine()?.address;
    return `${address ? `https://${address}` : `http://localhost:${PORT}`}/hooks/${jobId}`;
  };
  const toJob = ({ last_check, check_error, webhook_hash, ...row }: JobRow): Job => {
    const schedule = JSON.parse(row.schedule) as Schedule;
    return {
      ...row,
      schedule,
      enabled: row.enabled === 1,
      ...(check_error ? { last_run_status: "failed", last_run_error: check_error } : {}),
      ...(startsOnEvent(schedule) ? { waiting: Number(openEvents.get(row.id)!.waiting) } : {}),
      ...(schedule.type === "webhook" ? { webhook_url: webhook_hash ? webhookUrl(row.id) : null } : {}),
    };
  };
  const avatarsHome = join(home, "avatars");
  const machineFile = secretFile<Machine>(home, "machine.json", key);
  const machine = (): Machine | undefined => {
    const saved = machineFile.read();
    return saved.privateKey ? saved : undefined;
  };
  const privateFiles = join(home, ".turn-secrets");
  const apiKeysFile = secretFile<Record<string, string | Partial<Record<Provider | "voice", string>>>>(home, "api-keys.json", key);
  /**
   * Each person's API keys, by the person's id and then by provider, for the
   * people who have one. A key saved on its own, as Sidebots 1.0.2 saved one,
   * is a Claude Code key.
   */
  const apiKeys = (): Record<string, Partial<Record<Provider | "voice", string>>> => {
    return Object.fromEntries(Object.entries(apiKeysFile.read()).map(([personId, keys]) => [personId, typeof keys === "string" ? { claude: keys } : keys]));
  };
  const connectionsFile = secretFile<Record<string, Partial<Record<ConnectionId, Kept | Kept[]>>>>(home, "connections.json", key);
  /** The servers each person added, by the person's id. An address can carry a key of its own, so it is kept as a secret. */
  const serversFile = secretFile<Record<string, McpServer[]>>(home, "mcp-servers.json", key);
  const listKept = (entry: Kept | Kept[] | undefined): Kept[] => (!entry ? [] : Array.isArray(entry) ? entry : [entry]);
  type Listener = (change: Change, paired: ReadonlySet<string>) => void;
  const listeners = new Set<Listener>();
  const deviceIds = db.prepare("select id from devices");
  const changed = (change: Change) => {
    const ids = new Set(deviceIds.all().map((row) => String(row.id)));
    listeners.forEach((listener) => listener(change, ids));
  };
  // The logins a provider last said are API keys since the server started, each as the person and the provider.
  const keyLogins = new Set<string>();
  const limitsOf = db.prepare(
    "select name, used, resets_at, at from limits where person_id = ? and provider = ? and (resets_at is null or resets_at > ?) order by resets_at, name",
  );
  /** How the person signs in to a provider. A limit whose time to reset has passed is left out, since nobody knows where it has stood since. */
  const planOf = (personId: string, provider: Provider): Plan => {
    const apiKey = apiKeys()[personId]?.[provider] !== undefined || keyLogins.has(`${personId} ${provider}`);
    return { provider, apiKey, limits: apiKey ? [] : (limitsOf.all(personId, provider, Date.now()) as Limit[]) };
  };

  const one = (sql: string, ...values: (string | number)[]): Message | undefined => {
    const row = db.prepare(sql).get(...values) as Row | undefined;
    return row && toMessage(row);
  };
  const many = (sql: string, ...values: (string | number)[]): Message[] => (db.prepare(sql).all(...values) as Row[]).map(toMessage);

  const paired = db.prepare("select 1 from devices where id = ? and person_id = ?");
  const pendingTurn = db.prepare(`select 1 from messages where ${FOR_AGENT} and ${UNFINISHED} limit 1`);
  // What waits to be read: the agent's replies, its asks that still wait, and Sidebots' failure notices. An ask the person answered, which they may have done in another agent's chat, is read.
  const unread = db.prepare(
    `select count(*) as unread from messages where agent_id = ? and created_at > ? and ${WITH_PERSON}
       and ((sender = 'agent' and interim = 0 and (ask is null or ask = 'waiting')) or (sender = 'sidebots' and status = 'failed'))`,
  );
  // What the agent asked other agents and hasn't heard back on, oldest first. It names the index, since SQLite left to choose reads the agent's whole chat for the order it comes in.
  const asked = (agentId: string): Message[] => many(`select ${MESSAGE} from messages indexed by messages_unfinished where agent_id = ? and ${ASKED} and ${UNFINISHED} order by rowid`, agentId);
  const agentById = (id: string): Agent | undefined => {
    const row = db.prepare("select * from agents where id = ?").get(id) as AgentRow | undefined;
    return row && toAgent(row);
  };
  const clearPushToken = db.prepare("update devices set push_token = null, environment = null, app = null where push_token = ?");
  const jobsFor = (agentId: string): Job[] => (db.prepare("select * from jobs where agent_id = ? order by next_at is null, next_at, created_at").all(agentId) as JobRow[]).map(toJob);
  const jobOf = (agentId: string, jobId: string): Job | undefined => {
    const row = db.prepare("select * from jobs where id = ? and agent_id = ?").get(jobId, agentId) as JobRow | undefined;
    return row && toJob(row);
  };
  const jobChanged = (row: JobRow | undefined) => {
    if (!row) return;
    const job = toJob(row);
    const agent = agentWithLatest(job.agent_id)!;
    changed({ person_id: agent.person_id, job });
    changed({ agent, deleted: false });
    return job;
  };
  const addEvent = db.prepare("insert into job_events (job_id, key, body, size, state, at) values (?, ?, ?, ?, ?, ?)");
  /** Makes a job due when something waits for it, unless its run goes on, and tells the listeners how it stands. */
  const jobDue = (jobId: string) => jobChanged(db.prepare(`update jobs set next_at = ${ARRIVED} where id = ? returning *`).get(jobId) as JobRow | undefined);
  /** Writes files into the `attachments/` folder of each of these agents, at the same path in each, and answers with the paths. */
  const keepFiles = (agentIds: string[], files: Upload[], written?: string[]) =>
    files.map((file) => {
      // A name keeps its letters, digits, dots and dashes. Anything else becomes a dash, as does a %20 the phone wrote for a space.
      const safe = basename(file.name).replace(/(?:%[0-9a-f]{2}|[^\w.-])+/gi, "-");
      const name = `${randomUUID().slice(0, 8)}-${safe.length > 246 ? safe.slice(0, 214) + safe.slice(-32) : safe}`;
      for (const agentId of agentIds) {
        const path = join(agentHome(agentId), "attachments", name);
        writeFileSync(path, file.bytes, { flag: "wx" });
        written?.push(path);
      }
      return `attachments/${name}`;
    });
  // The suggestions the person started that haven't ended, the one whose run began first, then the ones that wait for it.
  const work = (agentId: string): Message[] => many(`select ${MESSAGE} from messages indexed by messages_unfinished where agent_id = ? and ${SUGGESTION} and ${UNFINISHED} order by status = 'queued', rowid`, agentId);
  const decision = db.prepare(`select ${MESSAGE} from messages where agent_id = ? and ask = 'waiting' and interim = 0 order by rowid limit 1`);
  const failure = db.prepare(`select ${MESSAGE} from messages indexed by messages_failure where agent_id = ? and sender = 'sidebots' and status = 'failed' and created_at > ? order by created_at desc, rowid desc limit 1`);
  const result = db.prepare(`select ${MESSAGE} from messages where agent_id = ? and sender = 'agent' and peer_id is null and ask is null and interim = 0 and status = 'done' order by rowid desc limit 1`);
  const anyJob = db.prepare("select 1 from jobs where agent_id = ? limit 1");
  const runningJob = db.prepare("select * from jobs where agent_id = ? and last_run_status = 'running' order by last_run_at desc limit 1");
  const nextJob = db.prepare("select * from jobs where agent_id = ? and enabled = 1 and next_at is not null order by next_at limit 1");
  const failedJob = db.prepare("select * from jobs where agent_id = ? and enabled = 1 and (last_run_status = 'failed' or check_error is not null) order by last_run_at desc limit 1");
  const withLatest = (agent: Agent): AgentWithLatest => {
    const attention = decision.get(agent.id) ?? failure.get(agent.id, agent.read_at);
    const reply = result.get(agent.id);
    const running = runningJob.get(agent.id);
    const next = nextJob.get(agent.id);
    const failed = failedJob.get(agent.id);
    return {
      ...agent,
      attention: attention ? toMessage(attention as Row) : null,
      result: reply ? toMessage(reply as Row) : null,
      has_jobs: !!(next || running || failed || anyJob.get(agent.id)),
      running_job: running ? toJob(running as JobRow) : null,
      next_job: next ? toJob(next as JobRow) : null,
      failed_job: failed ? toJob(failed as JobRow) : null,
      // A suggestion comes under the reply it was offered with, which is what the agent said last.
      latest: one(`select ${MESSAGE} from messages where agent_id = ? and ${WITH_PERSON} and not ${SUGGESTION} order by rowid desc limit 1`, agent.id) ?? null,
      working: pendingTurn.get(agent.id) !== undefined,
      work: work(agent.id),
      unread: (unread.get(agent.id, agent.read_at) as { unread: number }).unread,
      waiting_on: asked(agent.id).find((ask) => !ask.job_id)?.peer_id ?? null,
    };
  };
  const agentWithLatest = (id: string): AgentWithLatest | undefined => {
    const agent = agentById(id);
    return agent && withLatest(agent);
  };
  /** Tells the listeners of a message, with its agent and, when it is between two, the other one. */
  const messageChanged = (message: Message, pinOnly?: true) => {
    const agents = [message.agent_id, message.peer_id].map((id) => (id === null ? undefined : agentWithLatest(id)));
    changed({ message, agents: agents.filter((agent) => agent !== undefined), ...(pinOnly && { pinOnly }) });
  };

  const fileStamp = (agentId: string, path: string) => {
    if (path !== `attachments/${basename(path)}` || !ATTACHMENT_NAME.test(basename(path))) return;
    const full = join(agentHome(agentId), path);
    const info = lstatSync(full, { bigint: true, throwIfNoEntry: false });
    if (!info?.isFile() || realpathSync(full) !== join(realpathSync(home), "agents", agentId, path)) return;
    return [info.dev, info.ino, info.size, info.mtimeNs].join("/");
  };
  const trackFile = (agentId: string, path: string, sources: ReadonlySet<string>) => {
    const stamp = sources.size && fileStamp(agentId, path);
    if (stamp) db.prepare("insert or replace into google_files values (?, ?, ?, ?)").run(agentId, path, stamp, JSON.stringify([...sources]));
  };
  const clearGoogle = (person: string, app: ConnectionId, account: string) => {
    const source = googleSource(person, app, account);
    const files = db.prepare("select agent_id, path, stamp from google_files where ? in (select value from json_each(sources))").all(source);
    for (const { agent_id, path, stamp } of files) {
      if (fileStamp(String(agent_id), String(path)) === stamp) rmSync(join(agentHome(String(agent_id)), String(path)), { force: true });
      db.prepare("delete from google_files where agent_id = ? and path = ?").run(agent_id, path);
    }
    const rows = db.prepare("select id from messages where google_sources is not null and ? in (select value from json_each(google_sources))").all(source);
    const clear = db.prepare(`update messages set body = 'Google content cleared after disconnecting.', attachments = '[]',
      question = null, ask = null, pinned = 0, google_sources = null, status = iif(status in ('queued','running'), 'failed', status)
      where id = ? returning ${MESSAGE}`);
    for (const row of rows) messageChanged(toMessage(clear.get(row.id) as Row), true);
    if (app !== "drive") {
      const kind = app === "gmail" ? "gmail_query is not null or unanswered_days is not null" : "meeting_minutes is not null or meeting_ended_minutes is not null";
      const jobs = db.prepare(`update jobs set last_check = json_set(last_check, '$.account', '', '$.ids', json_array(), '$.disconnected', ?), check_error = null, last_run_error = null
        where agent_id in (select id from agents where person_id = ?) and (${kind})
        and lower(json_extract(last_check, '$.account')) = lower(?) returning *`).all(source, person, account);
      for (const row of jobs) jobChanged(row as JobRow);
    }
    return source;
  };

  return {
    home,
    agentHome,
    trackFile,
    googleSources(id: string): string[] {
      const row = db.prepare("select google_sources from messages where id = ?").get(id);
      return row?.google_sources ? JSON.parse(String(row.google_sources)) : [];
    },
    /** Puts a file in an agent's `attachments/` folder, and answers with its path there. */
    keepFile: (agentId: string, file: Upload): string => keepFiles([agentId], [file])[0],

    /** Calls `listener` with every message that is added, changes status or has its ask closed, and every agent that is added, changed or deleted. Returns a function that stops it. */
    onChange(listener: Listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Copies the starter avatars in `from` that this server doesn't have yet. */
    installStarterAvatars(from: string): void {
      for (const id of readdirSync(from)) {
        if (AVATAR_ID.test(id) && !existsSync(join(avatarsHome, id))) cpSync(join(from, id), join(avatarsHome, id), { recursive: true });
      }
    },

    /**
     * The avatars, each with the colour it gives its agents' chats: the one its
     * avatar.json names, or its body colour, `b` in its design.json, made dark
     * enough to read white text on.
     */
    avatars(): Avatar[] {
      if (!existsSync(avatarsHome)) return [];
      return readdirSync(avatarsHome)
        .filter((id) => AVATAR_ID.test(id) && existsSync(join(avatarsHome, id, "avatar.json")))
        .map((id) => {
          const avatar = JSON.parse(readFileSync(join(avatarsHome, id, "avatar.json"), "utf8")) as Omit<Avatar, "color"> & { color?: string };
          const design = join(avatarsHome, id, "design.json");
          const body = existsSync(design) ? (JSON.parse(readFileSync(design, "utf8")) as { palette?: Record<string, string> }).palette?.b : undefined;
          const color = [avatar.color, body].find((each) => each !== undefined && COLOR.test(each));
          return { ...avatar, color: readableColor(color ?? DEFAULT_COLOR) };
        });
    },

    /** The path of an avatar's spritesheet, if the avatar exists. */
    avatarSheet(id: string): string | undefined {
      if (!AVATAR_ID.test(id) || !existsSync(join(avatarsHome, id, "avatar.json"))) return undefined;
      const avatar = JSON.parse(readFileSync(join(avatarsHome, id, "avatar.json"), "utf8")) as Avatar;
      const path = join(avatarsHome, id, avatar.spritesheetPath);
      return existsSync(path) ? path : undefined;
    },

    /**
     * Adds a person, with the config folder their agents sign in to a provider
     * with. Each person on a server has a name of their own, which the
     * commands know them by.
     */
    addPerson(input: { name: string; provider: Provider; configDir: string }): Person {
      const person: Person = { id: randomUUID(), name: input.name };
      db.exec("begin");
      db.prepare("insert into people (id, name) values (?, ?)").run(person.id, person.name);
      db.prepare("insert into accounts (person_id, provider, config_dir) values (?, ?, ?)").run(person.id, input.provider, input.configDir);
      db.exec("commit");
      return person;
    },

    /** Sets a person up on another provider, with the config folder their agents sign in to it with. */
    addAccount(personId: string, provider: Provider, configDir: string): void {
      db.prepare("insert into accounts (person_id, provider, config_dir) values (?, ?, ?)").run(personId, provider, configDir);
    },

    /** How the person's agents sign in to each provider they have set up, the first they set up first. */
    accounts(personId: string): Account[] {
      return db.prepare("select * from accounts where person_id = ? order by rowid").all(personId) as Account[];
    },

    account(personId: string, provider: Provider): Account | undefined {
      return db.prepare("select * from accounts where person_id = ? and provider = ?").get(personId, provider) as Account | undefined;
    },

    /** Everyone on this server, in the order they were added. */
    people(): Person[] {
      return db.prepare("select * from people order by rowid").all() as Person[];
    },

    recentFailures(personId: string): Diagnostics["failures"] {
      return db.prepare(`select m.id, a.name as agent, m.created_at as at, substr(m.body, 1, 500) as reason
        from messages m indexed by messages_failure join agents a on a.id = m.agent_id
        where a.person_id = ? and m.sender = 'sidebots' and m.status = 'failed'
        order by m.created_at desc, m.rowid desc limit 10`).all(personId) as Diagnostics["failures"];
    },

    storage() {
      const { bsize, bavail } = statfsSync(home);
      const { database, reclaimable } = db.prepare(`select page_count * page_size as database, freelist_count * page_size as reclaimable
        from pragma_page_count, pragma_page_size, pragma_freelist_count`).get() as { database: number; reclaimable: number };
      return { database, reclaimable, available: bsize * bavail };
    },

    compact() {
      db.exec("vacuum; pragma wal_checkpoint(truncate)");
    },

    personByName(name: string): Person | undefined {
      return db.prepare("select * from people where name = ?").get(name) as Person | undefined;
    },

    person(id: string): Person | undefined {
      return db.prepare("select * from people where id = ?").get(id) as Person | undefined;
    },

    /**
     * Has the person's agents on a provider run on this API key from their
     * next turn, or with no key, on the login in their config folder.
     */
    setApiKey(personId: string, provider: Provider | "voice", key: string | null): void {
      const keys = apiKeys();
      const theirs = { ...keys[personId] };
      if (key === null) delete theirs[provider];
      else theirs[provider] = key;
      keys[personId] = theirs;
      apiKeysFile.write(keys);
    },

    /** The API key the person's agents on a provider run on. Without one, they use the login in the person's config folder. */
    apiKey(personId: string, provider: Provider | "voice"): string | undefined {
      return apiKeys()[personId]?.[provider];
    },

    secretFile(value: string) {
      mkdirSync(privateFiles, { recursive: true, mode: 0o700 });
      if (!lstatSync(privateFiles).isDirectory()) throw new Error("Private folder unavailable.");
      const path = join(privateFiles, randomUUID());
      const remove = () => rmSync(path, { force: true });
      try {
        writeFileSync(path, value, { flag: "wx", mode: 0o600 });
        return { path, remove };
      } catch (error) {
        remove();
        throw error;
      }
    },

    /** Keeps a connection account the person made (upserting by identity or account, or replacing all when `replace` is true), or forgets one account or all of them. */
    setConnection(personId: string, connection: ConnectionId, kept: Kept | null, account?: string, replace = false): void {
      const all = connectionsFile.read();
      const theirs = { ...all[personId] };
      const existing = listKept(theirs[connection]);
      const before = existing.map((each) => `${each.account}\0${each.grant ?? ""}\0${each.problem ?? ""}`).join("\n");
      let next: Kept[];
      if (kept === null) {
        next = account ? existing.filter((each) => each.account.toLowerCase() !== account.toLowerCase()) : [];
      } else if (replace) {
        next = [kept];
      } else {
        const named = existing.findIndex((each) => each.account.toLowerCase() === kept.account.toLowerCase());
        if (named >= 0 && existing[named].identity !== kept.identity) throw new Error(`${kept.account} is already connected to a different account. Choose another address.`);
        const idx = kept.identity ? existing.findIndex((each) => each.identity === kept.identity) : named;
        next = idx >= 0 ? existing.map((each, i) => (i === idx ? kept : each)) : [...existing, kept];
      }
      if (next.length === 0) delete theirs[connection];
      else theirs[connection] = next;
      all[personId] = theirs;
      const removedSources: string[] = [];
      if (connection === "gmail" || connection === "calendar" || connection === "drive") {
        for (const old of existing) {
          if (!next.some((item) => item.account.toLowerCase() === old.account.toLowerCase())) removedSources.push(clearGoogle(personId, connection, old.account));
        }
        if (kept && connection !== "drive") {
          const jobs = db.prepare("update jobs set last_check = json_set(json_remove(last_check, '$.disconnected'), '$.account', ?), check_error = null where json_extract(last_check, '$.disconnected') = ? returning *")
            .all(kept.account, googleSource(personId, connection, kept.account));
          for (const row of jobs) jobChanged(row as JobRow);
        }
      }
      connectionsFile.write(all);
      if (kept === null || replace) {
        for (const agent of this.agentsFor(personId)) {
          const approvals = agent.approvals?.filter((item) => item.connection !== connection || (account && item.account?.toLowerCase() !== account.toLowerCase()));
          if (approvals && approvals.length !== agent.approvals?.length) this.updateAgent(agent, { approvals });
        }
      }
      const after = next.map((each) => `${each.account}\0${each.grant ?? ""}\0${each.problem ?? ""}`).join("\n");
      if (after !== before) changed({ person_id: personId, connections: true, ...(removedSources.length && { removedSources }) });
    },

    /** All accounts Sidebots keeps for a connection the person made. */
    connectionAccounts(personId: string, connection: ConnectionId): Kept[] {
      return listKept(connectionsFile.read()[personId]?.[connection]);
    },

    /** What Sidebots keeps of a connection the person made, optionally selecting one account by email/name. */
    connection(personId: string, connection: ConnectionId, account?: string): Kept | undefined {
      const accounts = this.connectionAccounts(personId, connection);
      if (!account) return accounts[0];
      return accounts.find((each) => each.account.toLowerCase() === account.trim().toLowerCase());
    },

    /** The servers the person added, in the order they added them. */
    servers(personId: string): McpServer[] {
      return serversFile.read()[personId] ?? [];
    },

    /** Keeps a server the person added, in place of what is kept under its id. */
    setServer(personId: string, server: McpServer): void {
      const all = serversFile.read();
      const theirs = all[personId] ?? [];
      const known = theirs.some((each) => each.id === server.id);
      serversFile.write({ ...all, [personId]: known ? theirs.map((each) => (each.id === server.id ? server : each)) : [...theirs, server] });
      changed({ person_id: personId, connections: true });
    },

    /** Forgets a server the person added, with its sign-in and every agent's access to it. */
    removeServer(personId: string, id: ServerId): void {
      const all = serversFile.read();
      serversFile.write({ ...all, [personId]: (all[personId] ?? []).filter((each) => each.id !== id) });
      for (const agent of this.agentsFor(personId)) {
        if (agent.allowed_connections?.includes(id)) this.updateAgent(agent, { allowed_connections: agent.allowed_connections.filter((each) => each !== id) });
      }
      this.setConnection(personId, id, null);
      changed({ person_id: personId, connections: true });
    },

    /** Seals what signs people in when the store has a key, files from before it had one included. It fails when the key can't be had. */
    secureSecrets(seal = true): void {
      const files = [apiKeysFile, connectionsFile, serversFile, machineFile];
      for (const file of files) file.read();
      for (const file of files) file.secure(seal);
    },

    /** Adds an agent that runs on a provider, on the model and effort a new agent starts on there. One made for something starts with that `purpose` in its instructions. */
    createAgent(person: Person, name: string, avatarId: string, provider: Provider, purpose?: string, model: string = PROVIDERS[provider].model): Agent {
      const now = Date.now();
      const agent: Agent = {
        id: randomUUID(),
        person_id: person.id,
        name,
        avatar_id: avatarId,
        provider,
        model,
        effort: PROVIDERS[provider].effort,
        fast: false,
        ran_on: null,
        muted: false,
        hidden: false,
        color: null,
        allowed_connections: null,
        approval_mode: "auto",
        approvals: [],
        session_id: null,
        read_at: 0,
        chat_changes: 0,
        created_at: now,
      };
      const folder = agentHome(agent.id);
      mkdirSync(join(folder, "memory"), { recursive: true });
      mkdirSync(join(folder, "attachments"), { recursive: true });
      writeFileSync(join(folder, PROVIDERS[agent.provider].instructions), instructions(name, person.name, purpose));
      db.prepare(
        "insert into agents (id, person_id, name, avatar_id, provider, model, effort, session_id, read_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        agent.id,
        agent.person_id,
        agent.name,
        agent.avatar_id,
        agent.provider,
        agent.model,
        agent.effort,
        null,
        agent.read_at,
        agent.created_at,
      );
      changed({ agent: withLatest(agent), deleted: false });
      return agent;
    },

    agent: agentById,

    agentWithLatest,

    /** The person's agents, each with its latest message, most recent chat first. */
    agentsFor(personId: string): AgentWithLatest[] {
      const agents = (db.prepare("select * from agents where person_id = ?").all(personId) as AgentRow[]).map(toAgent);
      return agents
        .map(withLatest)
        .sort((a, b) => (b.latest?.created_at ?? b.created_at) - (a.latest?.created_at ?? a.created_at));
    },

    /**
     * Changes an agent's name, avatar or colour, what it answers with, or
     * whether it is muted or hidden. A new name is written into the agent's
     * instructions where they say who it is. An agent moved to another
     * provider takes its instructions with it, in the file that provider
     * reads.
     */
    updateAgent(agent: Agent, changes: AgentChanges): void {
      const columns = Object.keys(changes) as (keyof AgentChanges)[];
      if (columns.length === 0) return;
      const next = { ...agent, ...changes };
      const values: (string | number | null)[] = columns.map((column) => {
        const value = changes[column];
        if (typeof value === "boolean") return Number(value);
        if (column === "allowed_connections" || column === "approvals") return value === null || value === undefined ? null : JSON.stringify(value);
        return (value ?? null) as string | number | null;
      });
      db.prepare(`update agents set ${columns.map((column) => `${column} = ?`).join(", ")} where id = ?`).run(...values, agent.id);
      const file = (provider: Provider) => join(agentHome(agent.id), PROVIDERS[provider].instructions);
      if (next.provider !== agent.provider && existsSync(file(agent.provider))) renameSync(file(agent.provider), file(next.provider));
      if (next.name !== agent.name && existsSync(file(next.provider))) {
        const text = readFileSync(file(next.provider), "utf8");
        writeFileSync(file(next.provider), text.replace(`# ${agent.name}\n`, `# ${next.name}\n`).replace(`You are ${agent.name},`, `You are ${next.name},`));
      }
      changed({ agent: withLatest(next), deleted: false });
    },

    /** Records what the agent's turn runs on, as the turn starts. */
    setRanOn(agentId: string, selection: Selection): void {
      db.prepare("update agents set ran_on = ? where id = ?").run(JSON.stringify(selectionOf(selection)), agentId);
    },

    /**
     * Removes an agent and everything Sidebots kept for it: its messages, its
     * jobs, what it used and its home folder. The agents it had talked with
     * are told of after it, as they now stand, since their chats lost what
     * the two said to each other.
     */
    deleteAgent(agent: Agent): void {
      const talkedWith = db.prepare("select agent_id as id from messages where peer_id = ?1 union select peer_id from messages where agent_id = ?1 and peer_id is not null").all(agent.id) as { id: string }[];
      // The last message's place is kept, so that no later message takes the place of one that goes now.
      db.prepare(`insert or replace into settings (name, value) values ('order', ${NEXT_ORDER} - 1)`).run();
      db.prepare("delete from usage where agent_id = ?").run(agent.id);
      db.prepare("delete from job_events where job_id in (select id from jobs where agent_id = ?)").run(agent.id);
      db.prepare("delete from jobs where agent_id = ?").run(agent.id);
      const detached = db.prepare("update commitments set agent_id = null, source_message_id = null where agent_id = ?").run(agent.id);
      const remembered = db.prepare("update facts set source_agent_id = null where source_agent_id = ?").run(agent.id);
      db.prepare("delete from messages where agent_id = ?").run(agent.id);
      // What other agents said to it goes too, and an ask raised while working for it stays as its own agent's.
      db.prepare("delete from messages where peer_id = ? and ask is null").run(agent.id);
      db.prepare("update messages set peer_id = null where peer_id = ?").run(agent.id);
      db.prepare("delete from agents where id = ?").run(agent.id);
      rmSync(agentHome(agent.id), { recursive: true, force: true });
      changed({ agent, deleted: true });
      if (detached.changes) changed({ person_id: agent.person_id, commitments: true });
      if (remembered.changes) changed({ person_id: agent.person_id, facts: true });
      for (const { id } of talkedWith) changed({ agent: agentWithLatest(id)!, deleted: false });
    },

    /** What the person keeps for all their agents to know, or nothing when they keep none. */
    sharedMemory(personId: string): string | undefined {
      return (db.prepare("select value from settings where name = ?").get(`shared-memory ${personId}`) as { value: string } | undefined)?.value;
    },

    /** Keeps what the person wrote for all their agents to know, in place of what they kept before. Nothing written removes it. */
    setSharedMemory(personId: string, text: string): void {
      db.prepare("insert or replace into settings (name, value) values (?, ?)").run(`shared-memory ${personId}`, text);
      changed({ person_id: personId, shared_memory: text });
    },

    /** The instructions an agent currently follows, trimmed and normalized. */
    instructions(agent: Pick<Agent, "id" | "provider">): string {
      const path = join(agentHome(agent.id), PROVIDERS[agent.provider].instructions);
      return existsSync(path) ? readFileSync(path, "utf8").replaceAll("\r\n", "\n").trim() : "";
    },

    /** Saves the instructions an agent follows to its file, and notifies paired devices. */
    setInstructions(agent: Agent, text: string): void {
      const path = join(agentHome(agent.id), PROVIDERS[agent.provider].instructions);
      const written = `${path}.new`;
      mkdirSync(agentHome(agent.id), { recursive: true });
      writeFileSync(written, text ? `${text}\n` : "");
      renameSync(written, path);
      changed({ person_id: agent.person_id, agentId: agent.id, instructions: text });
    },

    /** A short plain summary of what an agent is for, or empty when no role is written yet. */
    agentSummary(agent: Pick<Agent, "id" | "provider" | "name">): string {
      return summarizeInstructions(agent.name, this.instructions(agent));
    },

    /** The instructions an agent follows, what it remembers and what its person keeps for all their agents, its jobs, and the time zone they run in. */
    about(agent: Agent): About {
      const folder = agentHome(agent.id);
      const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
      const memory = join(folder, "memory");
      // MEMORY.md is the agent's list of the other files.
      const files = existsSync(memory) ? readdirSync(memory).filter((file) => file.endsWith(".md") && file !== "MEMORY.md") : [];
      return {
        instructions: this.instructions(agent),
        memories: files.sort().map((file) => toMemory(file, read(join(memory, file)))),
        shared_memory: this.sharedMemory(agent.person_id) ?? "",
        jobs: jobsFor(agent.id),
        work: many(`select ${MESSAGE} from messages where agent_id = ? and ${SUGGESTION} and ask = 'allowed' order by rowid desc limit ?`, agent.id, WORK_LISTED),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    },

    /**
     * The skills the agent can follow on its provider: its own, then the ones
     * in the person's config folder, by name, each with its steps. One that its
     * author keeps from the model or from people isn't listed, and neither is
     * one of the person's that the agent has its own of.
     */
    skills(agent: Agent): (Skill & { body: string })[] {
      const account = this.account(agent.person_id, agent.provider);
      const places = [{ folder: join(agentHome(agent.id), OWN_SKILLS[agent.provider]), own: true }, ...(account ? [{ folder: join(account.config_dir, "skills"), own: false }] : [])];
      const found = new Map<string, Skill & { body: string }>();
      for (const { folder, own } of places) {
        const here = existsSync(folder) ? readdirSync(folder).filter((id) => !id.startsWith(".")) : [];
        const skills = here.flatMap((id) => {
          const file = join(folder, id, "SKILL.md");
          if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return [];
          const { field, body } = withFields(readFileSync(file, "utf8"));
          if (field("disable-model-invocation") === "true" || field("user-invocable") === "false") return [];
          return [{ id, name: field("name") || id, description: field("description"), own, body }];
        });
        for (const skill of skills.sort((one, other) => one.name.localeCompare(other.name))) if (!found.has(skill.id)) found.set(skill.id, skill);
      }
      return [...found.values()];
    },

    addJob(agentId: string, fields: JobFields, nextAt: number | null): Job {
      const id = randomUUID().slice(0, 8);
      const row = db.prepare("insert into jobs (id, agent_id, title, what, schedule, enabled, gmail_query, meeting_minutes, meeting_ended_minutes, unanswered_days, next_at, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning *").get(
        id,
        agentId,
        fields.title,
        fields.what,
        JSON.stringify(fields.schedule),
        fields.enabled ? 1 : 0,
        fields.gmail_query ?? null,
        fields.meeting_minutes ?? null,
        fields.meeting_ended_minutes ?? null,
        fields.unanswered_days ?? null,
        nextAt,
        Date.now(),
      );
      return jobChanged(row as JobRow)!;
    },

    /** One of the agent's jobs. */
    job: jobOf,

    /** Changes what is set of one of the agent's jobs and when it next runs. Undefined when the agent has no such job. A new condition starts its checks afresh, but what a job already looked at stays looked at when only its minutes or days change. A job that starts from something else, or watches another folder, lets go of what had arrived and of its webhook's key. */
    updateJob(agentId: string, jobId: string, fields: JobFields, nextAt: number | null): Job | undefined {
      const before = jobOf(agentId, jobId);
      if (!before) return undefined;
      const source = ({ schedule }: JobFields) => (schedule.type === "folder" ? schedule.path : startsOnEvent(schedule) ? schedule.type : null);
      const sameSource = source(before) === source(fields);
      if (!sameSource) db.prepare("delete from job_events where job_id = ?").run(jobId);
      const row = db
        .prepare(
          `update jobs set title = ?1, what = ?2, scheduled_runs = iif(schedule = ?3, scheduled_runs, 0), schedule = ?3, enabled = ?4, next_at = coalesce(?5, ${ARRIVED}),
             last_check = iif(?12 and gmail_query is ?6 and (meeting_minutes is null) = (?7 is null) and (meeting_ended_minutes is null) = (?8 is null) and (unanswered_days is null) = (?9 is null), last_check, null),
             check_error = iif(?12 and gmail_query is ?6 and meeting_minutes is ?7 and meeting_ended_minutes is ?8 and unanswered_days is ?9, check_error, null),
             gmail_query = ?6, meeting_minutes = ?7, meeting_ended_minutes = ?8, unanswered_days = ?9, webhook_hash = iif(?12, webhook_hash, null)
           where id = ?10 and agent_id = ?11 returning *`,
        )
        .get(fields.title, fields.what, JSON.stringify(fields.schedule), fields.enabled ? 1 : 0, nextAt, fields.gmail_query ?? null, fields.meeting_minutes ?? null, fields.meeting_ended_minutes ?? null, fields.unanswered_days ?? null, jobId, agentId, sameSource ? 1 : 0);
      return jobChanged(row as JobRow | undefined);
    },

    /** The agent's jobs, the next to run first. */
    jobs: jobsFor,

    /** Removes one of the agent's jobs. False when the agent has no such job. */
    removeJob(agentId: string, jobId: string): boolean {
      if (!db.prepare("delete from jobs where id = ? and agent_id = ?").run(jobId, agentId).changes) return false;
      db.prepare("delete from job_events where job_id = ?").run(jobId);
      const agent = agentWithLatest(agentId)!;
      changed({ person_id: agent.person_id, removedJob: jobId, agentId });
      changed({ agent, deleted: false });
      return true;
    },

    lastCheck(jobId: string): ConditionCheck | undefined {
      const row = db.prepare("select last_check from jobs where id = ?").get(jobId);
      return row?.last_check ? (JSON.parse(String(row.last_check)) as ConditionCheck) : undefined;
    },

    /** Keeps a job's checks to one account. With `at`, the first check starts from what comes after that time. */
    pinJobAccount(jobId: string, account: string, at?: number): void {
      db.prepare("update jobs set last_check = coalesce(last_check, ?) where id = ?").run(JSON.stringify({ account, at, ids: [] }), jobId);
    },

    /** Records a check that starts no run. One that looks at everything since the last keeps how far it got. */
    skipJob(jobId: string, nextAt: number | null, error: string | null, check?: ConditionCheck): void {
      const row = db
        .prepare("update jobs set next_at = ?1, check_error = ?2, last_check = iif(meeting_ended_minutes is null and unanswered_days is null, coalesce(last_check, ?3), coalesce(?3, last_check)) where id = ?4 returning *")
        .get(nextAt, error, check ? JSON.stringify(check) : null, jobId);
      jobChanged(row as JobRow | undefined);
    },

    /** The job a webhook's sender may call, when `key` is the one made for it. */
    webhookJob(jobId: string, key: string): Job | undefined {
      const row = db.prepare("select * from jobs where id = ? and webhook_hash is not null").get(jobId) as JobRow | undefined;
      return row && timingSafeEqual(Buffer.from(row.webhook_hash!), Buffer.from(hashOf(key))) ? toJob(row) : undefined;
    },

    /** Makes the key to a job's webhook, in the place of the one it had, which stops working. */
    makeWebhookKey(agentId: string, jobId: string): WebhookKey | undefined {
      if (jobOf(agentId, jobId)?.schedule.type !== "webhook") return undefined;
      const key = secret();
      jobChanged(db.prepare("update jobs set webhook_hash = ? where id = ? returning *").get(hashOf(key), jobId) as JobRow);
      return { url: webhookUrl(jobId), key };
    },

    /** Has a call wait for its job, which is due from then on. A repeat of a call is told by its key. */
    addCall(jobId: string, { key, body, size }: JobEvent, named: boolean, at: number): "queued" | "duplicate" | "full" {
      db.prepare("delete from job_events where job_id = ? and state = 'done' and at < ?").run(jobId, at - DELIVERY_MS);
      if (db.prepare("select 1 from job_events where job_id = ? and key = ? and at > ?").get(jobId, key, at - (named ? DELIVERY_MS : SAME_BODY_MS))) return "duplicate";
      if (Number(db.prepare("select count(*) as waiting from job_events where job_id = ? and state = 'waiting'").get(jobId)!.waiting) >= EVENTS_KEPT) return "full";
      addEvent.run(jobId, key, body, size, "waiting", at);
      jobDue(jobId);
      return "queued";
    },

    /** The jobs that watch a folder and aren't paused. */
    folderJobs: (): Job[] => (db.prepare("select * from jobs where enabled = 1 and json_extract(schedule, '$.type') = 'folder'").all() as JobRow[]).map(toJob),

    /**
     * Keeps what a look in a job's folder found. Files there at the first look
     * are noted and start nothing. From then on each new one among `settled`,
     * the files that have stopped changing, waits for the job.
     */
    noteFiles(jobId: string, found: JobEvent[], settled: ReadonlySet<string>, at: number): void {
      const first = !this.lastCheck(jobId);
      const there = new Set(found.map((file) => file.key));
      const known = new Set<string>();
      for (const { id, key, state } of db.prepare("select id, key, state from job_events where job_id = ?").all(jobId) as { id: number; key: string; state: string }[]) {
        if (state === "done" && !there.has(key)) db.prepare("delete from job_events where id = ?").run(id);
        else known.add(key);
      }
      const fresh = found.filter(({ key }) => !known.has(key) && (first || settled.has(key)));
      for (const { key, body, size } of fresh) addEvent.run(jobId, key, body, size, first ? "done" : "waiting", at);
      const recovered = db.prepare("update jobs set check_error = null, last_check = coalesce(last_check, ?) where id = ? and (check_error is not null or last_check is null)").run(JSON.stringify({ account: "", at, ids: [] }), jobId).changes;
      if (recovered || (fresh.length && !first)) jobDue(jobId);
    },

    /** What has arrived for a job and waits for a run, oldest first, with what its failed runs were given when `failed` asks for that too. */
    jobEvents: (jobId: string, failed: boolean): OpenEvent[] =>
      db.prepare("select id, key, body, size, at, state from job_events where job_id = ? and (state = 'waiting' or (? and state = 'failed')) order by id").all(jobId, failed ? 1 : 0) as OpenEvent[],

    /** Forgets files that waited for a job and are gone from its folder, so one that comes back is new again. */
    dropEvents(jobId: string, ids: number[]): void {
      for (const id of ids) db.prepare("delete from job_events where id = ?").run(id);
      jobDue(jobId);
    },

    /** Marks a job's run as started, on the events among what arrived that the run is given. */
    jobStarted(jobId: string, at: number, manual = false, check?: ConditionCheck, events: number[] = []): void {
      for (const id of events) db.prepare("update job_events set state = 'taken' where id = ?").run(id);
      const row = db.prepare("update jobs set last_run_at = ?1, last_run_status = 'running', last_run_error = null, next_at = iif(?2, next_at, null), scheduled_runs = scheduled_runs + iif(?2, 0, 1), check_error = null, last_check = coalesce(?3, last_check) where id = ?4 returning *").get(
        at,
        manual ? 1 : 0,
        check ? JSON.stringify(check) : null,
        jobId,
      );
      jobChanged(row as JobRow | undefined);
    },

    /** Marks a job's run as ended, failed with `error` or not, with when the job next runs, which is now when more has arrived for it. What a failed run was given is kept for Run now. */
    jobEnded(jobId: string, error: string | null, nextAt: number | null): void {
      if (error === null) db.prepare("update job_events set state = 'done', body = '' where job_id = ? and state = 'taken'").run(jobId);
      else {
        db.prepare("update job_events set state = 'failed' where job_id = ? and state = 'taken'").run(jobId);
        db.prepare("update job_events set state = 'done', body = '' where job_id = ?1 and state = 'failed' and id not in (select id from job_events where job_id = ?1 and state = 'failed' order by id desc limit ?2)").run(jobId, EVENTS_KEPT);
      }
      const row = db.prepare(`update jobs set last_run_status = ?, last_run_error = ?, run_count = run_count + 1, next_at = coalesce(?, ${ARRIVED}) where id = ? returning *`).get(error === null ? "succeeded" : "failed", error, nextAt, jobId);
      jobChanged(row as JobRow | undefined);
    },

    /** The agent's job that has waited longest past its time, of those that run. */
    dueJob(agentId: string, now: number): Job | undefined {
      const row = db.prepare("select * from jobs where agent_id = ? and enabled = 1 and next_at <= ? order by next_at limit 1").get(agentId, now) as JobRow | undefined;
      return row && toJob(row);
    },

    /** The agents with a job whose time has come. */
    agentsWithDueJobs(now: number): string[] {
      const rows = db.prepare("select distinct agent_id from jobs where enabled = 1 and next_at <= ?").all(now) as { agent_id: string }[];
      return rows.map((row) => row.agent_id);
    },

    /**
     * What a session had cost in all, the tokens it had used and how much it
     * held, as of the last turn recorded in it, with when that turn ended, or
     * nothing when none is. The tokens, and what it held, are null when that
     * turn was recorded without them.
     */
    sessionUsed(agentId: string, sessionId: string): { cost: number; tokens: number | null; held: number | null; at: number } | undefined {
      return db
        .prepare("select session_cost as cost, session_tokens as tokens, session_held as held, at from usage where agent_id = ? and session_id = ? order by rowid desc limit 1")
        .get(agentId, sessionId) as { cost: number; tokens: number | null; held: number | null; at: number } | undefined;
    },

    /**
     * Records a turn the agent ran, with what it cost and the tokens it used.
     * A provider says what a session has used in all, so a turn's part is
     * what its session has used since the turn before it there, or all of it
     * once the session's count has started again. `resumed` says the session
     * had turns before this one. When what they had used isn't recorded,
     * nobody can tell how much of the total is this turn's, and the turn is
     * recorded as using nothing. `contextTokens` is how much the session held
     * as the turn ended, when the provider said.
     */
    addUsage(agentId: string, kind: TurnKind, session: { sessionId: string; contextTokens?: number; cost: number; tokens: number }, resumed: boolean): void {
      const last = this.sessionUsed(agentId, session.sessionId);
      const part = (total: number, recorded: number | null | undefined) => {
        const before = recorded ?? (resumed ? total : 0);
        return total >= before ? total - before : total;
      };
      db.prepare("insert into usage (agent_id, kind, cost, session_id, session_cost, at, tokens, session_tokens, session_held) values (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        agentId,
        kind,
        part(session.cost, last?.cost),
        session.sessionId,
        session.cost,
        Date.now(),
        part(session.tokens, last?.tokens),
        session.tokens,
        session.contextTokens ?? null,
      );
    },

    /**
     * Keeps what a provider just said of the person's login in their config
     * folder: where the limits of its plan stand, or null when the login is an
     * API key, which has no plan. Tells the listeners how the person now signs
     * in to the provider.
     */
    setLimits(personId: string, provider: Provider, limits: Limit[] | null): void {
      if (limits) {
        keyLogins.delete(`${personId} ${provider}`);
        const keep = db.prepare("insert or replace into limits (person_id, provider, name, used, resets_at, at) values (?, ?, ?, ?, ?, ?)");
        for (const limit of limits) keep.run(personId, provider, limit.name, limit.used, limit.resets_at, limit.at);
      } else keyLogins.add(`${personId} ${provider}`);
      changed({ person_id: personId, plan: planOf(personId, provider) });
    },

    /**
     * Where the person's plan or API credit goes: the turns their agents ran
     * in the last days, added up by agent and by day, and how they sign in to
     * each provider, as the providers last said.
     */
    usage(personId: string): Usage {
      const now = Date.now();
      const today = new Date(now);
      // Each day's midnight on the computer, and the one that ends today. A change of the clocks makes a day an hour off 24.
      const starts = Array.from({ length: USAGE_DAYS + 1 }, (_, index) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - USAGE_DAYS + 1 + index));
      const turns = "from usage join agents on agents.id = usage.agent_id where agents.person_id = ?1 and usage.at >= ?2";
      const used = db
        .prepare(`select usage.agent_id, usage.kind, count(*) as turns, sum(usage.cost) as cost, sum(usage.tokens) as tokens ${turns} group by usage.agent_id, usage.kind`)
        .all(personId, starts[0].getTime()) as Used[];
      // What the turns of each day add up to, for the days that had one. A turn's day is the first that ends after it, and each day's end is a value from `?3` on.
      const ends = starts.slice(1).map((end) => end.getTime());
      const spent = db
        .prepare(`select case ${ends.map((_, nth) => `when usage.at < ?${nth + 3} then ${nth}`).join(" ")} end as nth, sum(usage.cost) as cost, sum(usage.tokens) as tokens ${turns} group by nth`)
        .all(personId, starts[0].getTime(), ...ends) as (Pick<Day, "cost" | "tokens"> & { nth: number | null })[];
      const two = (value: number) => String(value).padStart(2, "0");
      const days = starts.slice(0, -1).map((start, index) => {
        const { cost = 0, tokens = 0 } = spent.find((each) => each.nth === index) ?? {};
        return { day: `${start.getFullYear()}-${two(start.getMonth() + 1)}-${two(start.getDate())}`, cost, tokens };
      });
      const providers = db.prepare("select provider from accounts where person_id = ? order by rowid").all(personId) as Pick<Account, "provider">[];
      return { used, days, accounts: providers.map(({ provider }) => planOf(personId, provider)) };
    },

    /**
     * What the server tells the relay of how much it is used: its agents and
     * paired phones, and the turns of the last `USAGE_DAYS` days, each on its
     * date on the computer. A server whose owner turned the counts off and on
     * again counts from when they came back on, so it tells nothing of the
     * time they were off.
     */
    counts(): Counts {
      const today = new Date();
      const on = db.prepare("select value from settings where name = 'counts'").get() as { value: string } | undefined;
      const since = Math.max(new Date(today.getFullYear(), today.getMonth(), today.getDate() - USAGE_DAYS + 1).getTime(), Number(on?.value ?? 0));
      return {
        agents: (db.prepare("select count(*) as agents from agents").get() as { agents: number }).agents,
        phones: (db.prepare("select count(*) as phones from devices where kind = 'phone'").get() as { phones: number }).phones,
        turns: db
          .prepare(
            `select date(usage.at / 1000, 'unixepoch', 'localtime') as day, agents.provider, usage.kind, count(*) as turns
               from usage join agents on agents.id = usage.agent_id where usage.at >= ? group by day, agents.provider, usage.kind`,
          )
          .all(since) as Counts["turns"],
      };
    },

    /** Whether the server tells the relay how much it is used, which it does unless its owner turned that off. */
    counting(): boolean {
      return db.prepare("select 1 from settings where name = 'counts' and value = 'off'").get() === undefined;
    },

    /** Turns on or off what the server tells the relay of how much it is used. The setting is `off`, or when the counts came on, in milliseconds since 1970. */
    setCounting(on: boolean): void {
      if (on) db.prepare("update settings set value = ? where name = 'counts' and value = 'off'").run(String(Date.now()));
      else db.prepare("insert or replace into settings (name, value) values ('counts', 'off')").run();
    },

    /** Records that the person has read everything in the chat so far, and says so when that leaves less unread, so their other devices hear of it. Returns the agent as the chat list now shows it. */
    markRead(agentId: string): AgentWithLatest | undefined {
      const shown = agentWithLatest(agentId);
      if (!shown || shown.unread === 0) return shown;
      const readAt = Date.now();
      db.prepare("update agents set read_at = ? where id = ?").run(readAt, agentId);
      const read = withLatest({ ...shown, read_at: readAt });
      changed({ agent: read, deleted: false });
      return read;
    },

    setSession(agentId: string, sessionId: string | null): void {
      db.prepare("update agents set session_id = ? where id = ?").run(sessionId, agentId);
    },

    sentMessage(agentId: string, sendId: string): Message | undefined {
      return one(`select ${MESSAGE} from messages where agent_id = ? and send_id = ?`, agentId, sendId);
    },

    forward(source: Message, recipients: string[], files: Upload[], google: ReadonlySet<string>): void {
      const written: string[] = [];
      const messages: Message[] = [];
      db.exec("begin immediate");
      try {
        const attachments = keepFiles([source.agent_id, ...recipients], files, written);
        for (const peerId of recipients) {
          this.addMessage(source.agent_id, "agent", source.body, "queued", { peerId, requestId: source.id, google }, { attachments, messages });
        }
        db.prepare("update messages set status = 'done', seen_at = ? where id = ?").run(Date.now(), source.id);
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        for (const path of written) rmSync(path, { force: true });
        throw error;
      }
      messageChanged(this.message(source.agent_id, source.id)!);
      for (const message of messages) messageChanged(message);
    },

    /**
     * Saves a message, with any files sent with it written into the agent's
     * `attachments/` folder, and into the other agent's too when the message
     * is between two, at the same path in each. A reply, an ask or a failure
     * notice brings a hidden agent back to the chat list, unless the agent is
     * muted. An update while the agent works doesn't, and neither does what it
     * says to another agent.
     */
    addMessage(agentId: string, sender: Sender, body: string, status: Status, { id = randomUUID(), google, sendId, requestId, files = [], replyTo, jobId, interim = false, ask, question, peerId, switched }: Extras = {}, batch?: { attachments: string[]; messages: Message[] }): Message {
      const attachments = batch?.attachments ?? keepFiles(peerId ? [agentId, peerId] : [agentId], files);
      if (google?.size) {
        for (const path of attachments) {
          trackFile(agentId, path, google);
          if (peerId) trackFile(peerId, path, google);
        }
      }
      const said: Omit<Message, "order"> = {
        ...(google?.size && { google: true as const }),
        id,
        agent_id: agentId,
        sender,
        body,
        attachments,
        status,
        seen_at: null,
        reply_to: replyTo ?? null,
        job_id: jobId ?? null,
        interim,
        ask: ask ?? null,
        question: question ?? null,
        peer_id: peerId ?? null,
        switched: switched ?? null,
        pinned: false,
        created_at: Date.now(),
      };
      const { lastInsertRowid } = db.prepare(`insert into messages (rowid, id, agent_id, sender, body, attachments, status, reply_to, job_id, interim, ask, question, peer_id, switched, created_at, send_id, request_id, google_sources) values (${NEXT_ORDER}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        said.id,
        said.agent_id,
        said.sender,
        said.body,
        JSON.stringify(attachments),
        said.status,
        said.reply_to,
        said.job_id,
        Number(interim),
        said.ask,
        question ? JSON.stringify(question) : null,
        said.peer_id,
        switched ? JSON.stringify(switched) : null,
        said.created_at,
        sendId ?? null,
        requestId ?? null,
        google?.size ? JSON.stringify([...google]) : null,
      );
      const message: Message = { ...said, order: Number(lastInsertRowid) };
      if ((sender === "agent" && !interim && !betweenAgents(message)) || (sender === "sidebots" && status === "failed")) {
        db.prepare("update agents set hidden = 0 where id = ? and muted = 0").run(agentId);
      }
      if (batch) batch.messages.push(message);
      else messageChanged(message);
      return message;
    },

    /**
     * A file the agent names to send with a message, by its path in full or
     * from the agent's home folder, as it is now. Nothing when no file is
     * there, or, for a file that has to be the agent's `own`, when it is
     * outside the agent's home folder. A file of more than `room` bytes is
     * sized and never read, and is answered as too big.
     */
    fileToSend(agentId: string, path: string, room: number, google: Set<string>, own = false): Upload | "too big" | undefined {
      const full = resolve(agentHome(agentId), path);
      const file = statSync(full, { throwIfNoEntry: false });
      if (!file?.isFile()) return undefined;
      const target = realpathSync(full);
      if (existsSync(privateFiles) && target.startsWith(realpathSync(privateFiles) + "/")) return undefined;
      const inside = own && relative(realpathSync(agentHome(agentId)), target);
      if (own && (!inside || inside.startsWith("..") || isAbsolute(inside))) return undefined;
      if (file.size > room) return "too big";
      const managed = /^([^/]+)\/(attachments\/[^/]+)$/.exec(relative(join(realpathSync(home), "agents"), target));
      if (managed) {
        const [, owner, attachment] = managed;
        const tracked = db.prepare("select stamp, sources from google_files where agent_id = ? and path = ?").get(owner, attachment);
        if (tracked && tracked.stamp === fileStamp(owner, attachment)) {
          for (const source of JSON.parse(String(tracked.sources))) google.add(source);
        }
      }
      return { name: basename(full), bytes: readFileSync(target) };
    },

    /** The path of a file in the agent's `attachments/` folder, if it is there. */
    attachment(agentId: string, name: string): string | undefined {
      if (!ATTACHMENT_NAME.test(name)) return undefined;
      const path = join(agentHome(agentId), "attachments", name);
      return statSync(path, { throwIfNoEntry: false })?.isFile() ? path : undefined;
    },

    /** Records that an agent has read these messages, from the person or from another agent, the ones it hadn't yet. */
    markSeen(messageIds: string[]): void {
      const now = Date.now();
      for (const id of messageIds) {
        const read = db.prepare("update messages set status = 'running', seen_at = ? where id = ? and sender != 'sidebots' and status = 'queued'").run(now, id);
        const message = read.changes ? one(`select ${MESSAGE} from messages where id = ?`, id) : undefined;
        if (message) messageChanged(message);
      }
    },

    setStatus(messageId: string, status: Status): void {
      db.prepare("update messages set status = ? where id = ?").run(status, messageId);
      const message = one(`select ${MESSAGE} from messages where id = ?`, messageId);
      if (message) messageChanged(message);
    },

    /** Records where an ask that was waiting now stands. A suggestion the person started waits for its run from then. */
    answerAsk(messageId: string, answer: Exclude<Ask, "waiting">, selected?: string): void {
      const answered = db.prepare(`update messages set ask = ?1, status = iif(?1 = 'allowed' and ${SUGGESTION}, 'queued', status),
        question = iif(?3 is null, question, json_set(question, '$.selected', ?3)) where id = ?2 and ask = 'waiting'`).run(answer, messageId, selected ?? null).changes > 0;
      const message = answered ? one(`select ${MESSAGE} from messages where id = ?`, messageId) : undefined;
      if (message) messageChanged(message);
    },

    /** The suggestions an agent has waiting for the person's answer, oldest first. */
    waitingSuggestions(agentId: string): Message[] {
      return many(`select ${MESSAGE} from messages where agent_id = ? and ${SUGGESTION} and ask = 'waiting' order by rowid`, agentId);
    },

    recentOffers(agentId: string, jobId: string): Message[] {
      return many(`select ${MESSAGE} from messages where agent_id = ? and job_id = ? and ${SUGGESTION} and question is not null order by rowid desc limit 10`, agentId, jobId);
    },

    correctionsSince(offer: Message): Message[] {
      return many(`select ${MESSAGE} from messages where agent_id = ? and sender = 'person' and rowid > ? order by rowid desc limit 10`, offer.agent_id, offer.order).reverse();
    },

    /** New suggestions replace unanswered offers except interrupted work. */
    closeSuggestions(agentId: string): void {
      for (const waiting of this.waitingSuggestions(agentId)) if (!waiting.question?.recovery) this.answerAsk(waiting.id, "unanswered");
    },

    /** The suggestion the person started that has waited longest for its run. */
    nextWork(agentId: string): Message | undefined {
      return one(`select ${MESSAGE} from messages indexed by messages_unfinished where agent_id = ? and ${SUGGESTION} and ${UNFINISHED} and status = 'queued' order by rowid limit 1`, agentId);
    },

    /**
     * A chat, oldest first: everything after a known message, the page before
     * one, or the latest page. With `through` as well as `before`, it is the
     * run from the message `through` names to the one `before` names, both of
     * them in it, or the first `RUN` of it when it is longer. What the agent and another
     * agent said to each other is in both their chats.
     */
    messages(agentId: string, { after, before, through }: { after?: string; before?: string; through?: string } = {}): Message[] {
      const known = "(select rowid from messages where id = ?2)";
      // A limit below zero is no limit.
      if (after) return many(`select ${MESSAGE} from messages where ${pageOfChat(`rowid > ${known}`, "-1")} order by rowid`, agentId, after);
      if (before && through) {
        const from = `(select rowid from messages where ${IN_CHAT} and id = ?3)`;
        return many(`select ${MESSAGE} from messages where ${pageOfChat(`rowid between ${from} and ${known}`, "?4", "oldest")} order by rowid`, agentId, before, through, RUN);
      }
      if (before) return many(`select ${MESSAGE} from messages where ${pageOfChat(`rowid < ${known}`, "?3")} order by rowid`, agentId, before, PAGE);
      return many(`select ${MESSAGE} from messages where ${pageOfChat("true", "?2")} order by rowid`, agentId, PAGE);
    },

    /** A message, if it is in the agent's chat. */
    message(agentId: string, id: string): Message | undefined {
      return one(`select ${MESSAGE} from messages where ${IN_CHAT} and id = ?2`, agentId, id);
    },

    /** What the agent asked other agents and hasn't heard back on, oldest first. */
    asked,

    requestOf(id: string): string | undefined {
      const row = db.prepare("select request_id from messages where id = ?").get(id);
      return row?.request_id ? String(row.request_id) : undefined;
    },

    pendingFor(requestId: string): Message[] {
      return many(`select ${MESSAGE} from messages indexed by messages_unfinished where request_id = ? and ${UNFINISHED}`, requestId);
    },

    /**
     * The latest `limit` of what the agent's own runs, of its jobs and of
     * work the person started, sent that its chat's session hasn't been told
     * of, oldest first. Those runs are sessions of their own, beside the
     * chat's, so the chat's session never saw them.
     */
    sentByRuns(agentId: string, limit: number): Message[] {
      return many(`select ${MESSAGE} from messages indexed by messages_untold where ${UNTOLD} order by rowid desc limit ?2`, agentId, limit).reverse();
    },

    /**
     * Records that the agent's chat's session has been told of what its own
     * runs sent, up to a message in its chat, which `seen_at` then says
     * when. It changes nothing a person sees, so no device is told of it.
     */
    toldOfRuns(agentId: string, messageId: string): void {
      db.prepare(`update messages indexed by messages_untold set seen_at = ?3 where ${UNTOLD} and rowid <= (select rowid from messages where id = ?2)`).run(agentId, messageId, Date.now());
    },

    /** The last few things the person and the agent said to each other before a message, oldest first. */
    messagesBefore(agentId: string, messageId: string, limit: number): Message[] {
      return many(
        `select ${MESSAGE} from messages where sender != 'sidebots' and ${WITH_PERSON} and agent_id = ?1 and rowid < (select rowid from messages where id = ?2)
         order by rowid desc limit ?3`,
        agentId,
        messageId,
        limit,
      ).reverse();
    },

    /** Pins or unpins a message in an agent's chat. */
    pinMessage(agentId: string, messageId: string, pinned: boolean): Message | undefined {
      const updated = one(`update messages set pinned = ?3 where id = ?2 and ${IN_CHAT} returning ${MESSAGE}`, agentId, messageId, pinned ? 1 : 0);
      if (updated) messageChanged(updated, true);
      return updated;
    },

    /** Pinned messages in an agent's chat, newest first. */
    pinnedMessages(agentId: string): Message[] {
      return many(`select ${MESSAGE} from messages where ${IN_CHAT} and pinned = 1 order by rowid desc`, agentId);
    },

    /** All commitments for a person, open/snoozed first ordered by due date then recency. */
    commitments(personId: string): Commitment[] {
      return db
        .prepare(
          `select * from commitments where person_id = ?
           order by case status when 'open' then 0 when 'snoozed' then 1 else 2 end,
                    case when due_at is null then 1 else 0 end,
                    due_at asc,
                    updated_at desc`,
        )
        .all(personId) as Commitment[];
    },

    commitment(personId: string, id: string): Commitment | undefined {
      return db.prepare("select * from commitments where person_id = ? and id = ?").get(personId, id) as Commitment | undefined;
    },

    addCommitment(personId: string, input: CommitmentInput): Commitment {
      const now = Date.now();
      const id = randomUUID();
      const owner: CommitmentOwner = input.owner === "other" ? "other" : "me";
      const row = db
        .prepare(
          `insert into commitments (id, person_id, agent_id, title, owner, counterparty, due_at, status, snoozed_until, notes, source_message_id, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?, ?, 'open', null, ?, ?, ?, ?) returning *`,
        )
        .get(
          id,
          personId,
          input.agent_id ?? null,
          input.title.trim(),
          owner,
          input.counterparty?.trim() || null,
          input.due_at ?? null,
          input.notes?.trim() || null,
          input.source_message_id ?? null,
          now,
          now,
        ) as Commitment;
      changed({ person_id: personId, commitments: true });
      return row;
    },

    updateCommitment(personId: string, id: string, patch: CommitmentPatch): Commitment | undefined {
      const current = db.prepare("select * from commitments where person_id = ? and id = ?").get(personId, id) as Commitment | undefined;
      if (!current) return undefined;
      const title = patch.title !== undefined ? patch.title.trim() : current.title;
      if (!title) return undefined;
      const owner: CommitmentOwner = patch.owner !== undefined ? (patch.owner === "other" ? "other" : "me") : current.owner;
      const status: CommitmentStatus = patch.status !== undefined ? patch.status : current.status;
      const counterparty = patch.counterparty !== undefined ? (patch.counterparty?.trim() || null) : current.counterparty;
      const due_at = patch.due_at !== undefined ? patch.due_at : current.due_at;
      const snoozed_until = status === "snoozed" ? (patch.snoozed_until ?? current.snoozed_until) : null;
      const notes = patch.notes !== undefined ? (patch.notes?.trim() || null) : current.notes;
      const row = db
        .prepare(
          `update commitments set title = ?, owner = ?, counterparty = ?, due_at = ?, status = ?, snoozed_until = ?, notes = ?, updated_at = ?
           where person_id = ? and id = ? returning *`,
        )
        .get(title, owner, counterparty, due_at, status, snoozed_until, notes, Date.now(), personId, id) as Commitment | undefined;
      if (row) changed({ person_id: personId, commitments: true });
      return row;
    },

    deleteCommitment(personId: string, id: string): boolean {
      const ok = db.prepare("delete from commitments where person_id = ? and id = ?").run(personId, id).changes > 0;
      if (ok) changed({ person_id: personId, commitments: true });
      return ok;
    },

    facts(personId: string): Fact[] {
      return db.prepare("select * from facts where person_id = ? order by category asc, lower(key) asc").all(personId) as Fact[];
    },

    setFact(personId: string, input: { category?: FactCategory; key: string; value: string; source_agent_id?: string | null }): Fact {
      const row = db
        .prepare(
          `insert into facts (id, person_id, category, key, value, source_agent_id, updated_at) values (?, ?, ?, ?, ?, ?, ?)
           on conflict(person_id, category, lower(key)) do update set key = excluded.key, value = excluded.value,
           source_agent_id = excluded.source_agent_id, updated_at = excluded.updated_at returning *`,
        )
        .get(randomUUID(), personId, input.category ?? "other", input.key.trim(), input.value.trim(), input.source_agent_id ?? null, Date.now()) as Fact;
      changed({ person_id: personId, facts: true });
      return row;
    },

    updateFact(personId: string, id: string, patch: { category?: FactCategory; key?: string; value?: string }): Fact | "conflict" | undefined {
      const current = db.prepare("select * from facts where person_id = ? and id = ?").get(personId, id) as Fact | undefined;
      if (!current) return undefined;
      const category = patch.category ?? current.category;
      const key = patch.key !== undefined ? patch.key.trim() : current.key;
      const value = patch.value !== undefined ? patch.value.trim() : current.value;
      if (!key || !value) return undefined;
      const conflict = db
        .prepare("select id from facts where person_id = ? and category = ? and lower(key) = lower(?) and id != ?")
        .get(personId, category, key, id) as { id: string } | undefined;
      if (conflict) return "conflict";
      const row = db
        .prepare("update facts set category = ?, key = ?, value = ?, updated_at = ? where person_id = ? and id = ? returning *")
        .get(category, key, value, Date.now(), personId, id) as Fact | undefined;
      if (row) changed({ person_id: personId, facts: true });
      return row;
    },

    deleteFact(personId: string, id: string): boolean {
      const removed = db.prepare("delete from facts where person_id = ? and id = ?").run(personId, id).changes;
      if (removed) changed({ person_id: personId, facts: true });
      return removed > 0;
    },

    matchingMessages(personId: string, words: string[], any = false): Found[] {
      const tokens = words.map((word) => word.replaceAll('"', "")).filter((word) => /[\p{L}\p{N}]/u.test(word));
      if (!tokens.length) return [];
      const query = tokens.slice(0, 32).map((word) => `"${word}"*`).join(any ? " OR " : " ");
      return db
        .prepare(
          `${FOUND}
           from messages_fts join messages on messages.rowid = messages_fts.rowid
           join agents on agents.id = messages.agent_id
           where messages_fts match ? and agents.person_id = ? and messages.sender != 'sidebots'
           order by bm25(messages_fts), messages.rowid desc limit ?`,
        )
        .all(query, personId, SEARCH_LIMIT) as Found[];
    },

    searchMessages(personId: string, text: string): Found[] {
      const trimmed = text.trim().replaceAll("\0", "");
      if (!trimmed) return [];
      const hits = this.matchingMessages(personId, trimmed.split(/\s+/));
      if (hits.length) return hits;
      const pattern = `%${trimmed.replace(/[\\%_]/g, "\\$&")}%`;
      return db
        .prepare(
          `${FOUND}
           from messages join agents on agents.id = messages.agent_id
           where agents.person_id = ?1 and messages.sender != 'sidebots' and (messages.body like ?2 escape '\\' or (messages.attachments != '[]' and messages.attachments like ?2 escape '\\'))
           order by messages.rowid desc limit ?3`,
        )
        .all(personId, pattern, SEARCH_LIMIT) as Found[];
    },

    /** Unified search across messages (FTS5), structured facts, and commitments. */
    searchAll(personId: string, text: string): SearchAll {
      const trimmed = text.trim();
      if (!trimmed) return { messages: [], facts: [], commitments: [] };
      const pattern = `%${trimmed.replace(/[\\%_]/g, "\\$&")}%`;
      const facts = db
        .prepare(
          `select * from facts where person_id = ? and (key like ? escape '\\' or value like ? escape '\\' or category like ? escape '\\')
           order by updated_at desc limit ?`,
        )
        .all(personId, pattern, pattern, pattern, SEARCH_LIMIT) as Fact[];
      const commitments = db
        .prepare(
          `select * from commitments where person_id = ? and (title like ? escape '\\' or coalesce(counterparty, '') like ? escape '\\' or coalesce(notes, '') like ? escape '\\')
           order by case status when 'open' then 0 when 'snoozed' then 1 else 2 end, updated_at desc limit ?`,
        )
        .all(personId, pattern, pattern, pattern, SEARCH_LIMIT) as Commitment[];
      return { messages: this.searchMessages(personId, trimmed), facts, commitments };
    },

    /** The messages from the person that wait for the agent to read them, oldest first. */
    waitingFromPerson(agentId: string, typedOnly = false): Message[] {
      return many(`select ${MESSAGE} from messages where agent_id = ? and sender = 'person' and status = 'queued' ${typedOnly ? "and request_id is null" : ""} order by rowid`, agentId);
    },

    /** The oldest message that waits for the agent's turn: the person's, a fresh start, or another agent's to it. */
    nextQueued(agentId: string): Message | undefined {
      return one(`select ${MESSAGE} from messages where ${FOR_AGENT} and status = 'queued' order by rowid limit 1`, agentId);
    },

    requeueInterrupted(now = Date.now(), offer?: (work: Message, progress?: Message) => void): string[] {
      if (lstatSync(privateFiles, { throwIfNoEntry: false })?.isDirectory()) {
        for (const name of readdirSync(privateFiles)) if (/^[a-f0-9-]{36}$/.test(name)) rmSync(join(privateFiles, name), { force: true });
      }
      db.prepare("update messages set status = iif(switched is null, 'queued', 'done') where status = 'running' and sender = 'sidebots'").run();
      db.prepare("update messages set status = 'failed' where status = 'queued' and request_id in (select id from messages where status = 'running')").run();
      const interrupted = db.prepare("update messages set status = 'failed' where status = 'running' returning agent_id, id, interim, ask").all();
      for (const agentId of new Set(interrupted.map((row) => String(row.agent_id)))) {
        this.addMessage(agentId, "sidebots", "Sidebots stopped during this task. Check what finished before trying again.", "failed");
      }
      for (const row of interrupted) {
        if (!offer || row.interim !== 1 || row.ask !== "allowed") continue;
        const work = this.message(String(row.agent_id), String(row.id));
        if (work?.question?.kind !== "work" || work.question.connection) continue;
        const progress = one(`select ${MESSAGE} from messages where request_id = ? and interim = 1 and ask is null order by rowid desc limit 1`, work.id);
        offer(work, progress);
      }
      db.prepare(`update messages set ask = 'unanswered', status = 'done' where ${SUGGESTION} and (ask = 'waiting' or status = 'queued') and json_extract(question, '$.connection') is not null`).run();
      db.prepare(`update messages set ask = 'unanswered' where ask = 'waiting' and not ${SUGGESTION}`).run();
      for (const row of db.prepare("select * from jobs where last_run_status = 'running'").all() as JobRow[]) {
        const job = toJob(row);
        db.prepare("update messages set status = 'failed' where status = 'queued' and request_id = ?").run(jobRunId(job));
        const next = job.next_at ?? nextScheduledRun(job, now, job.meeting_minutes ? this.lastCheck(job.id)?.at : undefined);
        this.jobEnded(job.id, "Sidebots stopped while it ran. Check what finished before running it again.", next);
      }
      // A message one agent sent another waits in the other's queue. A suggestion the person started waits in its own agent's.
      const rows = db.prepare("select distinct iif(ask is null, coalesce(peer_id, agent_id), agent_id) as agent_id from messages where status = 'queued'").all() as { agent_id: string }[];
      return rows.map((row) => row.agent_id);
    },

    /** Makes a code that pairs one device as the person, once, within `life` milliseconds, which is ten minutes unless one is given. Returns the code and when it expires. */
    addPairing(personId: string, life = PAIRING_MS, local = false): { code: string; expiresAt: number } {
      const now = Date.now();
      db.prepare("delete from pairings where expires_at <= ?").run(now);
      const code = secret();
      const expiresAt = now + life;
      db.prepare("insert into pairings (code_hash, person_id, expires_at, local) values (?, ?, ?, ?)").run(hashOf(code), personId, expiresAt, Number(local));
      return { code, expiresAt };
    },

    /**
     * Pairs a device that brings a pairing code, and uses the code up. A device
     * that pairs again brings the hash of the key it had as `replaces`, and
     * this pairing takes that one's place. Returns the key the device sends
     * with every request from then on and the key a phone's notifications are
     * encrypted with, or nothing when the code is unknown, used or too old.
     */
    pair(code: string, name: string, kind: DeviceKind, replaces?: string): { key: string; notificationKey: string } | undefined {
      const pairing = db.prepare("delete from pairings where code_hash = ? returning person_id, expires_at, local").get(hashOf(code)) as
        | { person_id: string; expires_at: number; local: number }
        | undefined;
      if (!pairing || pairing.expires_at <= Date.now()) return undefined;
      if (replaces) db.prepare("delete from devices where key_hash = ? and person_id = ? and kind = ?").run(replaces, pairing.person_id, kind);
      const key = secret();
      // The server encrypts with this one, so it keeps the key itself. The phone reads it in base64.
      const notificationKey = randomBytes(32).toString("base64");
      db.prepare("insert into devices (id, person_id, name, kind, key_hash, notification_key, paired_at, remote) values (?, ?, ?, ?, ?, ?, ?, ?)").run(
        randomUUID(),
        pairing.person_id,
        name,
        kind,
        hashOf(key),
        notificationKey,
        Date.now(),
        Number(kind === "desktop" && !pairing.local),
      );
      return { key, notificationKey };
    },

    /** Every paired device, the first to pair first. */
    devices(): Device[] {
      return (db.prepare("select id, person_id, name, kind, paired_at, remote from devices order by rowid").all() as DeviceRow[]).map(toDevice);
    },

    isPaired(device: Device): boolean {
      return paired.get(device.id, device.person_id) !== undefined;
    },

    /** Unpairs a device, which is refused from its next request. Returns the device, or nothing when no device has the id. */
    removeDevice(id: string): Device | undefined {
      return db.prepare("delete from devices where id = ? returning id, person_id, name, kind, paired_at").get(id) as Device | undefined;
    },

    /** The paired device that holds this key. */
    deviceByKey(key: string): Device | undefined {
      const row = db.prepare("select id, person_id, name, kind, paired_at, remote from devices where key_hash = ?").get(hashOf(key)) as DeviceRow | undefined;
      return row && toDevice(row);
    },

    /** Remembers where Apple delivers a phone's notifications. A token another paired phone held becomes this one's. */
    setPushToken(deviceId: string, push: PushToken): void {
      clearPushToken.run(push.token);
      db.prepare("update devices set push_token = ?, environment = ?, app = ? where id = ?").run(push.token, push.environment, push.app ?? null, deviceId);
    },

    /** Where Apple delivers the notifications of the person's phones, for the phones that allow them, with each phone's notification key. */
    pushTargetsFor(personId: string): PushTarget[] {
      return db
        .prepare("select push_token as token, environment, app, notification_key as notificationKey from devices where person_id = ? and push_token is not null")
        .all(personId)
        .map(({ app, ...target }) => (app === null ? target : { ...target, app })) as PushTarget[];
    },

    pauseNotifications(deviceId: string): void {
      db.prepare("update devices set push_token = null, environment = null, app = null where id = ?").run(deviceId);
      db.prepare("delete from activities where device_id = ?").run(deviceId);
    },

    /** Forgets a token Apple no longer delivers to. The phone stays paired. */
    clearPushToken(token: string): void {
      clearPushToken.run(token);
    },

    /** Remembers where Apple delivers to the Live Activity a phone shows for a working agent. A phone shows one for an agent at a time, so a new one takes the last one's place. */
    setActivityToken(deviceId: string, agentId: string, push: PushToken): void {
      db.prepare(
        "insert into activities (device_id, agent_id, token, environment, app) values (?1, ?2, ?3, ?4, ?5) on conflict (device_id, agent_id) do update set token = ?3, environment = ?4, app = ?5",
      ).run(deviceId, agentId, push.token, push.environment, push.app ?? null);
    },

    /** Where Apple delivers to the Live Activities phones show for an agent. It forgets them as it answers, since each ends with the one push its token is for. */
    endActivities(agentId: string): PushToken[] {
      return db
        .prepare("delete from activities where agent_id = ? returning token, environment, app")
        .all(agentId)
        .map(({ app, ...target }) => (app === null ? target : { ...target, app })) as PushToken[];
    },

    /** Keeps how this server is known to the relay, readable only by the server's user account. */
    setMachine(machine: Machine): void {
      machineFile.write(machine);
    },

    machine,

    close(): void {
      db.close();
    },
  };
}

export type Store = ReturnType<typeof openStore>;
