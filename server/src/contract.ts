// The shapes the server sends over HTTP, and how they read in words. The
// mobile app imports this file, so it imports nothing.

/**
 * The version of this contract. It goes up when a change means an older app
 * or server can't work with a newer one. The server sends it on every
 * response in the `Sidebots-Contract` header, and the app compares it with
 * its own. The app sends its own in the same header, and the server refuses
 * to pair an app on another version.
 */
export const CONTRACT_VERSION = 15;
export const CONTRACT_HEADER = "Sidebots-Contract";
export const KEY_TIMEOUT_MS = 30_000;

export type Sender = "person" | "agent" | "sidebots";
export type Status = "queued" | "running" | "done" | "failed";
/**
 * Where an ask stands. An agent asks before it does something its provider's
 * safety check won't decide by itself. The ask is `waiting` until the person
 * answers, then `allowed` or `refused`. It is `unanswered` when the agent
 * stopped waiting first: the person took too long or sent a message instead,
 * or the turn ended. An ask for a connection is `allowed` once the person has
 * signed in to it. A suggestion waits on no turn, so it is `waiting` until
 * the person starts it, which is `allowed`, or says not now, which is
 * `refused`. It is `unanswered` once the agent's next suggestions take its
 * place.
 */
export type Ask = "waiting" | "allowed" | "refused" | "unanswered";
export const APPROVAL_MODES = {
  supervised: { name: "Supervised", description: "Ask for each browser step and app change. Ignore saved permissions." },
  auto: { name: "Auto", description: "Browse approved sites and prepare drafts. Ask before changes unless you’ve given permission." },
  full: { name: "Full access", description: "Use the browser and connected tools without asking, including sending and deleting in scheduled jobs." },
} as const;
export type ApprovalMode = keyof typeof APPROVAL_MODES;
export type Approval = { key: string; label: string; connection?: ConnectionId; account?: string };
export type AskReply = boolean | { remember: true } | { choice: string } | { secret: string };
/**
 * What an agent asks to do, in the parts a person reads to decide. `kind` is
 * what sort of thing it is, and `title` says that in words, as "Run a
 * command". `what` is this one thing in plain words: for a command, the
 * agent's own account of what it does. `facts` are the short details that
 * matter, each a label and its value, as where a file is or who an email
 * goes to. `detail` is the thing itself, such as the command or the change,
 * which Allow lets happen in full. `text` is what a message the ask would
 * send says, as an email's own words: the card shows it under the facts,
 * which then say the rest of the detail. `why` is the provider's reason for not
 * deciding this one by itself. An agent that needs one of the person's apps
 * asks for it the same way: the `kind` is `connection`, `connection` is the
 * app, and the person says yes by signing in to it. An agent that offers to
 * do a piece of work suggests it the same way: the `kind` is `work`, `what`
 * names the work, `why` is the agent's reason for offering it now, `detail`
 * is what the agent will do, and the person says yes by starting it. One
 * with `takeover` hands the person the shared browser: they say yes by
 * handing it back.
 */
export type Question = {
  kind: "command" | "page" | "file" | "tool" | "connection" | "work" | "choice" | "secret";
  options?: string[];
  fixedOptions?: boolean;
  selected?: string;
  title: string;
  what: string;
  facts: [label: string, value: string][];
  detail: string;
  text?: string;
  why?: string;
  recovery?: boolean;
  connection?: Connection;
  takeover?: boolean;
  remember?: string;
};

/** Text as a markdown code block. The fence is longer than any run of backticks inside it, so nothing in the text can close it. */
export function fenced(text: string): string {
  const fence = "`".repeat((text.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length + 1), 3));
  return `${fence}\n${text}\n${fence}`;
}

export type Message = {
  google?: true;
  id: string;
  agent_id: string;
  sender: Sender;
  body: string;
  /** Files sent with the message, as paths inside the agent's home folder. */
  attachments: string[];
  /**
   * For a message from a person: `queued` until the agent reads it, `running`
   * once it has, then `done` when it has answered or the person stopped it.
   * `failed` when its turn failed, or was stopped before the agent read it.
   * For a fresh start, the state of replacing the session. A failure notice
   * is `failed`. For a suggestion the person started, the state of the work:
   * `queued` until its run begins, `running` while it goes, then `done`, or
   * `failed` when the run failed or the person stopped it.
   */
  status: Status;
  /** When the agent read a message from the person, or null before it has. For a message one of the agent's own runs sent, when its chat's session was told of it. */
  seen_at: number | null;
  /** The earlier message this one answers, when the person replied to one. */
  reply_to: string | null;
  /** What the agent was running by itself when it sent this: one of its jobs, or work the person started, by the id of its suggestion. */
  job_id: string | null;
  /** A message that arrives quietly: an update the agent sent while still working, or a suggestion. It notifies nobody and doesn't count as unread; the reply it comes with does. */
  interim: boolean;
  /** For a message in which the agent asks before it does something, where the ask stands. Null for every other message. */
  ask: Ask | null;
  /** What an ask asks, which the phone draws as its card. The message's `body` says the same in words. Null for every other message. */
  question: Question | null;
  /**
   * The other agent, for a message that is between two of the person's
   * agents and so shows in both their chats. On a message one agent sent
   * another, it is the agent the message is for. The message waits in that
   * agent's queue, its `status` says whether that agent has read and answered
   * it, and an answer names what it answers in `reply_to`. On an ask, it is
   * the agent whose message the asking agent was working on. Null for a
   * message between an agent and the person.
   */
  peer_id: string | null;
  /**
   * For a notice that the agent answers with something else from here on:
   * what it answered with before and what it answers with now. The notice is
   * `running` while the agent hands over to another provider, and `done` once
   * the change is in effect. The message's `body` says the same in words.
   * Null for every other message.
   */
  switched: Switched | null;
  /** Whether the person pinned this message for quick reference. */
  pinned?: boolean;
  /** Its place among the messages on the computer. A message made later has a higher one, whatever the clock said when each was made. */
  order: number;
  created_at: number;
};

/**
 * The most one message carries in files, in bytes, whoever sends it. It is
 * under the 100 MB Cloudflare takes in one request, which is how the
 * person's files reach the server.
 */
export const MESSAGE_BYTES = 95 * 1024 * 1024;

/**
 * The programs an agent can run on, by id. Each has the name the apps show,
 * the logo of whoever makes its models, the models it answers with and how
 * hard it can think before it answers, each by the id its driver knows it by
 * and the name the app shows, and what a new agent starts on. A more capable
 * model and more effort are slower and use more of the person's plan or API
 * credit. The efforts are every level the provider has, lowest first, and a
 * model that hasn't the agent's runs at the highest it has. `fast` are the
 * models with a fast mode, which answers sooner and uses more of the plan or
 * credit. `instructions` is the file in the agent's folder that the program
 * reads the agent's instructions from.
 */
