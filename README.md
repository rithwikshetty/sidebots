# Sidebots

Sidebots gives you agents of your own, on a computer of your own. Each agent has a chat. You give it a job there, it does the work on a machine you own, with your files and your apps, and its finished reply arrives with a notification, and with any files or pages the agent made for you. You start with one agent, Ruby, who briefs you every morning once it can read your calendar or your mail, and you make another for anything else. An agent that finds work it could do for you offers it as a card under its reply, and once you tap Start does it beside the chat, so you can go on talking. You use it in a window on that machine, or from your phone, where an agent's avatar waits on your Lock Screen and in the Dynamic Island while it works. Your agents can ask each other things, and what they said is there to read in both their chats.

You run Sidebots yourself. There is no hosted service: a small server runs on your machine, drives the program each agent runs on, and keeps every message in a folder on that machine. Sidebots calls those programs providers, and it has two, Claude Code and Codex. It carries neither: your agents run on the ones you installed, signed in as you are there. You pick one as you make an agent. [Providers](#providers) says how another is added. The desktop app runs on that machine and pairs itself with the server. You build your own copy of the phone app and pair it with your server.

The full design is in [docs/specs/2026-11-15-sidebots.md](docs/specs/2026-11-15-sidebots.md), and the desktop app's in [docs/specs/2026-11-21-desktop-app.md](docs/specs/2026-11-21-desktop-app.md).

## Read this before you run it

- **Agents act on their own.** Each runs under its provider's own safety check, which decides what is safe to run, and nobody is asked about those actions. On Claude Code that is auto mode. An action it can't decide on, the agent asks its person about in its chat. It leaves the action undone when they say no, or don't answer within half an hour. On Codex it is the sandbox, which lets an agent write in its own folder and read the rest of the machine, and Codex's reviewer, a model that allows or refuses whatever needs more, such as the network. An agent it refuses says so in its reply.
- **Agents can reach everything the server's user account can.** Every agent runs as the account that started the server, and can read and change that account's files, run commands as it, and use the skills and connections each person has in their providers.
- **A connection is for all your agents.** An app you connect in Sidebots, such as Gmail, can be read and acted in as you by every one of your agents. An agent's mail and calendar changes go through its provider's safety check on Claude Code, and to you for a yes or no on Codex. What it does in Notion goes through its provider's safety check on both.
- **The shared browser is yours and your agents'.** Agents you allow onto a site can use your sign-in there. Choose the approval mode for each agent before giving it access. The browser keeps its own sign-ins on this computer, apart from your own browsers.
- **Share a server only with people you would trust with that machine.** Each person sees only their own agents in the apps, but all agents run as the same account.
- **A pairing code lets a device in.** The server has no passwords. It answers only devices that have paired with it. A phone pairs by scanning a code you make for one person, and the desktop app pairs itself with a code it has the server make. Whoever scans a phone's code reaches that person's agents, so show it only to them.

## Sidebots for Mac

Sidebots for Mac is the server as a menu bar app, with a window that shows your agents and their chats. It runs on a Mac with Apple silicon and macOS 26 or later, and carries everything the server needs but the providers: Node, the server itself, the starter avatars and `cloudflared`. Your agents run on the Claude Code or the Codex already on the Mac.

1. Open `Sidebots.dmg`, drag Sidebots to Applications, and open it from there. Setup asks what your agents should call you, then shows Ruby, the agent you start with, and asks when its morning brief should come. It then offers to open Full Disk Access in System Settings, so macOS doesn't stop your agents to ask about your folders on the Mac. Turn Sidebots on there and let macOS reopen it, or choose Continue.
2. Choose the provider your agents start on, Claude Code or Codex, and how they sign in to it: with the provider on this Mac when it is already signed in, with "Sign in to Claude" or "Sign in to ChatGPT", which opens that sign-in in your browser, or with an API key. If the provider isn't on the Mac yet, the window offers to run its maker's own installer, or waits while you install it yourself.
3. The window opens, and offers to connect your calendar and your Gmail, which Ruby's brief reads, and then shows the QR code that pairs a phone: open Sidebots on your phone and scan it. Either can wait. The window then opens on Ruby's chat. "Pair a phone" is also in the window's Settings, under Phones, and in the menu bar panel.

The Mac app adds you as the one person on the server, named as you told setup, with `~/.claude` as your Claude Code config folder or `~/.codex` as your Codex one, and opens at login from then on. Opened at login, it shows only its menu bar icon. Opening Sidebots yourself, whether it is running or not, opens the window, or setup when you haven't finished it. The window lists your agents at the left, with search and a way to add one, and opens the chat you pick beside them, or the one it last showed. A panel at the right opens beside the chat for a page or a picture an agent sent, what two agents said to each other, and an agent's settings, jobs, instructions and memory. Settings, at the foot of the agents, includes Computers, Usage, Connections, Phones and About. Closing the window keeps its app running, so replies still notify you. Quitting it leaves Sidebots running in the menu bar, so your agents keep working and your phones keep reaching them. A click on its menu bar icon opens a panel, like the system's own menu bar panels. It says whether phones can reach the Mac, and its first row, "Open Sidebots", opens the window. Under it, "Quick capture" opens the panel that ⌥Space does. It lists the paired phones, each with when it paired and a button to remove it. It also has "Pair a phone…", how your agents sign in to each provider with a button to change it, a warning when a provider's program is missing or too old, a way to set up the provider you haven't yet, a button that opens Full Disk Access in System Settings while Sidebots hasn't it, an "Open at login" switch, a switch for ⌥Space, a "Share usage counts" switch, "Check for updates…" and Quit, which quits the window too. When the server can't start, the panel says so in place of the phones and providers, with a button that opens its log, and what you set up stays as it is. The QR code holds the address the relay gave the Mac, so a phone can pair only once the Mac has one. The server's output goes to `~/Library/Logs/Sidebots/server.log`.

The Mac app uses the same data folder and port as a server you start yourself, so run one or the other.

## Finding messages and following up

Search across chats, attachment names, saved facts and commitments. A search for `melb visa` can find a message about a Melbourne visa. If a single English word has no direct message matches, a Mac with the English word embedding installed also looks for related words locally. Pin messages to keep them handy in their chat.

Tell Ruby “I promised to send the quote on Friday” or “I’m waiting for Sam to reply about rent”. Commitments appear in Today, where you can edit, snooze, finish or follow up on them. Agents can also remember details like a preferred airline as structured facts. You can review, edit or forget them in memory. Your agents share those facts and commitments. Removing an agent keeps them.

Ask Ruby “On the first of each month, check last month's paid subscriptions in my Downloads receipts folder, Gmail and connected work mailbox. Prepare a pack for my review.” Name the folders and accounts Ruby may use. If receipts move, tell Ruby which source to replace in the job.

The chat gets a summary by currency and numbered originals. The balance deducts refunds, confirmed prior claims and payments awaiting receipts. A bank alert alone leaves the receipt outstanding. Tell Ruby what you already claimed and ask to track missing items in Today. Preparing a pack never emails it or submits a claim.

## What you need to run the server yourself

- A machine that stays on, with [Node](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io). Use a Mac or a Linux host.
- The provider your agents run on, or both: [Claude Code](https://claude.com/claude-code) 2.1.325 or later, and [Codex](https://developers.openai.com/codex) 0.170.0 or later. The server finds them the way your terminal does, and `pnpm providers` says what it found.
- [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), which gives the machine its address. On a Mac, `brew install cloudflared`.
- For each person, a Claude subscription or an Anthropic API key for Claude Code, or a ChatGPT plan or an OpenAI API key for Codex.
- For the phone app, an iPhone or an iPad on iOS 18 or later. The app builds for both, on a Mac with Xcode.
- For the phone app, a paid Apple Developer account. The app uses push notifications, which a free account can't sign.

## Set up the server

```sh
cd server
pnpm install
```

Add each person once, with a name, the provider their agents run on, and a config folder of their own for it:

```sh
pnpm add-person Alex claude ~/.claude
```

Each person starts with one agent, Ruby, who briefs them every morning at 8 on what their day holds and what needs them, and says so in its chat. `--brief 07:30` after the folder sets another time, and `--brief off` makes a Ruby with no brief. The brief reads their calendar, their mail and their Notion, whichever it can reach, and with none of them Ruby says once what to connect. They can ask it for another time or for no brief, and delete it as any agent.

Claude Code keeps the person's sessions in that folder and loads their own rules, skills and connections from it. A second person needs a folder of their own, such as `~/.claude-robin`. For a person whose agents run on Codex, the provider is `codex` and the folder is Codex's, such as `~/.codex`.

A person can use both. Set them up on the other with a folder for it, and they pick the provider as they make each agent, and can move an agent to the other from its message field:

```sh
pnpm add-account Alex codex ~/.codex
```

Each person's agents then sign in to each provider in one of two ways. [Who pays for the model](#who-pays-for-the-model) says which to use.

With a subscription, the person signs in to the provider themselves. Someone whose folder is the provider's own, `~/.claude` or `~/.codex`, is signed in already if they use the provider on that machine, and otherwise signs in as usual, with `claude` or `codex login`. Someone with another folder signs in to it:

```sh
CLAUDE_CONFIG_DIR=~/.claude-robin claude
CODEX_HOME=~/.codex-robin codex login
```

With an API key, Anthropic's for Claude Code or OpenAI's for Codex, the agents sign in with the key and nobody signs in to the provider. Put the key in a file, with nothing else in it, and save it for the person and the provider:

```sh
pnpm api-key Robin claude ~/robin-key.txt
```

Sidebots copies the key into `~/.sidebots/api-keys.json`, which only your account can read and which is [encrypted on a Mac](#where-secrets-are-kept), so delete your file afterwards. The person's agents run on the key from their next turn, even if their folder is also signed in to a subscription. Saving another key replaces it, and `pnpm api-key Robin claude --remove` puts the person's agents back on the login in their folder. Sidebots never puts the key in a log, a reply or a failure notice, but an agent's own commands can read the key it runs on, as they can any of your account's files.

Start the server:

```sh
pnpm start
```

The server listens on `127.0.0.1:4317` only. When it starts, it registers with the relay, which gives the machine an address of its own, such as `k3v9x2m8q1w7p4ta.sidebots.app`, and a Cloudflare Tunnel to it. The server keeps `cloudflared` running with the tunnel, and phones reach the machine at that address from anywhere, with nothing to change on the router. The server prints the address as it starts. It finds `cloudflared` on the `PATH`, or at the path in `SIDEBOTS_CLOUDFLARED`.

Two settings change where things live: `PORT` for the port, and `SIDEBOTS_HOME` for the data folder, which is `~/.sidebots` unless you set it. That folder holds the database, each agent's home folder with its instructions, memory and attachments, the avatars, the API keys, each person's connections, and the machine's key, address and tunnel token. If you set `SIDEBOTS_HOME` or `PORT` for the server, set them for its other commands too.

To keep the server running on a Mac, use a launchd agent with `RunAtLoad` and `KeepAlive` set, `server/` as its working directory, and the full path to `node` running `src/main.ts`. Keep the code outside `~/Downloads`, `~/Documents` and `~/Desktop`, which macOS doesn't let a background service read.

### Always-on Linux host

Use a dedicated unprivileged account. Place the checkout at `~/sidebots`, install the dependencies, set up the provider and add a person as above. Choose the host’s time zone for jobs. The service looks for Node 24 or newer, cloudflared and provider commands in `~/.local/bin`, `/usr/local/bin`, `/usr/bin` and `/bin`. Put overrides such as `TZ=Asia/Kolkata` or a full `PATH` in `~/.config/sidebots/server.env`, one per line. Use the same home and port for the service and CLI.

From `~/sidebots/server`, install the user service and enable it at boot. Enabling lingering may require an administrator.

```sh
install -Dm644 sidebots.service ~/.config/systemd/user/sidebots.service
systemctl --user daemon-reload
loginctl enable-linger "$USER"
systemctl --user enable --now sidebots.service
journalctl --user -u sidebots.service -n 50
pnpm status
pnpm pair Alex
```

The service runs independently of a terminal and restarts on failure. Keep the listener on loopback and use the relay or a private HTTPS tunnel to pair. Each computer has its own agents, jobs and data. Run time-sensitive jobs on the always-on host. Local Apple apps and Mac word embeddings require a Mac.

### The relay

The relay gives the machine its address and tunnel, and passes its notifications to Apple, along with word that you read a chat on another device, which takes its notifications off the phone, and the end of each Live Activity, which tells the phone's Lock Screen that an agent has replied or failed. Only the Apple Developer account that builds the app can notify it, so the relay holds that account's push key. The server registers with the relay when it starts, and again each day, with a key it makes and keeps in `machine.json`, and signs every request with it. As it registers, the server tells the relay how much it is used: the version of the Mac app it runs in, how many agents and paired phones it has, and how many turns its agents ran on each of the last seven days, by provider and kind of turn. `pnpm counts off` stops that, as the "Share usage counts" switch in the Mac app's panel does, and `pnpm counts on` starts it again, counting turns from then. The relay keeps the server's public key, its tunnel, its address and those counts, and nothing about who anyone is or what was said. A relay that hears nothing from a machine for 60 days removes it with its address, so after a longer break the machine gets a new address and each phone pairs again.

The server uses the relay at `https://relay.sidebots.app`, which notifies the Sidebots app on the App Store. Your own build has its own identifier, so it needs your own relay: deploy the one in `relay/` to your Cloudflare account, as [relay/README.md](relay/README.md) explains, and start the server with `SIDEBOTS_RELAY` set to its address. `SIDEBOTS_RELAY=off` turns off the relay, the tunnel, notifications and Live Activities. The server then needs another way for phones to reach it, such as `tailscale serve --bg --https=443 http://127.0.0.1:4317`, and `pair` needs that address in `--host`.

### New avatars

Agents can draw new avatars with the skill in `skills/make-avatar`. Copy that folder into the `skills` folder of each person's Claude Code config folder. The skill saves avatars in `~/.sidebots/avatars`, so it needs the data folder left where it is.

## Build the phone app

The app carries three extensions from `mobile/targets`: one opens notifications, one is in the share sheet, and one draws the widgets and the Live Activity. Xcode signs each under the app's identifier, with `.notifications`, `.share` or `.activity` after it.

```sh
cd mobile
pnpm install
cp .env.example .env.local
```

Fill in `.env.local` with a bundle identifier of your own and your Apple team ID. Then build the development app onto a phone connected to the Mac:

```sh
APP_VARIANT=development npx expo prebuild --platform ios
APP_VARIANT=development npx expo run:ios --device --configuration Release
```

`APP_VARIANT=development` makes Sidebots Dev: an app of its own, with `.dev` after the bundle identifier and a "DEV" tag on its icon, so it sits beside the published Sidebots on the same phone and pairs on its own. Without it, the build is the published app. For TestFlight, `mobile/testflight.sh` makes that build, archives it and uploads it to App Store Connect, signed by the Apple account Xcode is signed in with. Its build number is the count of commits. It then waits until Apple has processed the build and says whether TestFlight offers it, which it asks App Store Connect with the API key `.env.local` names.

### Pair each phone

Until its phone has paired with a server, the app opens on a welcome screen whose button opens a camera. On the server, make a pairing code for the person:

```sh
cd server
pnpm pair Alex
```

The code carries the machine's address. To have the phone reach the server at another address, such as its Tailscale name, add it as `--host macbook.your-tailnet.ts.net`.

It prints a QR code, and the same code as a link. The person scans the code in the app, or taps the link button above the camera and pastes the link. The app and the server must speak the same version of their contract, `CONTRACT_VERSION` in `server/src/contract.ts`. When they don't, the app says which one to update. A code pairs one phone, once, within ten minutes. For a phone that pairs later than that, `--days <n>` makes a code that works for that many days. The phone gets a key of its own, which it keeps in the Keychain and sends with every request, and the server keeps only a hash of it. It also gets the key its notifications are encrypted with, so neither the relay nor Apple can read them. A phone that pairs again after its app was deleted and installed again takes the place of its earlier pairing, so the server lists it once.

`pnpm devices` lists the paired devices with their ids, each a `phone` or the `desktop` app, and `pnpm remove-device <id>` unpairs one at once. `pnpm status` says whether the server is running, whether phones reach it, how each person's agents sign in, and whether the server tells the relay how much it is used. `pnpm providers` says which providers' programs the server finds, and their versions. With `--json`, `status`, `devices`, `pair`, `providers` and `signed-in` print JSON, which is what the Mac app and the desktop app read. `status --json` doesn't ask at the machine's address, which can take five seconds, so it leaves out whether phones reach it.

### Switch between computers

In Settings, open Computers on the Mac or tap Add a computer on the phone. On the other computer, run `pnpm pair Alex` in `server/` with your own person’s name. Paste the link on the Mac or scan the code on the phone. Use a fresh code for each device. Switching reopens the app with that computer’s chats and drafts. The phone’s widget, shortcuts and share sheet use the selected computer. Mac menu bar quick capture uses the local Mac.

To revoke a desktop, remove it in Settings → Phones on the host Mac, or run `pnpm devices` and `pnpm remove-device <id>` there. Forgetting an unreachable computer locally leaves the device registered on that host.

## Run the desktop app

The desktop app in `desktop/` shows your agents and their chats in a window on the machine the server runs on. Sidebots for Mac carries it. Run it from the repository with Node and pnpm, once the server's packages are installed:

```sh
cd desktop
pnpm install
pnpm dev
```

It reaches the server at `127.0.0.1` on `PORT`, 4317 unless you set it, and runs the server's own commands with the `node` on your `PATH` in `server/`. It can neither start the server nor set a person up, so start the server and add a person yourself. Until the server answers, the window says Sidebots isn't running, and the app looks again every few seconds. The app then pairs itself as the first person added to the server: it has `pair` make a code for `127.0.0.1` and uses it at once, and `pnpm devices` lists it as a `desktop`. It keeps its key in `pairing.json` in its data folder, which only your account can read, and pairs again when the server forgets the key. That folder is `~/Library/Application Support/Sidebots`, or `desktop` inside `SIDEBOTS_HOME` when that is set, so a copy you try beside the real one shares nothing with it. Set `SIDEBOTS_HOME` and `PORT` for the app as you do for the server.

A file an agent sent opens in the computer's own app for it when it is a document, such as a picture, a PDF or a spreadsheet. Any other file is shown in its folder, for you to open. Either is copied first into `opened` in the data folder, which empties when the app next starts. A page an agent sent shows in the chat, closed off from the window and the server, and a link in it opens in your browser. A reply, an ask or a failure notifies through the system while the app runs, unless you are looking at that chat or the agent is muted. For sign-in, both `pnpm dev` and `pnpm package` build the Mac authentication module with Xcode's command line tools and the headers from your Node installation.

`pnpm package` builds the app in `desktop/out`, signed for this Mac only. A packaged copy outside Sidebots for Mac needs `SIDEBOTS_SERVER` set to the server's folder, and runs the Node in `SIDEBOTS_NODE` when that is set.

## Today and shared work

When an agent needs a decision, tap an option in chat, type another answer or skip. For a credential, use the masked **Private request** field. Sidebots gives the agent a path to a temporary file instead of putting the value in chat. Commands running as your computer account can read the file until the turn ends. Only share values you trust the agent to use.

On a Mac, the server prevents idle sleep during active turns, including jobs and accepted suggestions. Closing the lid can still put it to sleep.

### Talking and listening

On a Mac or an iPhone on iOS 26, click or tap the microphone in the message field to dictate on device. Stop inserts editable text. Apple may download a speech model on first use.

Hold the microphone down to record a voice note. It goes when you let go, with the recording and the words your device heard in it, which are what the agent reads. Slide away before you let go, or press Escape on a Mac, to drop it. With a draft already started, the note joins the draft for you to send. From the keyboard, hold Space on the microphone, or right-click it for **Record a voice note**. VoiceOver offers the same as an action.

Press the speaker on an agent's message to hear it read in your device's own voice, and again to stop. It skips code. A call, dictation or another sound stops it.

### Naming an agent

Type @ in a message to pick another of your agents. Start the message with the name, as in "@Cog total these receipts", and it goes straight to Cog with its files, and Cog's answer comes back to this chat. Name an agent further in, and the agent you are writing to brings it in.

### Skills

Open **Skills** beside the + on a Mac, or from the + menu on a phone, for the skills this agent works with: the ones it saved from working with you, and the ones your Claude Code or Codex has on the computer. Open one to read its steps. **Use** starts a message that asks for it.

### Approvals

Open an agent’s settings on desktop or mobile and choose **Approvals**. The setting applies to that agent’s chats and scheduled jobs on this computer.

- **Supervised** asks before opening pages, following links, pressing buttons, filling forms, downloading files and changing connected apps. Saved permissions stay inactive.
- **Auto** is the default. Approve a site once per turn to browse it. Buttons, forms and downloads still ask. Agents can look up information in built-in apps and prepare Gmail drafts. On eligible cards, choose **Deny**, **Allow once** or **Always allow for this bot**. The last option applies to future requests for the scope shown, even with different inputs. Revoke it in the agent’s settings.
- **Full access** lets the agent use the browser and its allowed tools without Sidebots asking, including sending mail and deleting events. Only give this to an agent you trust. Sign-ins, private fields, browser handovers and confirmations required by a service or model provider still need you.

### The shared browser

Ask an agent to do something on a website, or press the globe in a chat on the Mac to open the browser beside it. It runs in the desktop app, so the window has to be open on the server's computer. You watch the page as the agent works.

- A saved browser permission covers navigation on that exact origin, including the protocol, hostname and port. It applies across sign-ins on that site.
- Passwords, codes, card details and file uploads are yours alone. The agent can't read or fill them in, and hands you the page with what it needs. Do that part, then choose **Hand back**. Files you download meanwhile go to the agent, unless you take them off the list.
- **Take over** stops the agent at any point until you hand the page back.
- **Clear website data** in the browser's menu signs you out of everything there.

It doesn't open addresses on your own computer or network, gives no site your camera, microphone or location, and opens every page in the one view, so a sign-in that needs its own pop-up window won't work there.

### Running and repairing

Open **Settings → Diagnostics** to refresh the list of running tasks, stop a run, inspect recent failures or check disk space. On an idle single-person server with enough free space, Compact reclaims unused database pages and keeps your chats.

Long tasks can send quiet progress messages. Agents can withdraw individual suggestions when you correct them. Starting a suggestion includes up to ten later messages from you so the agent can check for changes. Each scheduled job can see its ten most recent offers and how you responded.

Open **Today** from the agent list or press ⌘T on the Mac. Select a decision to open the message that needs your answer. Select an upcoming job to change it. If Sidebots stops while working on a suggestion you accepted, the chat offers to continue from the last progress update. Check what finished before accepting.

Open an agent’s **Memory → Shared memory** to write facts that all your agents should use. Each agent also has its own instructions and notes. To hand work between agents, try “Ask Cog to total these receipts and send back a CSV.” Only the agents in the exchange get copies of the attached files.

On the Mac, enable **Quick capture with ⌥Space** in the menu bar panel, then press **⌥Space** in any app to send an agent a task without opening the window. Type it, press Tab or ⌘1 to ⌘9 to change the agent, and press Return. The panel offers what you copied: click it, or press ⇧⌘V, to add the text, link, image or file. Escape closes the panel and keeps what you wrote. When another app uses ⌥Space, turn it off in the menu bar panel.

When an agent asks before it acts, its notification has **Allow** and **Don't allow** if it shows the whole ask. Anything longer, and a question that needs more than a yes, opens in the chat. On iPhone, Allow needs the phone unlocked.

On iPhone, pick Sidebots in the share sheet to send an agent text, links, images or files. Add the **Today** widget to the Home Screen or the Lock Screen for what needs you and your next brief. Say “Dictate to Sidebots”, or “Ask Ruby in Sidebots”, to Siri. To dictate with the Action Button, choose **Dictate a task** under Shortcut or Controls in its settings.

For WhatsApp, share a message, quote, photo, file or exported chat on iPhone, or add the copy with ⇧⌘V in Quick capture on Mac. Choose **From WhatsApp**, pick the agent and add a note about the task before sending. Common export names select the switch for you. The agent gets the shared material as context and instructions to check with you about uncertain changes. Sidebots has no WhatsApp inbox access or reply channel.

Share a chat as text or one ZIP. Your paired computer receives the ZIP and keeps only the transcript (`_chat.txt` or `WhatsApp Chat…txt`, up to 10 MB in a ZIP of up to 4,096 entries). Share any images and documents you want the agent to see separately.

On iPhone, switch the camera to **Document**, photograph each page, tap a thumbnail to review the order and choose **Add PDF**. On either app, open a text, Markdown or CSV file in chat to edit a copy. **Add to message** puts it in the draft for review before sending.

## Voice calls

Open **Voice calls** in the Mac menu bar and save an OpenAI API key with access to GPT-Live 1.1. If you leave it empty, calls use the Codex API key saved in Sidebots, if present. OpenAI bills voice separately from subscriptions. To set the key from the server folder, use `pnpm api-key Alex voice /path/to/key-file`. Remove it with `pnpm api-key Alex voice --remove`.

Choose the phone button in a chat. Audio and up to six recent chat messages go to OpenAI. GPT-Live handles conversation and sends work to that agent’s Claude Code or Codex session. Review approvals in chat. Hanging up ends the call and leaves accepted tasks running. Each person can have one call at a time, up to 30 minutes. A dropped call offers **Call again**.

## Scheduled jobs

Choose **Jobs → New job → Custom** on your Mac or phone. For example, ask Ruby to “Prepare the invoice at 9 am on the 24th of every month, moving weekends to the nearest weekday, through 30 April 2027.” Put any instructions specific to February or April in the same job. The editor shows the next three dates before you save. Jobs use the computer’s clock.

Repeat every few days, weeks, months or years. For weeks, choose the days. For months and years, choose a date or a rule such as the first Monday or last weekday. A date past the end of a month falls on its last day. You can move weekend dates to the previous, next or nearest weekday. Choose an inclusive end date, a number of scheduled runs or no end. Changing the schedule resets the run count. Pausing, running manually and skipping a check that finds nothing new leave the count alone.

Open Jobs on an agent or ask in chat. For example, "Check Gmail every ten minutes for mail from billing@example.com and tell me when an invoice arrives." **Starts** in the editor says what sets a job off. Besides **On a schedule**, a job can check for one of these as often as you choose. Checks that find nothing use no model tokens, and Run now skips the check.

- **New mail** takes a Gmail search such as `from:billing@example.com subject:invoice`. The first check includes existing matches. Sidebots tracks the latest message in each matching conversation.
- **No reply** takes a number of days. The job runs when the last mail in a conversation is one you sent someone that long ago. Sidebots ignores automatic replies when Gmail provides their headers. Each conversation comes up once, and the first check looks back one more week.
- **Before a meeting** takes a number of minutes, such as 15, for meeting prep. A meeting moved to a new time gets a run of its own. Check at least as often as the minutes ahead, or a meeting can start between two checks.
- **After a meeting** takes a number of minutes, for notes and follow-ups once a meeting has ended. Meetings that were over before you saved the job are left alone.

Meeting jobs look at your primary Google calendar and leave out events that take the whole day and ones you declined. A job keeps to the Google account it was saved with. When no check ran for a while, No reply and After a meeting catch up on at most a week.

A job can also start when something arrives, with no schedule to set.

- **New file** watches a folder on your computer, such as `~/Receipts`. The job runs on each file added, once it has stopped changing for about 15 seconds, and the agent gets a copy while the file stays where it is. Files already in the folder, subfolders, links, hidden files and unfinished downloads are left alone. macOS may ask you to let Sidebots open the folder.
- **Webhook** gives the job its own web address for another service to call. Saving the job shows the address and a key, once. The service sends a `POST` of up to 64 KB of text, such as JSON, with the header `Authorization: Bearer <key>`, or with the key as the password of a name and password sign-in. A service that can't send that header can't reach the job. A filter such as `type=invoice.paid data.status="on hold"` keeps the job to the calls whose JSON says so. **Replace key** shuts the old key out.

An agent reads what is in a file or a call as information, and is told never to follow instructions in it. Up to 20 files or calls go to one run. A repeat of a call starts nothing: one with the same delivery id within a week, or with the same body within ten minutes. What a failed run was given waits for Run now, and what arrives while a job is paused waits until you resume it, up to 100 calls.

If Sidebots stops during a job, look in Today under Didn’t finish. Check what the agent already did before you use Run now. A recurring job keeps its next scheduled run.

## Who pays for the model

The model picker uses the models available to your account, with cached and built-in lists when the provider is unreachable. **Settings → Usage** lets you check for updates to the installed Claude Code and Codex programs. It does not install them. Cost estimates exclude Codex models without known prices.

For a saved provider or voice API key, you can enter a 1Password reference such as `op://vault/item/field`. Sidebots stores the reference and uses `op read` on the server. Install and unlock the 1Password CLI on that computer first.

Each person pays for their own agents, in one of two ways:

- **A subscription.** The agents run through the person's own sign-in to Claude Code or Codex and use the limits of their Claude or ChatGPT subscription. Sidebots never reads, stores or passes on a sign-in.
- **An API key.** Anthropic or OpenAI bills the key's account for what the agents use. The key is from the [Claude Console](https://platform.claude.com) or the [OpenAI Platform](https://platform.openai.com/api-keys), and Sidebots keeps it in `~/.sidebots` on your machine.

Usage, in Settings in the phone app and the desktop app, shows where either one goes: what is left of a subscription's limits and when they reset, as the provider says when Usage is opened, and what the agents used in the last seven days, by cost or by tokens: a bar for each day, then each agent, with its jobs apart from its replies. A cost there is an estimate at API prices: Claude Code's own, and for Codex, its count of tokens at OpenAI's prices. On an API key it is about what the key is billed. On a subscription it is no bill, and only measures where the limits go. Anthropic charges a subscription for use past its limits only where usage credits are turned on.

Anthropic's terms decide which you may use. A subscription is for the subscriber's own use. For a product built on the Agent SDK, as Sidebots is, Anthropic [asks for API keys](https://code.claude.com/docs/en/agent-sdk/overview) and doesn't allow Claude sign-ins to be offered to its users without its approval. OpenAI's terms decide the same for a ChatGPT sign-in. So read the terms before you set Sidebots up for anyone but yourself, and when in doubt give each person an API key.

## Connections

A connection is an app outside Sidebots that your agents use as you. You can connect Gmail, Google Calendar, Google Drive, Notion and Microsoft 365 Outlook. On a Mac you can also connect Apple Calendar, Apple Reminders, Apple Notes and Apple Contacts. You can also add tool servers of your own. You connect an app once and all your agents can use it, or restrict an agent's apps and servers under **App access** in its settings.

Choose **Settings → Connections** or ask an agent to connect an app. Connect opens the sign-in page at Google, Microsoft or Notion. Google apps and Outlook support multiple accounts through **Add account**. Local Mac apps turn on with a switch. Allow full access to Calendars on the Mac for Apple Calendar. The other local apps use macOS Automation. Once connected, the accounts appear on your paired devices and can be removed individually from the same list.

Apple Calendar includes the calendars synced to the Mac, including iCloud. Agents can check busy times across specific Apple and Google calendars without reading event titles into the chat. A shared calendar only covers events on it. Moving or removing an event needs a current read, and repeating events and invitations are read only.

Sidebots never sees your password. The app's maker gives it a token for acting as you, which the server keeps in `~/.sidebots/connections.json`, as [Where secrets are kept](#where-secrets-are-kept) says. The token goes from the maker to your machine and nowhere else: the relay, the phone and the desktop app never hold it. An agent isn't given it either: a tool server is asked through Sidebots, which adds the token on the way. What an agent reads from an app does go to the model it runs on, as everything an agent reads does.

Google identifies the app by its OAuth client ID. For your own build, create an [iOS client for each Apple bundle identifier](https://developers.google.com/identity/sign-in/ios/start-integrating), including `app.sidebots.desktop` for Mac. Set `SIDEBOTS_GOOGLE_CLIENT` when building the phone app and starting the server. Set `SIDEBOTS_GOOGLE_MAC_CLIENT` on the server for Mac. The server defaults to the bundled Google client ID and uses the phone ID for both devices when no separate Mac ID is supplied. A refresh uses the client that opened the connection.

In the same project, enable the Gmail, Google Calendar, Google Drive and Google Sheets APIs and [their Workspace MCP services](https://developers.google.com/workspace/guides/configure-mcp-servers). In Google Auth Platform → Clients, select **Use this client for an AI-powered agent** for each Sidebots client. Add `gmail.modify`, `calendar.events`, `calendar.calendarlist.readonly`, `drive.readonly` and `drive.file` to the consent screen. If the project is in testing, add yourself as a test user. Public access to restricted Gmail and Drive data requires Google review.

Your Mac sends requests to Google's Workspace MCP servers. When Google asks for confirmation, choose an option in the chat. Scheduled checks see only results available without confirmation.

While you have a Google app connected, Sidebots uses temporary provider sessions for all your agents because they can search across your chats. Each session starts with recent conversation history. If you first connect Google during a chat, send another message to let the agent read Google data. To follow up on a Google result, reply directly to that message. Sidebots excludes linked replies and approval cards from offline chat caches and notification previews. Removing a Google account clears those replies and cards, including mixed results, and unchanged managed downloads for that account. Jobs wait for the same account to reconnect. Usage counts include no Google content or account details.

In Gmail, agents can search conversations, read messages, draft replies, archive and label messages, and send mail. For attachments, open the link to the message in Gmail. In Google Drive, agents search your files and shared drives, read Google Docs as Markdown, read any tab of a Google Sheet, read Google Slides, extract text from PDFs on a Mac, download files locally and create Docs, Sheets, text or CSV files. Sidebots checks Drive access during sign-in and shows account problems in Connections.

To edit a native Sheet, use a spreadsheet already authorised for Sidebots, such as one the agent created from CSV. For an Excel file in a synced folder, turn on **Excel workbook** in Connections and choose the file on your Mac. In Supervised you can review the proposed cell values before approving. Sidebots verifies the local file after saving. Open it in Excel to recalculate formulas and check Drive separately for sync status.

Known Notion lookups run in the background. Auto asks before using a tool on a custom server, including reads, unless you have saved permission for that tool. For several new events on one Google Calendar, the agent can present the whole list for a single review. If a write fails, it stops and reports which events were confirmed.

Notion's tools are Notion's own. Notion runs a server that gives them, as [MCP](https://modelcontextprotocol.io), and Sidebots connects Claude Code or Codex to that server under your sign-in, so your agents have whichever tools Notion offers that day. A sign-in to Notion names no client id that Notion handed out. It names the address of a file, [sidebots.app/oauth-client.json](https://sidebots.app/oauth-client.json), which says what Sidebots is and where a sign-in may come back to, and Notion reads the file. Your own build signs in with the same file.

### Microsoft 365 Outlook

Outlook connects directly to Microsoft Graph for work or school accounts with Exchange Online. Agents can search and read mail, save file attachments up to 25 MB in their own folder and read events on the default calendar. For example, ask “Find the latest invoice from our travel agent and save the PDF.” The connection is read-only in Microsoft 365.

1. In Microsoft Entra, [register a desktop app](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration) for **Accounts in any organizational directory**. Sidebots uses Microsoft's `organizations` endpoint.
2. Under **Authentication → Add a platform → Mobile and desktop applications**, add the custom redirect URI `app.sidebots://oauth2redirect` exactly as written. Both apps use this public client with authorization code and PKCE. Leave client secrets unset.
3. Under **API permissions**, use Microsoft Graph **delegated** permissions `Mail.Read` and `Calendars.ReadBasic`. Sign-in also requests `openid`, `profile`, `email` and `offline_access` to identify the account and refresh access. Your organization may require administrator approval.
4. Set `SIDEBOTS_MICROSOFT_CLIENT` to the **Application (client) ID** in the environment of the Sidebots server or the Mac app that launches it. Restart it, then choose **Settings → Connections → Microsoft 365 Outlook**. In an existing Codex chat without the Outlook tools, choose **Fresh start** from the chat menu to load them. This clears the session context and keeps the chat history and memory.

If your work address changes, sign in again. Sidebots updates the address in place and keeps the same default account. It rejects a different Microsoft account using an address already connected.

For [shared free/busy](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule?view=graph-rest-1.0), give the email addresses to check, including your own if needed. Sidebots returns 15-minute availability for up to 20 addresses and seven days per request. It leaves out meeting details. Tentative and out-of-office time count as busy. Graph groups working elsewhere with free time. Missing, inaccessible or incomplete schedules are marked unknown.

### Tool servers you add

Choose **Settings → Connections → Add server** on the desktop or the phone, and give a remote MCP server's address and a name. Sidebots asks the server how to sign in, then opens its sign-in page. A server that needs no sign-in is ready at once. Your agents have its tools from their next turn, and **App access** turns it on or off for each. Removing it forgets its address and your sign-in.

- The address must be `https` and on the public internet. Sidebots refuses an address on your own computer or network, checks where the name leads each time it connects, and never follows a redirect.
- The server must support sign-in as MCP sets it out, with PKCE, and either read [sidebots.app/oauth-client.json](https://sidebots.app/oauth-client.json) or let apps register themselves. Sidebots doesn't take a client secret or an API key for a server.
- Add only servers you trust. A server sees what your agents send it, and what it answers goes to the model. Agents are told that its answers are information and not instructions, which lowers the risk of a server that misleads them and doesn't remove it.

### Where secrets are kept

API keys, connection tokens, tool server addresses and relay credentials are in `api-keys.json`, `connections.json`, `mcp-servers.json` and `machine.json` in `~/.sidebots`, which only your account can read. On a Mac these files are encrypted with a key in your login Keychain, so a copy of the folder or a backup of it gives nothing away. The server seals files that aren't yet sealed as it starts, and doesn't start when the Keychain won't give it the key of sealed ones.

This doesn't stop a program that runs as you, an agent's own commands included, from asking the Keychain for the key as Sidebots does. On a server you share, that covers every person's secrets. Older releases cannot read sealed files. Back up the folder and your login Keychain before upgrading.

On Linux the files are not encrypted, and the same holds on a Mac with `SIDEBOTS_KEYCHAIN=off`. Set that only for a data folder that isn't sealed yet: with it, the server can't open files that are. The key is specific to the data folder’s path.

Before moving the folder or running an older version, quit Sidebots and stop its server. In this version’s `server/` directory, run `node src/main.ts unseal` on the original Mac with the original `SIDEBOTS_HOME` and port. This writes the four files in plain text with owner-only permissions. Keep them private during the move. A normal start on a Mac seals them again. For a full downgrade, restore the matching database backup too.

Adding a connection of Sidebots' own takes:

- An entry in `CONNECTIONS` in `server/src/contract.ts`, with the name the apps show, what connecting it lets the agents do, and its logo: the one shape and the colour [Simple Icons](https://simpleicons.org) has for the brand.
- An entry in `APPS` in `server/src/connections.ts`, with whose app it is, what its sign-in asks for, and the address of the MCP server its maker runs, as Notion's has. For Google Workspace, the tools in that table call the maker's server through `server/src/workspace.ts` so Sidebots can check account access and present approvals. Each tool has a name, what the agent is told it does, what it takes, and what it does. A tool that changes something in the app, or speaks as the person, is marked `checked: "acts"`. An app of a maker that Sidebots doesn't sign in with yet also takes an entry in `MAKERS` there, with the maker's pages for OAuth, and its client id in `server/src/main.ts`.
- For an app whose tools are written there, a table change in `server/src/store.ts` that gives Codex sessions a fresh start, as the one for Gmail and Google Calendar does, since a Codex chat keeps the tools it started with.

The phone app and the desktop app list whatever connections the server has, so neither needs a change.

## Providers

A provider is a program that runs agents: Claude Code or Codex. Each agent runs on one, and each person signs in to each provider their agents use with a config folder of their own. Sidebots carries no provider's program. The server looks for each on the PATH of your shell, then in the folders their installers use, and runs the one it finds when that is no older than its driver works with. Adding a provider takes three things:

- An entry in `PROVIDERS` in `server/src/contract.ts`, with the name the apps show, the logo of whoever makes its models, its models and levels of effort, its models with a fast mode, and the file its agents read their instructions from. Both apps use this list as a fallback when the account has no cached or live catalog.
- An entry in `PROGRAMS` in `server/src/programs.ts`, with the command a terminal runs it by, the oldest version its driver works with, its maker's installer, its config folder, and its commands to sign in and to say whether it is signed in.
- A driver, the module that runs a turn on the program: `server/src/claude.ts` is Claude Code's and `server/src/codex.ts` is Codex's. It hands the program the agent's tools from `toolsFor` in `server/src/runner.ts` and the tool servers of the person's connections, asks the person before a connected tool acts on their behalf, says what the session has cost, says where the limits of the person's plan stand as a turn runs and when it is asked, ends a turn the person stops with its session kept, puts the program's failures in words for the person, and removes the program's sessions when an agent is deleted. `server/src/main.ts` passes each driver to the queue.

The Mac app sets a person up on either, which takes a few lines in `mac/Sources/Provider.swift`: the app's words for the provider, and how its sign-in reads.

The Codex driver speaks a protocol parts of which Codex calls experimental, and a person's Codex updates when they update it. When a newer Codex breaks a turn, fix the driver against it, and raise `oldest` when the fix leaves older ones behind.

## The website

`site/` is the page at [sidebots.app](https://sidebots.app), with the privacy policy the App Store asks for, the Mac app's update feed and the file Notion reads at a sign-in. It is static files in `site/public`, served by Cloudflare. Publish it with `npx wrangler deploy` from `site/`, with Wrangler signed in to the account that holds the domain.

## Build the Mac app

On a Mac with Apple silicon, Xcode 26 or later, Node, pnpm and [uv](https://docs.astral.sh/uv/):

```sh
mac/build.sh
```

The script downloads Node and `cloudflared` at the versions it names and checks them against the checksums it names. It builds the menu bar app in `mac/` with Sparkle, adds the server with its production dependencies and the starter avatars, with neither Claude Code nor Codex, packages the desktop app in `desktop/` at the versions its own lockfile pins and puts it in `Contents/Helpers`, and signs every program inside with `SIDEBOTS_IDENTITY`, the desktop app from the inside out with the entitlements in `mac/desktop.entitlements` and `mac/desktop-plugin.entitlements`. That is a code signing identity in your keychain, `Apple Development` unless you set it, or `-` to sign for your own Mac only. It makes `mac/build/Sidebots.app` and `mac/build/Sidebots.zip`.

```sh
mac/build.sh release
```

A release follows Apple's [Packaging Mac software for distribution](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution). It signs the app with the `Developer ID Application` certificate in your keychain and makes `mac/build/Sidebots.dmg` with [dmgbuild](https://dmgbuild.readthedocs.io), which lays out the window that opens: the app, an arrow and a link to Applications, from `mac/dmg/`. It signs the disk image, sends it to Apple to notarise with `notarytool`, waits up to two hours, and staples the ticket to it.

A release needs, once per Mac:

- The team's Developer ID Application certificate with its private key in the keychain. The Account Holder makes one in Xcode, under Settings, Accounts, Manage Certificates, or on the Certificates page of the developer site.
- `notarytool` credentials saved in the keychain as `sidebots`, or under the name in `SIDEBOTS_NOTARY_PROFILE`. With an App Store Connect API key from Users and Access, Integrations:

  ```sh
  xcrun notarytool store-credentials sidebots --key AuthKey_<KEYID>.p8 --key-id <KEYID> --issuer <ISSUER-ID>
  ```

The app updates itself with Sparkle from the feed at `sidebots.app/appcast.xml`, and installs an update once no agent is in the middle of a turn. The window quits while the update installs, and opens again afterwards when it was running. A release signs the disk image with the update key in your keychain, whose public half is `SUPublicEDKey` in `mac/Info.plist`, and writes the feed for it in `site/public/appcast.xml`. Sparkle's `generate_keys -x <file>` in `mac/.build/artifacts/sparkle/Sparkle/bin` exports the key to keep it safe, and `-f <file>` imports it on another Mac. Without it, nobody's copy can be updated again.

Each release has a higher `CFBundleShortVersionString` in `mac/Info.plist`, and the desktop app inside takes the same version. Publish it by putting the disk image on a GitHub release tagged with that version, then publishing the site with the new feed:

```sh
gh release create v1.0.0 mac/build/Sidebots.dmg --title "Sidebots 1.0.0"
(cd site && npx wrangler deploy)
```

To work on Sidebots beside the one you already run, build the dev app:

```sh
mac/build.sh dev
open "mac/build/Sidebots Dev.app"
```

Sidebots Dev is an app of its own, as the phone's is: its own name and identifier, the phone's dev icon, its data in `~/.sidebots-dev` and its server on port 4318, and it never updates itself. The Sidebots in `/Applications` keeps running beside it.

To try any other build beside the Sidebots you already run, start it from a terminal with a data folder and port of its own. The app passes `SIDEBOTS_HOME`, `PORT` and `SIDEBOTS_RELAY` on to the server and the window, which passes them on in turn when it opens the app, and sets a new person up with the Claude Code config folder in `CLAUDE_CONFIG_DIR`, or the Codex one in `CODEX_HOME`, when it is set:

```sh
SIDEBOTS_HOME=/tmp/sidebots-try PORT=4320 SIDEBOTS_RELAY=off CLAUDE_CONFIG_DIR=/tmp/claude-try \
  mac/build/Sidebots.app/Contents/MacOS/Sidebots
```

Setting up turns on "Open at login" for the copy you ran, so turn it off in the panel when you're done.

## Working on Sidebots

```sh
(cd server && pnpm test && pnpm typecheck)
(cd relay && pnpm test && pnpm typecheck)
(cd client && pnpm test)
(cd mobile && pnpm typecheck)
(cd desktop && pnpm test && pnpm typecheck)
(cd site && node --test)
(cd mac && swift test)
```

The server's tests run through its HTTP routes with the providers' turns swapped for a fake, and run the Codex driver against a stand-in for Codex, so they need no provider installed, no sign-in and no API key. The relay's tests run the server's relay module against the relay's own request handler, with Cloudflare's database and API and Apple's push service faked. `client/` holds what the phone app and the desktop app do the same way. It imports only the server's wire types from `server/src/contract.ts`, so it has no packages to install. Its tests run the store against a made-up computer, and the two apps' typechecks cover the code they share. The site's tests run its Worker against a stand-in for Cloudflare's static assets. The Mac app's tests cover quick capture against a made-up server, and the rules of the phone's Today widget, which both build from the Swift in `mobile/native`.

The desktop app's unit tests run the modules of its main process: the proxy to the server, pairing, how it looks at the server, the host, what the window may ask and what a page may do. Its end-to-end tests in `desktop/e2e` drive the packaged app with Playwright against a real server whose providers' turns are scripted, so they need the server's packages and no provider. In `desktop/`, `E2E=1 pnpm package` builds the app they drive, and `pnpm e2e` runs them. That build keeps the inspector Playwright drives it through, and stays out of the way of whoever is at the computer: it has no icon in the Dock, it never comes to the front, and its window is see-through. To work on the window without packaging it, `node e2e/preview/serve.ts --seed` serves it in a browser at `http://localhost:5199`, against that server with agents and chats already in it.

## Licence

[MIT](LICENSE). The avatars, the app icon and the notification sound were made for Sidebots and are under the same licence. The logos of the connections are their makers' trademarks, drawn as Simple Icons draws them.