export const PROVIDERS = {
  claude: {
    name: "Claude Code",
    logo: { color: "#D97757", path: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" },
    models: { fable: "Claude Fable 5.2", opus: "Claude Opus 5.5", sonnet: "Claude Sonnet 5.5", haiku: "Claude Haiku 5.5" },
    efforts: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" },
    model: "opus",
    effort: "medium",
    fast: ["fable", "opus"],
    instructions: "CLAUDE.md",
  },
  codex: {
    name: "Codex",
    logo: { color: null, path: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" },
    models: { astra: "GPT-6.3 Astra", sol: "GPT-6.2 Sol", terra: "GPT-6.1 Terra", luna: "GPT-6 Luna" },
    efforts: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra" },
    model: "sol",
    effort: "medium",
    fast: ["astra", "sol", "terra", "luna"],
    instructions: "AGENTS.md",
  },
} as const;
export type Provider = keyof typeof PROVIDERS;
export type Model = string;
export type Catalog = { models: Record<Model, string>; model: Model; fast: readonly Model[] };
export type Catalogs = Partial<Record<Provider, Catalog>>;
export type Diagnostics = {
  at: number;
  uptime: number;
  memory: number;
  database: number;
  reclaimable: number;
  available: number;
  canCompact: boolean;
  active: { id: string; agent: string; provider: Provider; kind: "Chat" | "Job" | "Suggestion"; started: number; waiting: boolean; stopping: boolean }[];
  failures: { id: string; agent: string; at: number; reason: string }[];
};
export type ProgramUpdate = { provider: Provider; installed: string | null; latest: string | null; supported: boolean; available: boolean };

export function catalogFor(provider: Provider, catalogs?: Catalogs): Catalog {
  return catalogs?.[provider] ?? PROVIDERS[provider];
}

export type Effort = { [P in Provider]: keyof (typeof PROVIDERS)[P]["efforts"] }[Provider];
/** What a provider offers, read for an agent whichever provider it runs on: its name, its logo, the names the app shows for its models and efforts, and its models with a fast mode. */
export type Offered = Catalog & { name: string; logo: Logo; efforts: Partial<Record<Effort, string>> };

/**
 * A brand's mark: one shape in a box 24 by 24, as Simple Icons draws a
 * brand's, and the brand's colour. A mark with no colour of its own, as a
 * black one, takes the colour of the text around it, so it shows in light
 * and dark.
 */
export type Logo = { path: string; color: string | null };

/**
 * The apps outside Sidebots that a person's agents can use as them, by id.
 * Each has the name the apps show, its logo, and what connecting it lets the
 * agents do. A person connects one once, by signing in to it, and all their
 * agents have it, whichever provider each runs on.
 */
export const CONNECTIONS = {
  gmail: {
    name: "Gmail",
    kind: "oauth" as const,
    allows: "Your agents can search, read, draft, triage and send your mail, and list attachments.",
    logo: { color: "#EA4335", path: "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z" },
  },
  calendar: {
    name: "Google Calendar",
    kind: "oauth" as const,
    allows: "Your agents can read your calendars, and add, change and remove their events.",
    logo: { color: "#4285F4", path: "M18.316 5.684H24v12.632h-5.684V5.684zM5.684 24h12.632v-5.684H5.684V24zM18.316 5.684V0H1.895A1.894 1.894 0 0 0 0 1.895v16.421h5.684V5.684h12.632zm-7.207 6.25v-.065c.272-.144.5-.349.687-.617s.279-.595.279-.982c0-.379-.099-.72-.3-1.025a2.05 2.05 0 0 0-.832-.714 2.703 2.703 0 0 0-1.197-.257c-.6 0-1.094.156-1.481.467-.386.311-.65.671-.793 1.078l1.085.452c.086-.249.224-.461.413-.633.189-.172.445-.257.767-.257.33 0 .602.088.816.264a.86.86 0 0 1 .322.703c0 .33-.12.589-.36.778-.24.19-.535.284-.886.284h-.567v1.085h.633c.407 0 .748.109 1.02.327.272.218.407.499.407.843 0 .336-.129.614-.387.832s-.565.327-.924.327c-.351 0-.651-.103-.897-.311-.248-.208-.422-.502-.521-.881l-1.096.452c.178.616.505 1.082.977 1.401.472.319.984.478 1.538.477a2.84 2.84 0 0 0 1.293-.291c.382-.193.684-.458.902-.794.218-.336.327-.72.327-1.149 0-.429-.115-.797-.344-1.105a2.067 2.067 0 0 0-.881-.689zm2.093-1.931l.602.913L15 10.045v5.744h1.187V8.446h-.827l-2.158 1.557zM22.105 0h-3.289v5.184H24V1.895A1.894 1.894 0 0 0 22.105 0zm-3.289 23.5l4.684-4.684h-4.684V23.5zM0 22.105C0 23.152.848 24 1.895 24h3.289v-5.184H0v3.289z" },
  },
  drive: {
    name: "Google Drive",
    kind: "oauth" as const,
    allows: "Your agents can search, read, download and create files in Google Drive, and edit cells with approval in Google Sheets authorized for Sidebots.",
    logo: { color: "#4285F4", path: "M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z" },
  },
  notion: {
    name: "Notion",
    kind: "oauth" as const,
    allows: "Your agents can search and read your Notion, and add to it and change it.",
    logo: { color: null, path: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z" },
  },
  outlook: {
    name: "Microsoft 365 Outlook",
    kind: "oauth" as const,
    allows: "Your agents can search and read work email, save attachments, read your calendar and check shared free/busy times.",
    logo: { color: "#0078D4", path: "M2 4h20v2l-10 7L2 6zM2 8l10 7 10-7v12H2z" },
  },
  apple_calendar: {
    name: "Apple Calendar",
    kind: "local" as const,
    allows: "Allow full access on the Mac. Your agents can read all calendars synced here, including iCloud and Google, check busy times and add, move and remove single events.",
    logo: { color: "#FF3B30", path: "M6 1h2v3h8V1h2v3h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2zM4 9v11h16V9H4zm3 2h4v3H7zm6 0h4v3h-4zm-6 5h4v2H7z" },
  },
  reminders: {
    name: "Apple Reminders",
    kind: "local" as const,
    allows: "Your agents can read, add and complete reminders on this Mac.",
    logo: { color: "#007AFF", path: "M4 6a2 2 0 1 1 4 0 2 2 0 0 1-4 0zm6-1h10a1 1 0 1 1 0 2H10a1 1 0 1 1 0-2zm-6 7a2 2 0 1 1 4 0 2 2 0 0 1-4 0zm6-1h10a1 1 0 1 1 0 2H10a1 1 0 1 1 0-2zm-6 7a2 2 0 1 1 4 0 2 2 0 0 1-4 0zm6-1h10a1 1 0 1 1 0 2H10a1 1 0 1 1 0-2z" },
  },
  notes: {
    name: "Apple Notes",
    kind: "local" as const,
    allows: "Your agents can search, read and create notes in Apple Notes on this Mac.",
    logo: { color: "#F5B800", path: "M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 5v13h14V7H5zm2 3h10v1.5H7V10zm0 3.5h10V15H7v-1.5zm0 3.5h6.5v1.5H7V17z" },
  },
  contacts: {
    name: "Apple Contacts",
    kind: "local" as const,
    allows: "Your agents can search your Apple Contacts on this Mac for emails, phones and details.",
    logo: { color: "#8E8E93", path: "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.42 0-8 2.24-8 5v1.5A1.5 1.5 0 0 0 5.5 22h13a1.5 1.5 0 0 0 1.5-1.5V19c0-2.76-3.58-5-8-5z" },
  },
  workbook: {
    name: "Excel workbook",
    kind: "local" as const,
    allows: "Choose one .xlsx file on this Mac, including a Google Drive synced file. Agents can read it and ask before changing cells.",
    logo: { color: "#217346", path: "M3 3h18v18H3zM5 5v3h14V5zm0 5v3h5v-3zm7 0v3h7v-3zm-7 5v4h5v-4zm7 0v4h7v-4z" },
  },
} as const;
export type Connection = keyof typeof CONNECTIONS;
/**
 * The id of a connection a person added themselves: a remote tool server, as
 * MCP has them, that Sidebots knows only by its address.
 */
export type ServerId = `mcp-${string}`;
export type ConnectionId = Connection | ServerId;
export const isServer = (id: string): id is ServerId => id.startsWith("mcp-");
/** The longest name a person gives a server, in characters. */
export const SERVER_NAME_CHARS = 40;
/** The mark of a server a person added, a plug in the colour of the text around it. */
export const SERVER_LOGO: Logo = { color: null, path: "M8 2a1 1 0 0 1 1 1v4h6V3a1 1 0 1 1 2 0v4h1a1 1 0 0 1 1 1v3a7 7 0 0 1-6 6.93V21a1 1 0 1 1-2 0v-3.07A7 7 0 0 1 5 11V8a1 1 0 0 1 1-1h1V3a1 1 0 0 1 1-1z" };
export type ConnectionKind = (typeof CONNECTIONS)[Connection]["kind"] | "server";
export type ConnectedAccount = { account: string; problem?: string };
/**
 * A connection as the app lists it, with its name, its logo and what it
 * allows, so an app lists one it has never heard of. `account` is the primary
 * account the person connected it as, or null while it isn't connected.
 * `accounts` holds all connected accounts for multi-account OAuth apps. A
 * server the person added has the host it is at as its account, once the
 * person has signed in or when it needs no sign-in.
 */
export type Connected = {
  connection: ConnectionId;
  name: string;
  allows: string;
  logo: Logo;
  kind: ConnectionKind;
  account: string | null;
  accounts: ConnectedAccount[];
  available?: boolean;
};
export type SignIn = { url: string; redirect: string };
export const GOOGLE_CLIENT = "161867342001-s22m1k5cbkf1vg7s9qhsb66cqhs12ehh.apps.googleusercontent.com";
export const SIGN_IN_MS = 10 * 60_000;
/** Where a sign-in comes back to with an app that has no address of its own for Sidebots. Every build of either app takes it. */
export const SIGN_IN_REDIRECT = "app.sidebots:/oauth2redirect";
export const SIGN_IN = {
  google: {
    name: "Google",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    redirect: (client: string) => `${client.split(".").reverse().join(".")}:/oauth2redirect`,
    issuer: "https://accounts.google.com",
  },
  microsoft: {
    name: "Microsoft",
    authorize: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    redirect: () => "app.sidebots://oauth2redirect",
    issuer: "https://login.microsoftonline.com/organizations/v2.0",
  },
  notion: {
    name: "Notion",
    authorize: "https://mcp.notion.com/authorize",
    redirect: () => SIGN_IN_REDIRECT,
    issuer: "https://mcp.notion.com",
  },
};

export function signInProvider(connection: Connection) {
  if (connection === "outlook") return SIGN_IN.microsoft;
  if (connection === "notion") return SIGN_IN.notion;
  return SIGN_IN.google;
}

/**
 * Checks a sign-in's page before an app opens it, and answers its state. The
 * page of an app of `CONNECTIONS` is that app's maker's own. The page of a
 * server the person added can be any https one. Without a `connection` the
 * page may be any of these.
 */
export function signInState({ url, redirect }: SignIn, connection?: ConnectionId): string {
  const page = new URL(url);
  const provider = connection === undefined ? Object.values(SIGN_IN).find((each) => url.startsWith(`${each.authorize}?`)) : isServer(connection) ? undefined : signInProvider(connection);
  const at = provider?.authorize ?? `https://${page.host}${page.pathname}`;
  const one = (name: string) => page.searchParams.getAll(name).length === 1 ? page.searchParams.get(name) : null;
  const client = one("client_id");
  const state = one("state");
  if (!url.startsWith(`${at}?`) || page.hash ||
      !client || (provider === SIGN_IN.google && !/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(client)) ||
      redirect !== (provider?.redirect(client) ?? SIGN_IN_REDIRECT) || one("redirect_uri") !== redirect || !state ||
      one("response_type") !== "code" || one("code_challenge_method") !== "S256" || !one("code_challenge")) {
    throw new Error("Sidebots couldn't verify the sign-in page. Start again.");
  }
  return state;
}

export function signInReply(url: string, redirect: string, state: string): URLSearchParams {
  const back = new URL(url).searchParams;
  if (!url.startsWith(`${redirect}?`) || url.includes("#") || back.getAll("state").length !== 1 || back.get("state") !== state ||
      back.getAll("code").length > 1 || back.getAll("error").length > 1 || back.has("code") === back.has("error")) {
    throw new Error("This reply doesn't match the sign-in you started. Try again.");
  }
  return back;
}

/**
 * `fast` has the agent answer in its provider's fast mode, on a model that
 * has one. `read_at` is the time up to which the person has read the chat. A
 * `muted` agent sends no notifications. A `hidden` one is kept off the chat
 * list until it next has something to say. `color` fills the person's
 * messages in the agent's chat, as `#RRGGBB`; null takes the colour of its
 * avatar. `ran_on` is what the agent's last turn ran on, which its session
 * is on, and null before its first turn. `chat_changes` counts each time a
 * message in its chat was added, changed or removed, so a device that kept
 * the chat at one count knows it is as the computer has it while the count
 * stays.
 */
export type Agent = {
  id: string;
  person_id: string;
  name: string;
  avatar_id: string;
  provider: Provider;
  model: Model;
  effort: Effort;
  fast: boolean;
  ran_on: Selection | null;
  muted: boolean;
  hidden: boolean;
  color: string | null;
  allowed_connections: ConnectionId[] | null;
  approval_mode?: ApprovalMode;
  approvals?: Approval[];
  session_id: string | null;
  read_at: number;
  chat_changes: number;
  created_at: number;
};
/**
 * What an agent answers with: the provider it runs on, one of the provider's
 * models, how hard it thinks before it answers, and whether it answers in
 * the provider's fast mode.
 */
export type Selection = Pick<Agent, "provider" | "model" | "effort" | "fast">;
/** A change of what an agent answers with. */
export type Switched = { from: Selection; to: Selection };

/** What an agent answers with, apart from the rest of it. */
export const selectionOf = ({ provider, model, effort, fast }: Selection): Selection => ({ provider, model, effort, fast });

/** The effort an agent moved to `provider` keeps: its own, when that provider has it, and otherwise the provider's default. */
export function effortMoved(provider: Provider, effort: Effort): Effort {
  return Object.hasOwn(PROVIDERS[provider].efforts, effort) ? effort : PROVIDERS[provider].effort;
}

/** Whether a selection answers in its provider's fast mode, which only a model that has one does. */
export function runsFast({ provider, model, fast }: Selection, catalogs?: Catalogs): boolean {
  return fast && catalogFor(provider, catalogs).fast.includes(model);
}

/** Whether two selections answer alike: on the same provider and model, at the same effort and speed. */
export function sameSelection(one: Selection, other: Selection, catalogs?: Catalogs): boolean {
  return one.provider === other.provider && one.model === other.model && one.effort === other.effort && runsFast(one, catalogs) === runsFast(other, catalogs);
}

/**
 * A selection in the words the apps show: its model, its effort, and "Fast"
 * when it answers in fast mode. Beside `other`, the selection it changed
 * from or to, it is only the parts the two differ in, where a speed that
 * changed is "Standard" or "Fast". On another provider than `other` it is
 * all of it, which goes with that provider's logo.
 */
export function selectionWords(selection: Selection, other?: Selection, catalogs?: Catalogs): string[] {
  const { efforts, models }: Offered = PROVIDERS[selection.provider];
  const current = catalogFor(selection.provider, catalogs).models;
  const all = other === undefined || other.provider !== selection.provider;
  const fast = runsFast(selection, catalogs);
  return [
    ...(all || other.model !== selection.model ? [current[selection.model] ?? models[selection.model] ?? selection.model] : []),
    ...(all || other.effort !== selection.effort ? [efforts[selection.effort] ?? selection.effort] : []),
    ...(all ? (fast ? ["Fast"] : []) : runsFast(other, catalogs) !== fast ? [fast ? "Fast" : "Standard"] : []),
  ];
}

/**
 * An agent as the chat list shows it. `working` is true while it has a turn
 * queued or running in its chat. `work` is what it does beside the chat: the
 * suggestions the person started that haven't ended, the one its run is on
 * first. `unread` counts the replies, the asks still waiting but for suggestions, and
 * the failure notices the person hasn't read. `latest` and `unread` leave out what agents say to
 * each other. `waiting_on` is the agent it asked something and hasn't heard
 * back from, when there is one. `attention` is the oldest open decision or the
 * latest unread failure. `result` is the latest reply to the person.
 * `next_job` and `failed_job` cover enabled jobs. A paused job may still be running.
 */
export type AgentWithLatest = Agent & {
  latest: Message | null;
  working: boolean;
  work: Message[];
  unread: number;
  waiting_on: string | null;
  attention?: Message | null;
  result?: Message | null;
  has_jobs?: boolean;
  running_job?: Job | null;
  next_job?: Job | null;
  failed_job?: Job | null;
};

/** Whether a message is a suggestion: work the agent offers to do, which the person starts. */
export const isSuggestion = (message: Pick<Message, "question">): boolean => message.question?.kind === "work";

/** Whether an agent waits on the person's answer to an ask in a chat's messages, with a turn of the chat's held open for it. A suggestion holds no turn, and an ask one of the agent's own runs raised holds that run. */
export const asksPerson = (agentId: string, messages: Message[]): boolean => messages.some((message) => message.ask === "waiting" && message.agent_id === agentId && message.job_id === null && !isSuggestion(message));

/** Whether a message is one agent's to another, which the person can read and nobody is notified of. */
export const betweenAgents = (message: Pick<Message, "peer_id" | "ask">): boolean => message.peer_id !== null && message.ask === null;

/**
 * Whether the person is told of a message as it comes: an agent's reply or
 * an ask still waiting, or a notice that a turn failed. An update while the
 * agent works, a suggestion, an ask's answer and what one agent says to
 * another tell nobody.
 */
export function notifies(message: Pick<Message, "sender" | "interim" | "ask" | "peer_id" | "status">): boolean {
  const answered = message.ask !== null && message.ask !== "waiting";
  return (message.sender === "agent" && !message.interim && !answered && !betweenAgents(message)) || (message.sender === "sidebots" && message.status === "failed");
}

/**
 * How long a device waits before it notifies of a message, in milliseconds,
 * and it notifies only of one still unread by then. The device the person is
 * reading the chat on marks it read well within that, so no other device of
 * theirs sounds for it.
 */
export const NOTIFY_AFTER_MS = 2_000;

/**
 * The exchanges in a chat's messages, each oldest first: what two of the
 * person's agents asked and answered each other, one thing after another.
 * An exchange ends when the person sends a message or the chat's agent gives
 * them a reply, its own or a job's, so what either agent asks next begins
 * another. An answer belongs with what it answers, whenever it comes.
 */
export function exchanges(messages: Message[]): Message[][] {
  const all: Message[][] = [];
  // The exchange still going between each two agents, and the one each thing asked is in.
  const going = new Map<string, Message[]>();
  const holding = new Map<string, Message[]>();
  for (const message of messages) {
    if (!betweenAgents(message)) {
      // An update from an agent that waits, an ask for the person's OK and a notice come in the middle of an exchange.
      if (message.sender !== "sidebots" && !message.interim && message.ask === null) going.clear();
      continue;
    }
    if (message.reply_to) {
      holding.get(message.reply_to)?.push(message);
      continue;
    }
    const pair = [message.agent_id, message.peer_id].sort().join(" ");
    let exchange = going.get(pair);
    if (!exchange) {
      exchange = [];
      going.set(pair, exchange);
      all.push(exchange);
    }
    exchange.push(message);
    holding.set(message.id, exchange);
  }
  return all;
}

/** The state an agent's avatar acts out: working while it has a turn or work the person started, then failed when its last turn failed, replied while a reply waits to be read, and resting otherwise. */
export function avatarStateOf(agent: AgentWithLatest): AvatarState {
  if (agent.working || agent.work.length > 0) return "working";
  if (agent.latest?.sender === "sidebots" && agent.latest.status === "failed") return "failed";
  if (agent.unread > 0) return "replied";
  return "resting";
}
/** A message found by a search, with the name of the agent whose chat it is in. */
export type Found = { id: string; agent_id: string; agent: string; sender: Sender; body: string; created_at: number };

export type CommitmentOwner = "me" | "other";
export type CommitmentStatus = "open" | "done" | "snoozed";
export type Commitment = {
  id: string;
  person_id: string;
  agent_id: string | null;
  title: string;
  owner: CommitmentOwner;
  counterparty: string | null;
  due_at: number | null;
  status: CommitmentStatus;
  snoozed_until: number | null;
  notes: string | null;
  source_message_id: string | null;
  created_at: number;
  updated_at: number;
};
export function commitmentStatus(item: Commitment, now = Date.now()): CommitmentStatus {
  return item.status === "snoozed" && (item.snoozed_until ?? 0) <= now ? "open" : item.status;
}
export type CommitmentInput = {
  title: string;
  owner?: CommitmentOwner;
  counterparty?: string | null;
  due_at?: number | null;
  notes?: string | null;
  agent_id?: string | null;
  source_message_id?: string | null;
};
export type CommitmentPatch = Partial<Pick<Commitment, "title" | "owner" | "counterparty" | "due_at" | "status" | "snoozed_until" | "notes">>;

export const FACT_CATEGORIES = {
  preference: "Preferences",
  person: "People",
  project: "Projects",
  routine: "Routines",
  other: "Other",
} as const;
export type FactCategory = keyof typeof FACT_CATEGORIES;
export type Fact = {
  id: string;
  person_id: string;
  category: FactCategory;
  key: string;
  value: string;
  source_agent_id: string | null;
  updated_at: number;
};
export type SearchAll = { messages: Found[]; facts: Fact[]; commitments: Commitment[] };
export type CustomSchedule = {
  type: "custom";
  unit: "day" | "week" | "month" | "year";
  interval: number;
  start: string;
  time: string;
  weekdays?: number[];
  on?: { day: number } | { ordinal: 1 | 2 | 3 | 4 | -1; weekday: number | "weekday" | "day" };
  weekend?: "previous" | "next" | "nearest";
  until?: string;
  count?: number;
};
/**
 * What starts a job that keeps no time: a file added to a folder on the
 * computer, by the folder's path, or a call to the job's own webhook. `filter`
 * keeps the webhook to calls whose body has the values it names, as
 * `webhookFilter` reads them.
 */
export type EventSchedule = { type: "folder"; path: string } | { type: "webhook"; filter?: string };
export type Schedule = { type: "every"; minutes: number } | { type: "daily"; time: string; weekdays?: number[] } | { type: "once"; at: number } | CustomSchedule | EventSchedule;
/** Whether a job starts when something arrives, and not at a time. */
export const startsOnEvent = (schedule: Schedule): schedule is EventSchedule => schedule.type === "folder" || schedule.type === "webhook";
/** Where a job's runs stand: it hasn't run, it runs now, or how its last run ended. */
export type JobRun = "never" | "running" | "succeeded" | "failed";
/** Where a job's runs stand, in words. */
export const JOB_RUN: Record<JobRun, string> = { never: "Never run", running: "Running", succeeded: "Succeeded", failed: "Failed" };
/**
 * Work an agent does by itself. `title` names it, `what` is the agent's own
 * instructions for a run, and a job that isn't `enabled` stays saved but
 * doesn't run. A repeating job can have one condition its scheduled runs
 * wait for: `gmail_query`, new mail that matches a Gmail search,
 * `unanswered_days`, mail the person sent that many days ago with no answer
 * since, `meeting_minutes`, a meeting on the person's calendar that starts
 * within that many minutes and that no run has prepared for yet, or
 * `meeting_ended_minutes`, a meeting that ended that many minutes ago.
 * `next_at` is when it next runs, or null when nothing is to come, as for a
 * job that ran its one time or one that waits for something to arrive.
 * `waiting` counts the files or calls that arrived and that no run has
 * finished with. `webhook_url` is where a job's webhook takes calls, and null
 * until it has a key. The rest is its last run: when it started, how it
 * stands, why it failed, and how many runs it has had.
 */
export type Job = {
  id: string;
  agent_id: string;
  title: string;
  what: string;
  schedule: Schedule;
  gmail_query?: string | null;
  meeting_minutes?: number | null;
  meeting_ended_minutes?: number | null;
  unanswered_days?: number | null;
  enabled: boolean;
  next_at: number | null;
  waiting?: number;
  webhook_url?: string | null;
  created_at: number;
  last_run_at: number | null;
  last_run_status: JobRun;
  last_run_error: string | null;
  run_count: number;
  scheduled_runs?: number;
};
/** What the person or the agent sets of a job as they make one or change it. */
export type JobFields = Pick<Job, "title" | "what" | "schedule" | "gmail_query" | "meeting_minutes" | "meeting_ended_minutes" | "unanswered_days" | "enabled">;
/** A webhook's address and the key its sender proves itself with. The computer keeps only the key's hash, so this is the one time it is shown. */
export type WebhookKey = { url: string; key: string };
/** Something an agent has learned, from its memory folder. */
export type Memory = { name: string; description: string; body: string };
/**
 * A skill an agent can follow: the folder it is in, what it is called and when
 * to use it. One in the agent's own folder is its `own`, and any other is for
 * all the person's agents on that provider.
 */
export type Skill = { id: string; name: string; description: string; own: boolean };
/** How many of the suggestions the person started an agent's page lists. */
export const WORK_LISTED = 20;
export const SHARED_MEMORY_CHARS = 4000;
export const INSTRUCTIONS_CHARS = 16_000;
/**
 * What an agent's page shows about it: the instructions it follows, what it
 * remembers, its jobs, and the latest of the suggestions the person started,
 * newest first. `shared_memory` is what the person keeps for all their agents
 * to know, which only they change and every one of their agents reads.
 * `timezone` is the computer's time zone, such as `Asia/Kolkata`, which jobs'
 * times of day and dates follow.
 */
export type About = { instructions: string; memories: Memory[]; shared_memory?: string; jobs: Job[]; work: Message[]; timezone?: string };

/** What a turn was for: a reply to the person, a run of one of the agent's jobs or of work the person started, or the memory save before a fresh start. */
export type TurnKind = "reply" | "job" | "memory";
/**
 * The turns of one kind that an agent ran: how many, what they cost in US
 * dollars at its provider's prices, and the tokens they used. A turn's tokens
 * are all its model read and wrote, what it read again from its cache among
 * them.
 */
export type Used = { agent_id: string; kind: TurnKind; turns: number; cost: number; tokens: number };
/** One day of a person's turns: its date on the computer, as `2026-11-19`, with what the turns cost and the tokens they used. */
export type Day = { day: string; cost: number; tokens: number };
/**
 * One limit of a person's plan with a provider, as the provider last said it
 * stood: what the provider calls it, how much of it is used, as a fraction that
 * passes 1 when the plan lets use run over, when it resets, and when the
 * provider said so. The provider counts what the person uses outside Sidebots
 * too.
 */
export type Limit = { name: string; used: number | null; resets_at: number | null; at: number };
/** How many days of turns `Usage` counts, today among them. A day runs from midnight on the computer. */
export const USAGE_DAYS = 7;
/**
 * How a person signs in to a provider. An account on an API key is billed for
 * what its turns cost, whether the person gave Sidebots the key or saved it as
 * the login in their config folder. One on a plan has the plan's limits once
 * the provider has said where they stand.
 */
export type Plan = { provider: Provider; apiKey: boolean; limits: Limit[] };
/**
 * Where a person's plan or API credit goes: the turns their agents ran in the
 * last `USAGE_DAYS` days, added up by agent and by day, and how they sign in
 * to each provider. `days` has every one of the days, the oldest first, one
 * with no turns too.
 */
export type Usage = { used: Used[]; days: Day[]; accounts: Plan[] };

/**
 * Something on a page in the shared browser that an agent can use. `to` is
 * where a link goes. `value` is what a field holds, and `options` what can be
 * picked in it. One that is `private`, as a password field or the button that
 * signs in with it, is only for the person, and its value is never told.
 */
export type BrowserElement = { ref: string; role: "link" | "button" | "field" | "choice" | "switch"; name: string; to?: string; value?: string; options?: string[]; private?: true };
/** A page in the shared browser as an agent reads it. `more` is where the rest of a long page's text starts. */
export type BrowserPage = { revision: number; url: string; title: string; text: string; more?: number; elements: BrowserElement[] };
/**
 * What an agent does in the shared browser. An element goes with the name it
 * had when the person allowed it, so nothing else is pressed in its place.
 * `handOver` gives the page to the person, and `resume` takes it back with the
 * files they downloaded, or without them when they said no. `keep` finishes or
 * drops a download that waits. `release` ends the agent's use.
 */
export type BrowserAction =
  | { do: "open"; url: string }
  | { do: "read"; from?: number }
  | { do: "press"; revision: number; element: BrowserElement }
  | { do: "fill"; revision: number; fields: { element: BrowserElement; value: string }[]; submit: boolean }
  | { do: "keep"; id: string; allowed: boolean }
  | { do: "handOver"; reason: string }
  | { do: "resume"; allowed: boolean }
  | { do: "release" };
/** An action on its way to the desktop app, with the agent it is for and the sites the person has allowed it. */
export type BrowserCommand = { id: string; agent_id: string; sites: string[]; action: BrowserAction };
/**
 * How an action ended. `beyond` names an address on a site the person hasn't
 * allowed, `download` a file that waits for a yes, `private` something only
 * the person may do, `changed` an element that isn't what it was, and
 * `interrupted` a page the person took over and handed back meanwhile.
 */
export type BrowserResult =
  | { outcome: "handed" }
  | { outcome: "done" | "private" | "changed" | "interrupted"; page: BrowserPage }
  | { outcome: "beyond"; url: string }
  | { outcome: "download"; id: string; name: string }
  | { outcome: "failed"; words: string };
export function browserOrigin(address: string): string | undefined {
  const url = URL.parse(address);
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.origin : undefined;
}

/** The site as shown in a short label: its host, with no `www.`. Nothing for an address that isn't a web page's. */
export function siteOf(address: string): string | undefined {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.host.replace(/^www\./, "") : undefined;
}

/** Whether a file is a voice note, by the name the apps give one. */
export const isVoiceNote = (path: string): boolean => /(^|[/-])Voice-note\.m4a$/.test(path);
export const VOICE_NOTE = "Voice-note.m4a";

/**
 * The names `text` mentions with an @, each once, and whether the text starts
 * with it, after no more than other mentions. A longer name wins over one it
 * starts with, and a name inside a word or an address is none.
 */
export function mentions(text: string, names: string[]): { name: string; leads: boolean }[] {
  const found = new Map<string, boolean>();
  const longest = [...names].sort((one, other) => other.length - one.length);
  let lead = true;
  let after = 0;
  for (const { index } of text.matchAll(/(?<![\p{L}\p{N}_@.])@/gu)) {
    const rest = text.slice(index + 1).toLowerCase();
    const name = longest.find((each) => rest.startsWith(each.toLowerCase()) && !/^[\p{L}\p{N}_]/u.test(rest.slice(each.length)));
    if (!name) continue;
    lead &&= /^[\s,&]*(and\s+)?$/i.test(text.slice(after, index));
    after = index + 1 + name.length;
    if (!found.has(name)) found.set(name, lead);
  }
  return [...found].map(([name, leads]) => ({ name, leads }));
}

/** The days of the week, by their number in a schedule, where 0 is Sunday. */
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The days of the week in the order a week is set out, Monday first. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

function weekdayWords(weekdays: number[]): string {
  return WEEK.filter((day) => weekdays.includes(day)).map((day) => WEEKDAYS[day]).join(", ");
}

/** A folder's path as a person reads it, with their home folder as `~`. */
export const folderWords = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");

const FILTER_CHARS = 500;
/**
 * What a webhook's filter asks of a call's body: each field by its path, as
 * `data.status`, and the value it must have. It is written `type=paid
 * data.status="on hold"`, and every one must match. Null when it can't be read.
 */
export function webhookFilter(text: string): [field: string, value: string][] | null {
  if (text.length > FILTER_CHARS) return null;
  const wanted: [string, string][] = [];
  const rest = text.replace(/([\w.-]+)=(?:"([^"]*)"|([^\s"]+))(?=\s|$)/g, (_, field: string, quoted: string | undefined, bare: string) => {
    wanted.push([field, quoted ?? bare]);
    return "";
  });
  return rest.trim() ? null : wanted;
}

/** A schedule in words, such as "Every 5 min", "Daily at 08:00", "Weekdays at 08:00" or "Mon, Wed at 08:00". */
export function scheduleWords(schedule: Schedule): string {
  if (schedule.type === "every") return schedule.minutes === 1 ? "Every minute" : `Every ${schedule.minutes} min`;
  if (schedule.type === "daily") {
    const weekdays = schedule.weekdays ?? [];
    if (weekdays.length === 0 || weekdays.length === 7) return `Daily at ${schedule.time}`;
    if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) return `Weekdays at ${schedule.time}`;
    return `${weekdayWords(weekdays)} at ${schedule.time}`;
  }
  if (schedule.type === "custom") {
    const { interval, unit, weekdays, on, weekend, start, time, until, count } = schedule;
    let words = interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;
    if (weekdays) words += ` on ${weekdayWords(weekdays)}`;
    if (unit === "year") words += ` in ${new Date(start + "T12:00").toLocaleString("en", { month: "long" })}`;
    if (on && "day" in on) {
      const suffix = [11, 12, 13].includes(on.day) ? "th" : ["th", "st", "nd", "rd"][on.day % 10] ?? "th";
      words += ` on the ${on.day}${suffix}`;
    } else if (on) {
      const ordinal = on.ordinal === -1 ? "last" : ["", "first", "second", "third", "fourth"][on.ordinal];
      words += ` on the ${ordinal} ${typeof on.weekday === "number" ? WEEKDAYS[on.weekday] : on.weekday}`;
    }
    if (weekend) words += ` (${weekend} weekday if on a weekend)`;
    words += ` at ${time} from ${start}`;
    if (until) words += ` through ${until}`;
    if (count) words += `, ${count} ${count === 1 ? "run" : "runs"}`;
    return words;
  }
  if (schedule.type === "folder") return `When a file is added to ${folderWords(schedule.path)}`;
  if (schedule.type === "webhook") return schedule.filter ? `When its webhook is called with ${schedule.filter}` : "When its webhook is called";
  const at = new Date(schedule.at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `Once, ${at.getDate()} ${at.toLocaleString("en", { month: "short" })} at ${two(at.getHours())}:${two(at.getMinutes())}`;
}

function monthlyDate(month: Date, on: NonNullable<CustomSchedule["on"]>, weekend: CustomSchedule["weekend"]): Date {
  const date = new Date(month);
  date.setMonth(date.getMonth() + 1, 0);
  if ("day" in on) {
    date.setDate(Math.min(on.day, date.getDate()));
  } else {
    const last = on.ordinal === -1;
    if (!last) date.setDate(1);
    let remaining = last ? 1 : on.ordinal;
    while (date.getMonth() === month.getMonth()) {
      const day = date.getDay();
      if (on.weekday === "day" || on.weekday === day || (on.weekday === "weekday" && day >= 1 && day <= 5)) remaining--;
      if (!remaining) break;
      date.setDate(date.getDate() + (last ? -1 : 1));
    }
  }
  const day = date.getDay();
  if (weekend && day === 6) date.setDate(date.getDate() + (weekend === "next" ? 2 : -1));
  if (weekend && day === 0) date.setDate(date.getDate() + (weekend === "previous" ? -2 : 1));
  return date;
}

const clocks = new Map<string, Intl.DateTimeFormat>();

export function clockInZone(zone: string) {
  let format = clocks.get(zone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    } catch {
      return;
    }
    clocks.set(zone, format);
  }
  const parts = (at: number) => Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  const offset = (at: number) => {
    const p = parts(at);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - at;
  };
  return {
    parts,
    instant(wall: number) {
      const earlier = offset(wall - 86_400_000);
      const candidate = wall - earlier;
      const actual = offset(candidate);
      if (actual === earlier) return candidate;
      const adjusted = wall - actual;
      return offset(adjusted) === actual ? adjusted : candidate;
    },
  };
}

export type ScheduleClock = {
  day: (at: number) => Date;
  at: (day: Date, hours: number, minutes: number) => number;
};

function nextCustom(schedule: CustomSchedule, after: number, clock?: ScheduleClock): number | null {
  const { unit, interval, on, weekend, weekdays } = schedule;
  const start = new Date(schedule.start + "T12:00");
  const end = schedule.until ? new Date(schedule.until + "T12:00").getTime() : Infinity;
  const today = clock?.day(after) ?? new Date(after);
  today.setHours(12, 0, 0, 0);
  if (today.getTime() > end) return null;
  if (today < start) today.setTime(start.getTime());
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const period = new Date(start);
  const months = unit === "year" ? 12 * interval : interval;
  const days = unit === "week" ? 7 * interval : interval;
  if (on) {
    const elapsed = (today.getFullYear() - start.getFullYear()) * 12 + today.getMonth() - start.getMonth();
    period.setMonth(start.getMonth() + Math.max(0, Math.floor(elapsed / months) - 1) * months, 1);
  } else {
    if (unit === "week") period.setDate(period.getDate() - WEEK.indexOf(period.getDay()));
    const elapsed = Math.round((today.getTime() - period.getTime()) / 86_400_000);
    period.setDate(period.getDate() + Math.floor(elapsed / days) * days);
  }
  const offsets = weekdays ? WEEK.filter((day) => weekdays.includes(day)).map((day) => WEEK.indexOf(day)) : [0];
  if (!offsets.length) return null;
  while (Number.isFinite(period.getTime())) {
    for (const offset of offsets) {
      const date = on ? monthlyDate(period, on, weekend) : new Date(period);
      if (offset) date.setDate(date.getDate() + offset);
      if (date.getTime() > end) return null;
      if (date < today) continue;
      const at = clock ? clock.at(date, hours, minutes) : date.setHours(hours, minutes, 0, 0);
      if (at > after) return at;
    }
    if (on) period.setMonth(period.getMonth() + months);
    else period.setDate(period.getDate() + days);
  }
  return null;
}

/** When a job next runs after `after`. A job that runs once has no run after its time, and one that waits for something to arrive has no time. */
export function nextRun(schedule: Schedule, after: number, runs = 0, clock?: ScheduleClock): number | null {
  if (startsOnEvent(schedule)) return null;
  if (schedule.type === "every") return after + schedule.minutes * 60_000;
  if (schedule.type === "once") return schedule.at > after ? schedule.at : null;
  if (schedule.type === "custom" && schedule.count !== undefined && runs >= schedule.count) return null;
  if (scheduleProblem(schedule, after)) return null;
  if (schedule.type === "custom") return nextCustom(schedule, after, clock);
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const next = new Date(after);
  next.setHours(hours, minutes, 0, 0);
  // Today if the time is still to come and today is one of its days, or the first of its days after.
  for (let day = 0; day <= 7; day++) {
    if (next.getTime() > after && (!schedule.weekdays || schedule.weekdays.includes(next.getDay()))) return next.getTime();
    next.setDate(next.getDate() + 1);
  }
  return null;
}

function calendarDate(value: string): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * What is wrong with a schedule as a job is saved with it, in words for
 * whoever set it, or null when nothing is.
 */
export function scheduleProblem(schedule: Schedule, now: number): string | null {
  if (schedule?.type === "every") return Number.isInteger(schedule.minutes) && schedule.minutes >= 1 ? null : "Run it every whole number of minutes, 1 or more.";
  if (schedule?.type === "daily" || schedule?.type === "custom") {
    if (typeof schedule.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) return "Give the time of day as HH:MM on a 24-hour clock.";
    const { weekdays } = schedule;
    if (weekdays !== undefined) {
      if (!Array.isArray(weekdays) || weekdays.some((day) => !WEEK.includes(day))) return "Days are numbers from 0, for Sunday, to 6.";
      if (!weekdays.length) return "Pick at least one day.";
    }
    if (schedule.type === "daily") return null;
    const { unit, interval, start, until, count, on, weekend } = schedule;
    if (!["day", "week", "month", "year"].includes(unit)) return "Pick days, weeks, months or years.";
    if (!Number.isSafeInteger(interval) || interval < 1) return "Give a whole number of days, weeks, months or years, 1 or more.";
    if (!calendarDate(start)) return "Give a start date as YYYY-MM-DD.";
    if (until !== undefined && (!calendarDate(until) || until < start)) return "Give an end date on or after the start date as YYYY-MM-DD.";
    if (until !== undefined && count !== undefined) return "Choose an end date or a number of runs.";
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 1)) return "Pick a whole number of runs, 1 or more.";
    if (unit === "week" && !weekdays) return "Pick at least one day of the week.";
    if (unit !== "week" && weekdays) return "Pick days of the week only for a weekly schedule.";
    if (unit === "month" || unit === "year") {
      if (!on || typeof on !== "object") return "Pick a day of the month.";
      if ("day" in on) {
        if ("ordinal" in on || "weekday" in on || !Number.isInteger(on.day) || on.day < 1 || on.day > 31) return "Pick one day from 1 to 31.";
      } else {
        if (![1, 2, 3, 4, -1].includes(on.ordinal)) return "Pick the first, second, third, fourth or last.";
        if (on.weekday !== "day" && on.weekday !== "weekday" && !WEEK.includes(on.weekday)) return "Pick a day, a weekday or a day of the week.";
      }
    } else if (on !== undefined) return "Pick a day of the month only for a monthly or yearly schedule.";
    if (weekend !== undefined) {
      if (!["previous", "next", "nearest"].includes(weekend)) return "Pick the previous, next or nearest weekday.";
      if (!on || !("day" in on || on.weekday === "day")) return "Move weekend dates only for a calendar day of the month.";
    }
    return null;
  }
  if (schedule?.type === "once") return Number.isFinite(schedule.at) && schedule.at > now ? null : "That time has passed. Pick a time still to come.";
  if (schedule?.type === "folder") return typeof schedule.path === "string" && /^(~|~?\/.*)$/.test(schedule.path) && !schedule.path.includes("\0") ? null : "Give the folder's full path, such as ~/Receipts.";
  if (schedule?.type === "webhook") return schedule.filter === undefined || (typeof schedule.filter === "string" && webhookFilter(schedule.filter)) ? null : "Write the filter as field=value, such as type=invoice.paid, with a space between two.";
  return "Choose how often the job runs or give it a single time.";
}

/**
 * Markdown as one plain line, for a notification or the chat list: no marks
 * for emphasis, code or headings, and a link as its words.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(?<!\w)(\*\*|__|~~|\*|_|`)(?=\S)([\s\S]*?\S)\1(?!\w)/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** A message as one line, for a notification or a list: an ask's plain words, or its text without markdown's marks. */
export function oneLine(message: Pick<Message, "body" | "question">): string {
  return message.question ? `${message.question.title}: ${message.question.what}` : plainText(message.body);
}

// The asks a plain yes or no settles. A connection, a choice, a secret and a suggestion are answered in the app.
const APPROVALS: readonly Question["kind"][] = ["command", "page", "file", "tool"];
// How many lines of an ask a notification may hold. Past a few, what Allow lets happen could sit out of sight.
const ASK_LINES = 12;

/**
 * An ask as a notification that can also answer it shows it: its plain words,
 * then the thing itself, in full. It is null when the person has to open the
 * chat to decide: for an ask that isn't a waiting yes or no, for one longer
 * than `room` characters or a few lines, and for one with characters that
 * draw nothing or turn text around, since it wouldn't read as what it does.
 */
export function askInFull({ ask, question, google }: Pick<Message, "ask" | "question" | "google">, room: number): string | null {
  if (google || ask !== "waiting" || !question || !APPROVALS.includes(question.kind) || !question.detail.trim()) return null;
  const facts = question.facts.filter(([, value]) => !question.detail.includes(value)).map(([label, value]) => `${label}: ${value}`);
  const lines = [`${question.title}: ${question.what}`, ...facts, question.detail, ...(question.why ? [question.why] : [])].join("\n").split("\n");
  const shown = lines.join("\n");
  return shown.length <= room && lines.length <= ASK_LINES && !lines.some((line) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line)) ? shown : null;
}

/**
 * What the event stream sends. A message that was added, changed status or
 * had its ask closed comes with its agent as the chat list shows it. An
 * agent that was added or changed comes the same way, with no message. A
 * deleted agent comes as its id, and each agent it had talked with comes
 * after it, since that agent's chat lost what the two said to each other. How
 * the person signs in to a provider comes as `Usage` lists it, each time the
 * provider says where the plan's limits stand or that the login is an API
 * key.
 */
export type StreamEvent =
  | { shared_memory: string }
  | { instructions: string; agentId: string }
  | { message: Message | null; agent: AgentWithLatest; pinOnly?: true }
  | { deleted: string }
  | { plan: Plan }
  | { connections: Connected[] }
  | { job: Job }
  | { removedJob: string; agentId: string }
  | { commitments: Commitment[] }
  | { facts: Fact[] };
/** How often the computer pings the event stream, in milliseconds, so a device can tell an open stream from one that dropped without a word. */
export const KEEPALIVE_MS = 25_000;
/** How many of a chat's messages the computer answers with at a time, which is as many as a device keeps of a chat that isn't on screen. */
export const PAGE = 50;
/**
 * How many of a chat's messages the computer answers with at most when a
 * device asks for the run of the chat from a message on, as one opening the
 * chat at an old message does. It is more than a page, so a message a few
 * pages back comes with everything after it in one answer.
 */
export const RUN = 200;
/**
 * What a device gets when it pairs: the key it sends with every request from
 * then on, the key a phone's notifications are encrypted with, in base64, and
 * the name of the machine it paired with.
 */
export type Paired = { key: string; notificationKey: string; machine: string };
/**
 * Where Apple delivers to a phone: a token, which of Apple's push services
 * issued it, and the bundle identifier of the app it is for, which a
 * development build has apart from the published app. A phone that doesn't
 * name its app is the published app. The token is the phone's Apple device
 * token, for its notifications, or the token of one Live Activity it shows.
 */
export type PushToken = { token: string; environment: "sandbox" | "production"; app?: string };
/**
 * An avatar, as its avatar.json describes it. `color` is the colour it gives
 * the chats of agents that wear it, which takes white text at 4.5:1.
 */
export type Avatar = { id: string; displayName: string; description: string; spritesheetPath: string; color: string };

/** A colour as `#RRGGBB`. */
export const COLOR = /^#[0-9A-Fa-f]{6}$/;

/**
 * `color`, made dark enough to take white text at 4.5:1, the contrast WCAG
 * asks of text, with its hue kept. A colour that already does comes back as
 * it is, in capitals.
 */
export function readableColor(color: string): string {
  const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const contrast = ([r, g, b]: number[]) => 1.05 / (0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b) + 0.05);
  let [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);
  // The colour's hue, saturation and lightness, so it can darken without changing hue.
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * lightness - 1));
  const hue = max === min ? 0 : max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
  while (contrast([r, g, b]) < 4.5) {
    lightness -= 0.01;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const x = chroma * (1 - Math.abs((hue % 2) - 1));
    const [r1, g1, b1] = hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0] : hue < 3 ? [0, chroma, x] : hue < 4 ? [0, x, chroma] : hue < 5 ? [x, 0, chroma] : [chroma, 0, x];
    [r, g, b] = [r1, g1, b1].map((value) => Math.min(1, Math.max(0, value + lightness - chroma / 2)));
  }
  return `#${[r, g, b].map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/**
 * An avatar's spritesheet. One row per state, in this order, with how many
 * frames the row has, how long the app shows each one, and `still`, the frame
 * that stands for the state where nothing can move, as in a Live Activity.
 * The avatar's 16 by 16 drawing sits in `art` inside every cell, with one
 * drawing pixel of room above it for a hop.
 */
export const AVATAR_STATES = {
  resting: { frames: 6, frameMs: 450, still: 0 },
  working: { frames: 6, frameMs: 150, still: 2 },
  replied: { frames: 6, frameMs: 300, still: 0 },
  failed: { frames: 8, frameMs: 300, still: 0 },
} as const;
export type AvatarState = keyof typeof AVATAR_STATES;
export const AVATAR_SHEET = { columns: 8, cellWidth: 192, cellHeight: 208, art: { left: 24, top: 48, size: 144, pixel: 9 } } as const;

/** Where one frame of a state is in a spritesheet, in the sheet's pixels: the drawing, with the room above it for a hop. */
export function avatarFrame(state: AvatarState, frame: number): { x: number; y: number; width: number; height: number } {
  const { cellWidth, cellHeight, art } = AVATAR_SHEET;
  const row = Object.keys(AVATAR_STATES).indexOf(state);
  return { x: frame * cellWidth + art.left, y: row * cellHeight + art.top - art.pixel, width: art.size, height: art.size + art.pixel };
}
