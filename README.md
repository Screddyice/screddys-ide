# Screddy

A macOS coding-agent workspace based on [T3 Code v0.1.9](https://github.com/pingdotgg/t3code/releases/tag/v0.1.9). Use your existing Codex, Claude Code, or other supported agents to work across projects, terminals, Git worktrees, and diffs. The upstream [MIT license](./LICENSE) applies.

Choosing a project follows the `projects` folder. The main folders under it are TMN, SRC, and R2H, and a main folder that is not registered yet can still be opened from the chooser. Scratch session directories, observer sessions, and temporary workspaces stay out of that list. In a split pane, the chooser covers the draft, so the names stay readable while you pick one.

The chat title bar adapts to a narrow window. **Split screen** first shrinks to its icon, then the light/dark switch and the hide-toolbar eye move into a **…** menu, and at phone width Split screen joins them and the project name shrinks to its icon. Everything in the menu works the same as the button it replaces, and the thread details, terminal and right panel buttons always stay visible.

The floating browser and device windows go anywhere in the Screddy window. Point at the dot in the window's top-right corner and drag. Let go near the chat's bottom-right corner and the window snaps back into place there; drag it away again whenever you like.

## Download for Apple Silicon

Get the DMG or ZIP from [Screddy Releases](https://github.com/Screddyice/screddys-ide/releases/latest). Download new versions from the same page.

## Configure Mission Control

Mission Control reads optional account and workspace bindings from `~/.screddys-ide/mission-control.json` on the Mac running Screddy. Add your own Composio connection selectors for Google Tasks (`tasks`), Linear (`linear`), Slack (`slack`), and NEBOS (`nebos`). To complete issues in Linear, also set `linearEmail` to the connected account's email. **Mark complete** then moves a Linear issue assigned to you to its team's completed status, and marks a Google Tasks item completed through the `tasks` connection. Screddy reads the item back from its provider before showing **Completed**. The action stays in place while it saves and the row leaves on the next refresh. If verification fails, the row stays open and shows the error. Without `linearEmail`, Screddy cannot complete Linear issues.

When Mission Control can't read a source, it lists it under **Sources · N unavailable** with a short reason. Four causes get their own reason: a sign-in that expired or was revoked (reconnect the account in Composio), an account that isn't allowed to read that data, a provider that is limiting requests, and a Google service turned off for the account. A Google Workspace admin can turn that service back on in the Admin console; a Workspace billing hold can also turn it off. Anything else shows "The existing connection did not return usable data." These reasons are fixed sentences. Screddy never shows the provider's own error text there, because it can quote restricted content.

With a `tasks` connection, **Add task** next to **Refresh** (on the **All** and **Personal tasks** views) adds a task to your default Google Tasks list, and **Edit** on a Google Tasks row changes its title, notes or due date. An edit sends only the fields you changed, so a newer change made in Google Tasks is not overwritten. Google Tasks must confirm the saved values; if it does not reply, Screddy reads the task back before reporting a failure, and asks you to check Google Tasks before adding a task again.

With a `slack` connection, **Reply** on a Slack row posts in that message's thread as your connected Slack account. The reply dialog shows the account it will post from, the channel or DM, and the latest message waiting on you. Screddy reads the thread again just before posting. It stops if you already replied there, if anyone posted since you opened the dialog (in a DM with no thread, that includes new DM messages), if a message in the thread was edited, if the thread is too long to read in one page, if the channel is archived or shared with another company, or if the connection belongs to a bot rather than to you. It escapes Slack's mention markup and turns off name linking, so a reply can't notify a whole channel. Slack has to confirm the post came from your account. If it doesn't, Screddy won't post that reply again and asks you to check the thread in Slack. Only one reply to an item is sent at a time, however long it takes: the desktop app runs as a single instance, so it locks the item in memory before anything else happens, and a second reply started meanwhile is turned away. For 10 minutes after a reply turns out unconfirmed (Slack or email), a marker file keeps any other reply to that item from going out, even after a restart and even if new messages arrive and you open the dialog again, because the first reply may still land. After that, a reply that did land shows up as "already replied". Markers left by earlier versions (`.pending` and `.hold.N` files in `mission-control-replies`) count too. A reply that went out is never reported as failed because of Screddy's own bookkeeping files. If Screddy can't save the marker before sending, it sends nothing, says so, and lets you send that same reply again.

The packaged macOS app also serves Mission Control on a private socket, `sockets/mission-control.sock` inside Screddy's base folder (`~/.screddys-ide` by default). The folder is owner-only and the socket accepts only your user. The app opens it at startup and removes it on quit. It answers three requests from the Screddy server on the same Mac: the priorities list, a reply preview for an email or Slack item, and the actions above. It accepts a reply preview or an action on an existing item only for an unrestricted item that a priorities answer showed in the last 15 minutes, or for a task the caller just added, so a restricted item can't be changed through it even by ID. Apps connected through **Use in another app**, such as ChatGPT and its Dot agents, get three MCP tools on top of it: `mission_control_priorities` reads the ranked list, `mission_control_reply_preview` checks an email or Slack thread before a reply, and `mission_control_act` sends an email reply or posts a Slack thread reply, completes a Linear issue or Google Task, or adds or edits a task. Items Mission Control marks restricted (confidential, regulated data, or your `restrictedTerms`) are withheld from these tools. An app approved for read-only access can read but not act. Agent threads and linked environments never see the tools. Screddy must be running on the Mac; if it isn't, the tools say so.

For workspace routing, `projectRepositories` maps a supported product key such as `nebos` to its GitHub `owner/repo`. Add the corresponding project in Screddy. Set `nebosUrl` to your NEBOS HTTPS origin for source links. An optional `contextFile` or `claudeWorkspaceDir` uses a local absolute path. Agent activity's summary strip shows each agent family's running count next to today's tokens, from the same usage report as the menu bar. Set `restrictedTerms` to a list of phrases that should stay out of agent handoff and priority scoring.

Tasks routed to Grok Bot go to one main bot. Set `grokBot` to `{ "botName": "<name>", "url": "grokbot://app/v1/agent?id=<bot id>" }`, using a bot on the account Grok Bot is signed in with; a bot from another account shows "Bot Not Found". **Go to Grok Bot** (shown with the Grok Bot logo) opens that bot with the task typed into its message box, through Grok Bot's `grokbot://app/v1/prompt` link, and then presses Send for you. Grok Bot asks before filling the box until you tick its "Don't show again" option; Screddy waits up to a minute for you to confirm. Screddy presses Send through Cua Driver (`/Applications/CuaDriver.app`) and only when the box holds exactly that task, so it never sends a draft you had already started. The press goes through accessibility in the background, so your pointer, keyboard and focus stay put. Grok Bot 1.3.0 starts its computer-use helper (`CUGrokBotService`) every time it opens and leaves it idle for a few minutes, so a running helper no longer stops the send. Only when Grok Bot refuses the background press does Screddy bring Grok Bot forward to press Send, and it skips that step while the helper is running. It leaves Send to you, and says why, when Cua Driver is not running, when a background press is refused while the helper is running, or when the task does not appear in the box. Grok Bot ignores a link it does not accept, leaving the box empty, so Screddy writes the task on one line (Grok Bot refuses line breaks), removes hidden characters such as emoji variation selectors, and shortens it with "…" to fit both of Grok Bot's limits: 1,000 characters of text and 2,048 characters for the whole link. The rules live in `packages/shared/src/grokBotPrompt.ts` and match Grok Bot 1.2.3; Grok Bot 1.3.0 accepts the same links. Grok Bot 1.3.0 also drops text it reads as a request for credentials, such as any mention of a `.env` file, so such a task never appears and Screddy reports that after a minute. If the bot already has an unsent draft, Grok Bot keeps that draft and does not fill the task.

The **Context** map at the top of Mission Control draws everything Screddy knows about you as one connected network, in Screddy's green: topics (words that recur across your thread and priority titles), projects, the agents you use, priority sources and machines are spread evenly over a globe, and each one's threads and priorities gather around it, so a busy project shows as a dense patch. A thread joins its project, the agent running it and its topics. Drag to turn the map. Pinch or hold Ctrl or Command while scrolling to zoom the map without scrolling the page. Click any point, or pick a topic from the list under the map, and the map turns to it and zooms in while a card shows what it is, what it connects to and which projects it belongs to, with **Open** for a thread or a priority's source. The centre of the map carries Blurt's logo, the red parrot from the current Blurt app, as a glossy glass square with rounded corners: click it to turn on **Blurt mode** in the Blurt Mac app, the same Blurt mode as the composer's voice button and Blurt's own shortcut, and click it again to turn it off. The line under the map says whether it is on. A point you hover over grows and settles smoothly instead of jumping in size. While it is on and Screddy is in front, each thing you say goes to the Texting assistant chat with a short brief of what the map shows: its main topics and, when a point's card is open, what that point is, its threads and priorities, what it connects to and its projects. So "what's blocking this?" with Hyperscale open is about Hyperscale. The reply is spoken back and Blurt listens again; the line under **CONTEXT** shows whether it is listening, waiting or speaking. The map repaints only while you hover, drag, zoom or pick, so it never animates on its own. Every named point hangs from the Blurt icon at the centre on its own gold strand, so the strands read apart from the green web between points: each strand leaves the icon's edge at a small lit port and bows around the globe, so the set swirls as you turn the map, and lines that only pass by fade out around the icon.

The chips under the map are words that recur in your thread and priority titles, followed by agents, sources and machines. To use your own categories instead, add `missionControlFocuses` to `~/.screddys-ide/userdata/client-settings.json`, for example `"missionControlFocuses": [{ "name": "Work", "keywords": ["nebos", "invoice"] }]`. The chips then show only your focuses, in your order, and a thread or priority joins a focus when its title, its project name or its source contains one of the keywords. A focus can also take whole priority sources with `"sources"`, for example `{ "name": "Tasks", "keywords": [], "sources": ["linear", "tasks"] }` puts every Linear and Google Tasks priority under Tasks (source names: `linear`, `tasks`, `email`, `slack`, `nebos`, `srcos`). A focus with nothing under it still shows. The map itself is then laid out by focus: each thread and priority sits beside the first focus it matches, and keeps its lines to its project, agent and source. Work that matches no focus stays beside its project or source. There is no settings screen for this yet; quit Screddy before editing the file.

Under the map's topic chips, **Organize with Grok** opens a new Grok thread in your most recently used project, filled in with what the map shows (thread names by project, priorities and agents running outside Screddy; names only, within the map's own limits, and without lessons; same-named projects on different machines are listed separately, by machine name, or as "machine 1", "machine 2" when a machine has no name (skipping any name a real machine already has), and never by an internal id) and a request for a numbered cleanup plan: repeats to merge, finished threads to settle or archive, threads in the wrong project or with unclear names, stale priorities, and the groups your work falls into. Nothing runs until you send it, and Grok is told not to change anything until you approve the plan. The button is off when no Grok agent is installed and switched on.

Mission Control sits on one of four Team Nebula cover scenes (Starlight, Still Lake, Spiral Galaxy, Double Horizon), without the logo. The scenes are drawn at the window's shape (3:2, 2464 pixels wide), so they are not cropped down from a banner. The scene fills the whole window with no dark layer over it. The Context map sits in a clear glass panel (a faint tint, a soft blur and a bright rim), and the sidebar turns to the same clear glass while Mission Control is open, then goes back to its solid colour on other pages. The map's **Organize** button and the chosen area chip take the theme's action colour, the same green as **New thread**. Everything over the scene has a light and a dark look: the header bar, the cards, the banner and the sidebar are bright frosted white glass in light theme and grey glass in dark, and the map's panel and chips are brighter in light theme and dimmer in dark. In light theme the buttons and filter chips set straight on the scene are frosted white too, the chosen filter turns green, and headings on the scene, such as **Top priorities**, are white. Text is tuned for the glass: secondary text is stronger than on a solid page and text set straight on the scene has a dark halo, so it holds at least 4.5:1 contrast over the lightest and darkest parts of all four scenes, in both themes. Each launch of Screddy moves to the next scene, so the page never opens on the same one twice in a row; the scene stays put while the app is open.

The eye button at the top right hides the toolbar. While it is hidden, Mission Control, Connections and Agent Swarm start just below the buttons that stay on screen, so nothing covers their headings.

Switch between **Top priorities** and **Agent activity** with the two tabs under the map in Mission Control. Changing the view scrolls the page back to the top. **Connections**, under **Agent Swarm** in the sidebar, is a page of its own: open it to see every connector that can feed Mission Control context: each mailbox, Slack, Linear, Google Tasks, NEBOS, SRC OS, the workspace context file, lessons and health. Each row says whether it is feeding context, partly available (some of its reads failed), not answering (with the reason) or not set up (with what it needs). A busy inbox or Slack that has more messages than Screddy samples still counts as feeding context. **Check again** rereads them. The first row is **Device Transfer**: the phones and computers that can pick up your threads, their access, whether each is connected, and the cloud fallback model a chat keeps going on when its provider runs out of usage. It reads **Ready** when both are in place. **Pair a device** opens pairing, and **Give full access** upgrades a device without pairing it again. **Reconnect** on any connector that is set up signs its account in again: for a mailbox, Slack, Linear or Google Tasks it opens the provider's sign-in in your browser through the Composio command-line tool, waits up to five minutes, then saves the new connection itself, so there is no name to type. For SRC OS and lessons it opens SRC OS's own sign-in in your browser, using the address in the SRC OS credential file (a file holding just `{"origin": "https://…"}` is enough), and saves the sign-in to `srcos-sign-in.json` in Screddy's data folder, readable only by you. Screddy renews it before each hour runs out; after 30 days unused, or if SRC OS refuses the renewal, the row asks you to press Reconnect again. Only an SRC OS operator account can finish that sign-in. Connectors with no account sign-in yet (NEBOS, the context file and health) are read again, and their setup form opens if they are still not answering. **Set up** or **Change** on a row opens a short form: the Composio connection name for Slack, Linear, Google Tasks and NEBOS, a name, address and connection name for a mailbox, the tenant ID and credential file for SRC OS, or a path for the context file and the health server. Paste the path however you copied it: quotes, `~/`, escaped spaces and `file://` links all work. For the context file you can also give the folder; Screddy uses the `CONTEXT.md`, `AGENTS.md` or `CLAUDE.md` inside it. Any text file works; a `Lane priority (…): **L2 first, then L3.**` line orders team lanes. **Turn off** removes a connector and **Add a mailbox** adds another. Screddy saves the form into `mission-control.json` for you, changes only that connector's entries, and refuses a value Mission Control would not accept, so the file never needs editing by hand. Connect the account in Composio first. Saved connection names and credential paths are never shown again.

Top priorities starts with five rows. When those rows include work from other sources, your open Google Tasks that did not make the cut are listed in a **Google Tasks** block right under them, up to ten, so they are not hidden behind **See more**. Completing or changing one row leaves the other rows' handoff buttons in place; only a row that is new on screen looks its button up. A row that leaves and comes back is looked up again, and a lookup that failed is tried again the next time the list changes.

The **Sources** section under the list appears only when a connected source is unavailable, and lists just those sources with the reason. Sources that are connected or partly covered are not listed.

The **Running** tile counts Screddy threads that are working plus agents working outside Screddy that Agent activity can see, such as a busy Claude Code session, and lists both. A thread that has finished its turn says **Ready** and counts under **Needs attention** until you settle it; a settled thread says **Done** and is not counted.

Agent activity, the **Running** tile and the Context map take Claude Code, Codex and Cursor sessions from [Agent Sync](#agent-sync-for-claude-code-codex-and-cursor), the same sessions **Usage › Agent sessions** lists, so every screen shows the same agents. A session is **running** while its turn is open. Sessions that run Screddy's own threads are counted once, as those threads. Grok Build has no hook, so it still comes from its session log: running while the newest turn is open and the log was written in the last 10 minutes, and needing input while it waits on a permission prompt. Cursor cloud agents need `cursorCloud` and `CURSOR_API_KEY`.

Every thread's header shows which agents are running in it right now, such as **Agent + 2 subagents running**: the thread's own agent while its turn runs, plus each subagent it started that is still running. Hover the badge to see each running subagent by name. The badge goes away when nothing is running.

The bar at the top of Mission Control shows today's total tokens and the current throughput in tokens per minute. Throughput is the tokens added since the newest usage read at least 45 seconds old. Each usage read adds one reading, however often the screen redraws. The menu bar, Mission Control and the Usage page each re-read usage every minute; a timed re-read is skipped when the same usage was read in the last 30 seconds or is being read, so they share one read instead of scanning twice, while the menu's Refresh always reads again. Two reads can still land seconds apart; measuring across at least 45 seconds keeps those from showing as 0/min. It says "measuring throughput…" until such a read exists, about a minute after opening. The menu bar item is the green logo with today's token total beside it and, from the second usage read a minute later, the throughput, for example `2.73B · 1.20M/min`; nothing shows beside it until the first usage read. Hover it or open its menu for today's tokens with the same throughput, for example `2.73B tokens · 1.20M/min`; usage is re-read every minute while Screddy is open, so a separate speedometer menu bar item is not needed. The menu bar, the bar, Agent activity and the Usage accounts list share one usage window. It moves to the new local date within a minute of midnight, even while no environment is connected or a read is still running, so every "today" total starts over at midnight.
Under the Mission Control header, a card shows the latest thing from each connection in the past week: the newest email, Slack message, Linear issue, task, lesson and so on, one card at a time with its source and how long ago. Gmail, Slack, Linear and Google Tasks cards carry their own colour logos; the other sources keep a plain icon. When something new arrives, it shows each card for 10 seconds once and then stays put; it goes through them again every 4 hours while the app stays open. It holds while your pointer is over it. You can also move it yourself: swipe left or right with two fingers on the trackpad over the card to go to the next or previous one, or use the arrow. Each change slides the new card in from the side you swiped toward, with a short fade; it is skipped when Reduce Motion is on in macOS. Clicking a card opens it when it has a link. Each card has a short context line under its title; for email, that is who sent it and the first line of the message, so "Booked a call" also says who booked it.

Items due today or overdue also show on every other page, in a small banner at the top of the window. It appears when something new is due, shows each item for 10 seconds once, then steps aside until something new is due or 4 hours have passed. Clicking it opens the item, or Mission Control when the item has no link. The X hides that item until the next day on this computer. Mission Control keeps its own cards, and this banner stays off that page. The moon on the banner, or the moon at the bottom of the sidebar, turns on silent mode, which hides both banners until you click the sidebar moon again.

The card also leads with up to five short insights that your text-generation model (Settings → the model used for thread titles and commit messages) writes from the past week's items, such as who is waiting on you or what has gone quiet. Screddy asks once each time Mission Control's feed refreshes, sending only the item titles, details, sources and times. It only asks a model signed in with a subscription, such as a Claude plan or ChatGPT, that still has usage left: a model on an API key or a custom endpoint is skipped, so insights never add a per-use bill. Each insight is marked with a search icon and the label "Insight"; if the model is unavailable the card shows only the latest items.

To connect SRCOS, set `srcosTenant` and the absolute path `srcosCredentialFile`. Store the HTTPS `origin` and access `token` together in that separate JSON file with owner-only permissions (`chmod 600`). If the token already lives in a dotenv file, the JSON file can name it instead of holding a copy: `{ "origin": "https://…", "tokenEnvFile": "/absolute/path/.env", "tokenEnvKey": "NAME_OF_THE_KEY" }`. The dotenv file must also be owner-only. It is read the way dotenv loaders read it: a later line for the same key wins, a ` # comment` after an unquoted value is ignored, and a key emptied with only a comment after it (`KEY= # retired`) counts as not set.

With `srcosCredentialFile` set, Mission Control also reads lessons from your learning corpus through the same connection (`srcosTenant` is not needed for this). The corpus answers "what applies to this kind of work", not "what is newest", so Screddy asks about five recurring kinds of work and keeps the twelve most recent lessons across the answers. If the server offers a newest-lessons tool (`mcp.corpus.corpus_recent`), Screddy uses that instead and shows the twelve newest lessons outright. When every search comes back empty, the source is shown as unavailable rather than as having no lessons. Each lesson shows on the Context map with its date in front, as `2026-11-27 · Check the branch before deploying.`, and never takes a row in the priority list. To gather them under one chip, give a focus `"sources": ["lessons"]`.

To show your own physical health readings on the Context map, set `healthCommand` in `mission-control.json` to the absolute path of a local MCP server (stdio) that offers a `health_window` tool. Mission Control runs it with no arguments, asks for the last 90 days, and shows the seven most recent days that have readings, one line per day with the date in front (steps, distance walked, flights climbed). Give a focus `"sources": ["health"]` to gather them under one chip. Health readings stay on this screen: they never take a row in the priority list, are left out of the **Organize with Grok** draft and of agent handoffs, and are removed from what connected apps can read through Mission Control. Journal entries from the same tool are not read.

Mission Control routes and prioritizes tasks locally by default. Enter your own OpenRouter API key in the optional JEV onboarding step, or set it up later under **Settings → General → Mission Control**. Screddy verifies JEV and stores the key in encrypted desktop storage. An independently configured `jevCommand` remains available when a saved OpenRouter key is absent. To show Cursor Cloud activity in Screddy, set `cursorCloud` to `true` and supply `CURSOR_API_KEY` to the desktop process through its environment.

## Free disk space

Settings › Maintenance › Cleanup has one **Clean up** button. It prunes the uv, pnpm and npm download caches with each tool's own command, removes worktrees whose branch is merged and that have no local files, and deletes browser captures and rotated logs older than two weeks unless you set other limits. Project folders, worktrees with changes, and Codex or Claude history are never touched, so paths tied to projects and environments keep working.

## Automations

**Automations** in the sidebar, under Mission Control, opens its own page listing every scheduled task across all projects and environments. Use the scope picker at the top to narrow it to one project or environment. The same list is still under **Settings → Automations**.

On macOS the desktop app can also read every job this Mac runs on its own: launchd jobs (your launch agents and the system-wide agents and daemons, through `plutil` and `launchctl`), `crontab -l` lines and Codex automations in `~/.codex/automations`. For each it reports the schedule in plain words, whether it runs on a timer, stays running, starts at login or runs on demand, the command or script with secret values hidden (after a flag such as `--token`, in an assignment such as `API_TOKEN=…` or `TOKEN=…`, or in a URL query such as `?token=…`, with the parameter name URL-decoded first), and its state (running, ready, failed with its exit code, paused, disabled or not loaded). A launchd entry that sets an hour but no minute reads as every minute of that hour (for example "Daily, every minute 08:00–08:59"), since that is how launchd runs it. Likewise a month without a day runs on every day of that month, so it reads as, for example, "Daily at 08:00 in December". System-wide daemons in `/Library/LaunchDaemons` show their real state from `launchctl print system/<label>`, and their disabled overrides come from the system domain rather than yours. A cron job's name is its program, never a `NAME=value` set before it, and a quoted program path such as `"/opt/my tasks/sync"` keeps its name (`sync`), read the way the shell reads it: a redirection right after it (`>/tmp/out`) is not part of the name, and `\"` inside double quotes is a literal quote, while a backslash before an ordinary character, as in `"say\q"`, stays; a value that mixes bare and quoted text, such as `TOKEN=prefix"a b"`, is hidden in full, and an unclosed quote hides the rest of the line. A daemon stopped by a signal shows as failed, for example "Stopped by signal 9". Reading changes nothing. These jobs show under **On this Mac** on the Automations page and in **Settings → Automations**, grouped into scheduled, always running, at login and on demand; **Refresh** reads them again. Each job has an **Edit in chat** button that opens a new chat in your default project with the job's name, file, schedule, command and state filled in, so the agent can read the file and change it with you. Every job on that list also has a **Delete** button. After you confirm, a launchd plist or a Codex automation folder moves to the Trash, so you can put it back, and a launchd job is unloaded with `launchctl bootout`. A cron line is removed from your crontab. A system-wide launchd job asks macOS for an administrator password when the Trash cannot take the file. If a launchd job is running at that moment, unloading it also asks launchd to stop that run. Delete reads the list again first and refuses if that job changed since the page loaded. **Edit in chat** is still there when you want to change a job instead of removing it.

## Token usage across Claude profiles

The Usage page and the menu bar token count add up Claude Code usage from every Claude profile on the machine: `~/.claude`, any `~/.claude-*` folder, and the folder in the server's `CLAUDE_CONFIG_DIR`. Switching profiles between sessions does not hide earlier usage, and a message stored in two profiles is counted once. A Claude provider with its own home path under **Settings → Providers** adds that home to the count, so pointing chats at another account keeps every profile's earlier usage. A profile kept anywhere else (for example `~/TeamNebula/team-context`) is counted once you add it as a usage account: the `usageAccounts` server setting maps an id to a provider (`claude`, `codex` or `grok`), a label, a home folder (`~` works) and `enabled`. Screddy then reads that home's `projects` folder for Claude, or its `sessions` folder for Codex and Grok, and the Usage page names the folder with the account's label. A folder Screddy already reads, such as `~/.claude`, is still counted once; adding it only gives it a name. Turning an account off leaves its folder out of the totals, even a folder Screddy reads by default such as `~/.claude`; removing the account instead returns that folder to the default. A wrong path shows up as a missing folder rather than an error. Each account is kept as its own entry, so editing one never overwrites another. To add one, open **Settings → Providers → Usage accounts**, click **Add account** and pick the home folder (**Choose…** opens a folder picker). Screddy suggests the app from the folder name (a name containing `codex` or `grok` picks that app; anything else is Claude Code) and a name from the folder, and refuses a relative path or a folder or name that's already added. Each account's row shows its tokens and sessions over the last 30 days, "No projects folder found" when the path is wrong, and a switch to stop counting it without removing it. **Usage** sits in the sidebar right under Automations, and the bar-chart button at the bottom of the sidebar still opens it too. The Usage page opens with **Right now**, the menu bar's numbers in full and re-read every minute: today's tokens and API-estimate cost, throughput in tokens per minute, this week, the last 30 days with its session count, the top model, today's mix of input, cached, cache-write and output tokens, and each provider's plan with its 30-day tokens. A sign-in that names no plan, such as "Grok account", shows no plan rather than "(account)", here and in the menu bar. Its **Breakdown** has an **Account** view next to Model and Day: one row per folder Screddy read in the chosen window, busiest first, named by its account (or its home folder, such as `~/.claude`), with sessions, share and tokens or cost. A named account also shows its home folder under the name. Folders with no usage and no account name are left out, a missing account folder says so, and **Add or manage usage accounts** opens Settings → Providers. The menu bar token menu names the model you used most in the last 30 days at the top, lists providers and their models from most to least used, and shows each provider's signed-in plan. A Claude Max 20x account reads **Ultra**; the tier comes from `claude auth status` for the profile Screddy's Claude provider uses.

**Cursor and Devin count too, wherever you run them.** Their usage sits in your account, not in files on your machine, so Screddy can read Cursor only with a Cursor API key and cannot read Devin at all. If [Token Monitor](https://github.com/Screddyice/token-monitor) is installed, Screddy fills the gap from its daily history (`daily-history-calendars.json` in Token Monitor's data folder, which Screddy never changes). It takes only the days it has no usage of its own for, so nothing is counted twice. The menu bar, Mission Control and the Usage page all use the result, and **Account** lists those tokens under **Token Monitor**. The history has no hours, so a 24-hour view leaves these tokens out, and it is skipped when Token Monitor keeps its days in another time zone.

## Continue a thread on another machine (Device Transfer)

A thread's menu (right-click it in the sidebar, or use the menu in the chat header) has **Continue on another machine**. It takes you through the three things a handoff needs, in order:

1. **Pair the machines.** On the machine you want to hand off to, open **Settings → Connections** and create a pairing link. On this machine choose **Continue on another machine → Pair another machine…**, which opens the pairing dialog in Connections, and paste the link. You do this once per machine.
2. **Put the project there.** A paired machine that does not have the thread's project yet shows as **Set up on <machine>…**. It opens the add-project dialog for that machine, which clones the project and copies only the env files you tick.
3. **Continue.** A machine that has the project shows by name. Picking it opens a new draft there, in the same project and on the same branch, with the original thread attached as history and a short message asking the agent to read it, check that its checkout is on that branch with the latest commits, and carry on. Nothing runs until you send it, so you can edit the message first. The original thread stays where it is.

The draft also carries the original thread's history as an attached file, so the new machine can read it even when it can't reach the first one. If the first machine is off, the file is the last copy this device saw, and the message says it may be missing the latest steps. If this device never opened the thread, nothing is attached, and the message asks you to explain what was happening.

**When the thread's machine is offline**, you don't need the menu. Send a message as usual and, if another connected machine has the project, the thread continues there by itself: your cloud server first, otherwise another machine. Your message goes along with the history and is sent at once, and the original thread shows **Continued on <machine>**. A message with attachments still waits for the machine to come back.

Once you send that first message, the new thread shows a card above it: **The Device Transfer is complete**, with the machine it came from, the branch and the original thread's name.

The original thread then shows **Continued on <machine>** above its composer, with **Open thread** to jump to the new one. If you start more transfers and never send them, the notice keeps pointing at the last one you did send. Once this device has seen the new thread, from either side, the notice stays even while the machine it points to is disconnected. That notice is saved on the device you transferred from, so another device looking at the original thread does not see it yet.

If the branch on the first machine has commits that are not pushed yet, they are pushed first. That only happens while the first machine's checkout is still on the thread's branch; if it has moved to another branch, nothing is pushed and the message says the branch could not be checked. Uncommitted changes come too: they are committed as one work-in-progress commit on a new branch, which is pushed, and the thread continues on that branch. This moves the first machine's checkout onto the new branch. It only happens while that checkout is still on the thread's branch and has a remote, and the machine doing the push checks the branch again itself before changing anything; otherwise the changes stay behind and the message says so.

When the first machine is offline, only the previously synced history is available. New local commits and uncommitted edits stay there.

### Back up unfinished work

Turn on **Back up unfinished work** in **Settings → Labs** for each machine whose work you want saved, then fill in the two boxes under it on the desktop or web app: the GitHub accounts whose work may leave the machine, and the names whose work never may (type `none` if there are none). Nothing is saved until both are filled in. The phone has the on/off switch under **Settings → Labs**. In the settings file these are `workBackup`, `crossMachineOwners` and `crossMachineExcluded`. After every turn, that machine saves the thread's commits and uncommitted changes to a hidden ref in the same GitHub repository (`refs/screddy/backup/…`), so the work is there even if a laptop closes suddenly. Your checkout, branch and staged files are not touched, no branch appears on GitHub, and no CI starts. Each thread keeps only its newest backup.

It needs the `gh` command signed in, and only runs for private repositories. An excluded name counts wherever it appears: the repository, the folder, the project or the thread title. Capitals, spaces, dashes and underscores make no difference. New or changed files that usually hold secrets, such as `.env`, `.npmrc` and key files, stay on the machine, and a commit you never pushed that has one of those files stops the backup. Other files are not scanned for secrets, but the repository's own pre-push checks run and can refuse a backup. A backup that fails is written to the server log and never holds up a turn. Anyone with access to the repository can fetch the hidden ref. Nothing picks a backup up by itself yet; to read one, run `git ls-remote origin 'refs/screddy/backup/*'` and fetch it.

A thread can also sit in a folder that holds many repositories, such as `~/projects`. After each turn the machine then looks at what the thread's commands and edits named, helper agents included, and backs up each of those repositories that has unfinished work. The thread stays where it is when an excluded name appears in its messages or commands, when it used a repository from an account that is not allowed, or when it used more than ten. If a repository has unfinished work in two checkouts, neither is backed up, because one would replace the other.

When such a thread moves, the other machine opens each repository in its own worktree, made from the clone it already has in the same folder. On the way back, the work returns to the checkout it was saved from. All repositories are checked first: if one of them also changed here, or another thread is working in it, none of them is touched.

The server can also take a backup over. On a machine that has not seen the thread, it opens the work in a new worktree; on one that has, it moves that checkout forward, commits and uncommitted changes included. It only does so when the checkout still holds work both machines already had. If both changed, or a file is in the way, even an ignored one, it stops and changes nothing. Secret files that stayed on a machine are left as they are. It also waits for other threads: a folder is never moved while one is working in it. Apps can ask for this with the `git.takeOverWork` request, which says why when it stops.

### Let the phone switch between your Mac and the cloud

On the phone, open each machine's settings and choose **Use as my Mac** on one and **Use as my cloud server** on the other. From then on every message goes to the Mac while it is reachable and to the cloud while it is away, for threads you have and for new ones. Above the message box the phone says which machine takes the next message and why; tap it to keep a thread on one machine instead.

A project that is a folder of repositories works the same way: the phone matches it to the folder with the same name on the other machine, such as `projects` with `projects`. A thread there can move once its machine has checked it, which happens after each reply. A new thread can start on either machine. The agent is told which folder each repository continues in, and you are told which repositories had files that could not move.

When a thread changes machines, the conversation goes with your message, and its saved files open in a worktree of their own on the other side. When the Mac comes back, your next message returns to the original thread with the cloud's commits and edits. Nothing starts because a connection changed: a thread only moves when you send, and one that is still working stays where it is.

If it can't move safely, nothing is sent and your message stays in the box with the reason. That happens when both machines changed the files, the original thread went on by itself, the agent is not signed in on the other machine, or the message has attachments. If only the files could not come, for example because the repository is public, the conversation continues and the phone says so.

Both machines need the repository as a project, with **Back up unfinished work** on for files to move. The phone remembers each machine's allowed and excluded lists, so they still apply while that machine is off. If the Mac was away, the phone looks for it again when you open a new thread or start typing, so you don't have to wait for it to notice.

## Remember which threads were open (ClaudeMem)

`node integrations/open-threads-memory/sync.mjs` saves the names of this machine's threads to [ClaudeMem](https://github.com/thedotmack/claude-mem), under the list `screddy-ide-open-threads`, so you can see what you were working on from another device while this one is off. It saves two lists: the threads still open in the sidebar (not settled or snoozed), and the 15 you used most recently, settled or not. Only thread names and project names are saved, never prompts, replies or paths. If ClaudeMem cloud sync is on, those names go to your ClaudeMem account.

The desktop app also saves the same lists by itself when the machine's battery is at 5% or less, plugged in or not, once each time it dips that low, so a laptop that runs flat leaves a current record behind. That needs the app open and ClaudeMem's worker on its default port (37701); if ClaudeMem is not running, nothing is saved and nothing is shown.

The script reads the IDE's database without changing it and needs the ClaudeMem worker running on this machine. Each run replaces the previous lists; it does not run on a schedule by itself, so the saved names are as fresh as the last run. Add `--dry-run` to print what would be saved, and `--base-dir <folder>` if the IDE keeps its data somewhere other than `~/.screddys-ide`.

## Usage from other machines

Screddy counts Claude Code and Codex usage from transcript files on this machine, so sessions that run somewhere else (a server, a CI box) are missing until you pull them in. `integrations/remote-usage/pull.mjs` does that over ssh. List the machines in `~/.screddys-ide/remote-usage.json`:

```json
{
  "remotes": [
    {
      "id": "build-box",
      "label": "Build box",
      "ssh": "<ssh host or alias>",
      "sources": [
        { "provider": "claude", "path": "/home/<user>/.claude/projects" },
        { "provider": "codex", "path": "/home/<user>/.codex/sessions" }
      ]
    }
  ]
}
```

`node integrations/remote-usage/pull.mjs` then runs a small script on each machine (sent over ssh, nothing is installed there; it needs Node) and writes a usage-only copy of the transcripts changed in the last 3 days (`--days N` for more) under `~/.screddys-ide/remote-usage/<id>/`. The copy holds token counts, model names, ids and timestamps: exactly the fields Screddy's usage readers select, and never a prompt, a reply or a folder path. Run it again to refresh; each file is replaced whole. `node integrations/remote-usage/pull.mjs --accounts` prints the usage accounts to add under **Settings → Providers → Usage accounts** (or `usageAccounts` in the server settings) so the Usage page counts each machine under its own label. It does not cover sessions a vendor runs in its own cloud, since those leave no transcript you can reach.

For live totals instead of transcript copies, pair a [Token Monitor](https://github.com/Screddyice/token-monitor) hub: **Settings → Providers → Token hub** takes the hub URL and its shared secret, and every device running the Token Monitor agent that posts to that hub then shows up on **Usage** under **Token hub** with today's, this month's and all-time tokens. The hub aggregates across machines, so one pairing covers the Mac, a server and every cloud environment running the agent; the secret is stored with the server's other provider secrets and is never sent to connected clients. Pulling transcripts still earns its keep for per-session detail, so the two sit side by side.

## Agent Sync for Claude Code, Codex and Cursor

Agent Sync is a small hook plug-in that Claude Code, Codex and Cursor run at the start and end of each session and each turn, including sessions you start outside Screddy. Set it up for all three with:

```bash
node integrations/agent-sync/install.mjs
```

Name tools to set up only some (`node integrations/agent-sync/install.mjs claude cursor`), use `status` to see where it is installed and when each tool last reported, and `uninstall` to remove it. It adds its entries beside your own hooks in `~/.claude/settings.json`, `~/.codex/hooks.json` and `~/.cursor/hooks.json`; for another Claude or Codex profile, run it again with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set to that profile. Codex asks once whether to trust new hooks; approve them there. Restart Cursor after installing. The hooks run the same Node that ran the installer; with Homebrew's Node they use its `/opt/homebrew/opt/node` link, so `brew upgrade node` does not break them.

Each event adds one line to `~/.screddys-ide/userdata/agent-sync/` (or below `T3CODE_HOME`): the tool, session id, folder, model and transcript path, never your prompts or replies. Screddy uses it two ways. Usage counts Claude Code and Codex transcripts in any folder a hook reported, so a profile you never added under Usage accounts is still counted, once. And **Usage › Right now** lists **Agent sessions**: each Claude Code, Codex or Cursor session reported in the last hour (or still working, up to six hours), with its folder, model, turns and when it last reported. Peer reviews, which run in throwaway `agent-peer-*` folders, are left out of every agent list and count, though their tokens still count toward usage. Cursor's token counts still come from your Cursor account, since Cursor's hooks do not report tokens. Lines older than 93 days are deleted.

Agent Swarm shows the output rate, burn rate and session tokens for each running thread. Token counts arrive when a reply ends, so a running agent that has produced nothing in the last 30 seconds shows **Working** instead of `0 tok/s`. Devin sessions that pass through Claude Code's hooks are no longer listed as Claude Code; Devin's own usage feed covers them. A Claude Code thread inside Screddy takes those numbers from the turn that is open. Grok sends its current context size on session updates. That size is the session total, and the rate is how fast the size grows. Screddy also reads that size from the Grok transcript while the turn is open. Cursor does not report token counts, inside Screddy or outside it, because its turns and hooks carry none.

Settings › Sharing & access lists every device signed in to this Mac's Screddy. Each row now says what it may do in plain words, "Full access", "Chat only" or "3 of 16 permissions", and hovering lists the allowed actions. A grey dot means the device is not connected right now. This Mac shows as "Screddy Desktop".

A device with less than full access has a **Give full access** button. It gives that device every permission the device you are using has, never more, with no new pairing link. If it is connected, it reconnects on its own with the new permissions.

If the Cursor CLI has taken over Grok on your machine (it leaves `~/.cursor/grok-switch.json`), Screddy no longer tries to update Grok itself, since `grok update` refuses in that state; update it through Cursor (`cursor-agent update`). Grok's usage meter also keeps working when the Cursor CLI stores its own Grok session, without an email, in `~/.grok/auth.json`.

## Text Screddy over iMessage

Settings › Messages is where you choose how you text Screddy (iMessage, WhatsApp, Slack or Telegram; the Telegram settings moved there). For iMessage it shows whether BlueBubbles and this bridge are answering, without showing the password, token or phone numbers. WhatsApp and Slack are not available yet.

The iMessage bridge lets you start and steer threads by texting. It runs on the Mac that runs Screddy, next to a [BlueBubbles](https://bluebubbles.app) server, and drives Screddy through its own `t3 thread` command. Both have to be running, so texts get answers only while the Mac is awake.

1. Install BlueBubbles Server and sign its Messages into an Apple ID made for Screddy, so you text Screddy like any contact. Note the server password in BlueBubbles' settings.
2. Save the password alone in a file and run `chmod 600` on it.
3. Create `~/.screddys-ide/imessage-bridge.json`:

   ```json
   {
     "blueBubblesUrl": "http://127.0.0.1:1234",
     "blueBubblesPasswordFile": "<absolute path to the password file>",
     "webhookToken": "<output of: openssl rand -hex 24>",
     "allowedSenders": ["+15555550123"],
     "botHandle": "<the iMessage address people text>",
     "replyTo": "<the iMessage address that should receive replies>",
     "defaultProject": "<absolute path to your default project>",
     "projects": { "nebos": "<absolute path to that project>" }
   }
   ```

   `allowedSenders` lists the phone numbers or emails that may text Screddy; texts from anyone else are dropped. `botHandle` is the address they text, used when that address is on the same Apple ID as the sender so the bridge can reply in that chat without looping on its own messages. `replyTo`, if set, is the address the bridge texts back to, even when that is a different 1:1 chat than the one it listened on. `t3Command` defaults to the launcher the app writes at `~/.screddys-ide/bin/t3`, and `listenPort` defaults to 4319.

4. Start the bridge with `node integrations/imessage-bridge/bridge.mjs`. In BlueBubbles, open **API & Webhooks**, add a webhook for **New Messages**, and paste the URL from `node integrations/imessage-bridge/bridge.mjs webhook-url`. Keep that URL private: its token is what proves a webhook came from BlueBubbles.

Text `new: <task>` to start a thread in your default project, or `new nebos: <task>` for a named one. Every other text goes to that chat's current thread, and the agent's reply comes back when the run ends. `status`, or a question like "what tasks are you running right now" or "can you help me see what's running", comes back as one plain text with a line per chat: what is waiting on you first, then what is running, what is left and what finished, up to five lines plus a count of the rest. Each line names the project and the chat. Those texts never include internal IDs, ticket keys, links, file paths or counts of entries. Work you start by text goes on a list that survives restarts. It texts you only for real updates and actual hold-ups: when a piece of work is finished, and right away if something is blocked or waiting on you, saying exactly what it needs. Automatic follow-up prompts, including the IDE's own self-prompts, never text you on their own, and neither does progress such as "started" or "almost there". It says once that something is waiting and does not remind you. When a chat goes quiet with its work unfinished, the bridge resumes it once, without a text; if that does not help, or work you queued never starts, it stays quiet and `status` still lists it. Starting work by text gets a short "Started." back. Earlier versions sent reminders and nudges, and a failed or unanswered nudge went out again on every 20-second autopilot check, and on 2026-11-30 Messages started rejecting every send from the Mac (error 4, then 33 in `chat.db`) after a few hundred repeats. The ledger only tracks work that is still open: an IDE thread that is already finished when the bridge first sees it is skipped. A task counts as finished when its thread is settled, when the assistant reports it done, or, for a [Standard](#auto-and-standard-chats) chat, when its run completes, needs nothing from you and has no unmerged pull request. It used to be added as a new finished task on every check, which grew the ledger by about 6,800 rows an hour. `forget` detaches the chat, `models` and `use <model>` switch models (see below), and `help` lists the commands. The help menu is only sent when you text `help` or `?`. When an agent stops to ask you something, the bridge says so; answer it in Screddy. Emoji tapbacks and reactions are ignored.

### Texting assistant

Add `"operator": true` to the config and Screddy answers you through one durable assistant chat instead of the `new:` commands, like a natural chatbot that remembers the conversation. Your first plain text starts a chat titled "Texting assistant" in your default project. That same thread is reused after a bridge or app restart. Conversation history is stored in `~/.screddys-ide/imessage-bridge-state.json` (under `baseDir`); older turns are summarized once the recent history reaches its cap. It opens with the instructions in `integrations/imessage-bridge/operator-brief.md`, followed by your text. Every later text goes to the same chat and includes a context pack: recent iMessage history, the summary of older turns, and live IDE state (running threads and their goals, the agent count, and anything waiting on you), so follow-ups like "what about the second one?" make sense. Replies are short plain texts, with no markdown, links or `t3-thread://` URIs. The assistant reads and acts through Screddy's own tools: it lists chats waiting on you, reads them, prompts a chat you name and answers its questions. Text it to settle a chat and it settles the one you name, asking which if two titles fit; it never settles a chat on its own. To operate a Mac app it uses the `screddy-computer-use` server (Cua Driver) first, or `agent-desktop` when you ask for it, so those servers must be in your Claude config. It waits while Grok Bot is using the computer and leaves security prompts to you. If you ask it to read something on this Mac that is not sensitive, that text is the approval for that one read. It never texts you a password, a key, a token, or the contents of a private file. An existing chat gets that sentence attached to later texts, because it opened before the brief included it. It only answers a one-to-one iMessage chat with an address in your config. Group chats, SMS and messages whose sender does not match the chat are ignored. The brief tells it to text you and wait for a yes before deleting, force-pushing, spending money or messaging anyone else. It merges a PR on its own only after you told it to keep going and every check on the exact head passes. It uses an admin override only when a missing review is the last thing blocking, and in `teamnebula-ai` repos only for a PR you named. To text yourself, set `botHandle` to your own number, or to a list of your number and your Apple ID emails since your iPhone may send from any of them, and `replyTo` to your number. Every one of those chats then reaches the same assistant chat, and replies arrive in the `replyTo` chat. Messages stores two copies of each text you send yourself, so the bridge answers only the first copy of the same words in the same chat within 30 seconds. Reports the assistant writes on its own, such as a swarm's, are each texted once, even when another assistant run starts within the same 20-second check. A run still being written when the bridge checks is read again on the next check, so a report it ends with isn't missed. The assistant can look up past lessons with `corpus_search` and, only when you ask about your health, read Shawn's Corpus (`health_window`, `health_trends`, `quinn_health_breakdown`). Neither comes from Screddy: register them with the assistant's provider. For Grok, `grok mcp add -s user corpus bash -- <smart-agents>/plugin/bin/smart-agents-mcp` with `-e` for the same `CORPUS_GATEWAY_URL`, `CORPUS_GATEWAY_TOKEN_ENV` and `CORPUS_GATEWAY_ENV_FILE` Claude Code uses, so the token stays in that env file, and add the health server at project scope in your default project so other chats don't get it. Grok starts a project-scoped server only in a folder you trust. The brief keeps health data out of other chats, swarm parts, PRs and files. It also has the assistant ask JEV (`jev_decide`, register it with `grok mcp add -s user jev ~/.local/bin/jev-mcp`) what each text means (status, act, swarm, chat) and which chat it names. Before acting on a pick below 0.80, or within 0.20 of the next label, the assistant texts you a question instead of guessing; a status question or small talk just gets answered. JEV only advises, and never sees health data, secrets or client work. `forget` starts a fresh assistant chat with your next text and clears that chat's stored history. The bridge does not send a filler acknowledgement while the assistant works.

### While a conversation moves to another model

When you pick a model from a different provider in a chat, the next message carries the conversation over. While the transcript is being prepared, the row at the end of the chat counts the seconds ("Preparing a transcript of this thread · 4s") with a moving bar on desktop and a spinner on the phone. This normally takes a few seconds. After 15 seconds the note changes colour and says it is running long, so you can tell a stuck transfer from a slow one. **Skip** sends your message without the earlier conversation, and **Cancel** goes back to the previous model. There is no percentage, because the app cannot know how much is left. In the chat, the earlier conversation stays folded under the Cross-model note until you press Show, and words you typed in that message stay on screen.

### Switching models

With `operator` on, text `models` to see every provider and model Screddy can run right now, with the one you're on marked. Text `use claude`, `use grok`, `use opus` or `switch to claude sonnet` to move the texting chat to another model. Names are matched without caring about case, against provider ids, model ids and display names, and small typos still match. A name that fits models on more than one provider gets a "did you mean" question, and a name that fits nothing gets the list of providers you can use. The list is read live from the server with `t3 thread models --json`, so any provider you add to Screddy shows up without a bridge change.

A model change on the same provider switches the chat in place (`t3 thread configure`). A change of provider starts a new "Texting assistant" thread on that model (`t3 thread start --provider <id> --model <slug>`), because a thread can't change providers mid-conversation. The new thread opens with `operator-brief.md`, a note that it took over from the old model, and the conversation summary and recent texts, and the chat is bound to it. The bridge then texts back, for example "Switched to Claude Sonnet 4.5. I carried over what we were talking about." The chosen model is saved in the bridge state file (`models`) and reused when `forget` starts a fresh chat.

When a run fails, the bridge texts what went wrong in plain words, with no raw errors, ids or stack traces: a sign-in that expired, a provider that isn't available, a usage limit, a timeout, or a chat Screddy no longer knows about. For the texting chat it does not ask first. It tries the other models Screddy can start, other providers first, until one answers, then says what happened ("Grok needs you to sign in again in Screddy. So I switched to Claude Sonnet 4.5.") and sends your text there. If none of them start, it says once that every model is unavailable. The same walk runs when you ask for another model that works, including "switch it to another model that is available", "use a model that works", or a bare "switch" right after it just said a model was unavailable. That request is not sent to the model that failed. A named model, such as `use claude`, still switches to that model.

`t3 thread models` and `t3 thread configure` ship with this change. Until your installed app includes them, `models` and `use` text back that the model list could not be read, unless `t3Command` points at a build of this repository's CLI.

### Your texting chat stays private

The texting chat is your own conversation, not work, so nothing that reports on your work includes it. The bridge also strips secret-looking values out of its own log lines before they are printed. The bridge records every thread it makes for the chat, including the new one after a model switch, under `operatorThreads` in its state file, and every such thread is titled "Texting assistant". Status texts, the agent count, the live IDE state in the context pack, proactive and autopilot texts, and autopilot's hand-offs all skip those threads, along with any other chat titled "Texting assistant". Mission Control leaves them out of its Recent, Running and Needs-you lists, its counts and its agent activity, while Blurt mode on the Context map still finds the newest one to talk to. The sidebar, sidebar search and the command palette leave them out too. If the provider session for that chat is gone, Screddy opens a new session and keeps the chat. A sign-in failure still stops there. Internal checks are skipped the same way: chats titled as a session, install, smoke or health check, an auto test, a canary or a probe, or ending in "texting assistant check", never wake autopilot and never get a wrap-up text. The patterns are `INTERNAL_TITLE_PATTERNS` in `integrations/imessage-bridge/core.mjs`.

### Swarms

Text "swarm: <task>" and the assistant splits the task into independent parts and calls Screddy's `t3_swarm_run` tool. The tool spreads the parts over every model that can run a child task now (or the models the assistant names) and runs each as a child task in its own worktree. When every part has finished, the assistant writes one report starting "Swarm done:". The bridge texts it to you, because it texts any reply the assistant writes on its own, not just answers to your texts. Any agent in Screddy can call `t3_swarm_run` too.

### Autopilot

Add `"autopilot": true` (it needs `operator` on) and Screddy keeps every chat going on its own. Every 20 seconds the bridge lists every chat with `t3 thread list --all-projects`. It ignores runs that had already ended when it started, chats that are still running, settled or snoozed, chats set to [Standard](#auto-and-standard-chats), every texting-assistant chat, and internal checks. A chat you set to Auto gets one extra check first, so the server can send its own next prompt. When a chat's latest run finishes, fails or stops to wait on you, the bridge hands it to the assistant chat, which reads it and does one of three things:

- sends that chat its next prompt itself, and you hear nothing;
- replies `ASK <question>`, which is texted to you, and your answer goes back through the assistant;
- replies `DONE: <result>`, which is texted to you.

Each unsolicited text covers one chat in one or two short sentences: what is new and what you need to decide. It opens with the chat's title unless the last text, within three hours, was already about that chat. If a chat stops to wait, the assistant reads it and texts you the actual question, even when the same run stops a second time. If the assistant can't read it, you get "<chat> needs you." The length rule is `SHORT_TEXT_RULE` in `integrations/imessage-bridge/core.mjs`. `operator-brief.md` repeats it, and every reply and autopilot step carries it, so a chat that is already open follows it too. Ask for detail and you get the full answer. These texts only go out for a meaningful outcome or something that needs you — never for an internal check, probe or tool test, and never as a help menu. `"proactive"` defaults to on whenever autopilot is on; set `"proactive": false` to keep autopilot working in the background without texting you. Events are deduped (one text per finished run). Items that need you — an approval, sign-in, decision or question — go out immediately. Other updates are batched, and during quiet hours (11 PM to 7 AM America/Los_Angeles) they wait until morning.

There is no step limit; a chat stops only when it needs you or is done. The ask-first and merging rules in `operator-brief.md` still apply. Autopilot shares your text chat's queue, so a text you send waits for any autopilot step already in progress. `t3 thread list --all-projects` ships with this change, so until your installed app includes it, point `t3Command` at a build of this repository's CLI.

Every outgoing text also passes a send guard (`integrations/imessage-bridge/guard.mjs`) that no other code can bypass. Updates go out as few, fuller texts: paragraphs are packed into one text of up to about 1,800 characters instead of one text each, and everything one autopilot check has to say goes out together. The guard allows at most 8 texts in any 5 minutes and 30 in an hour, and after 3 failed sends in a row it stops texting for 15 minutes (doubling on each repeat, up to 4 hours). A text over those limits is not lost: it is held and, within a minute of the limits allowing it, sent oldest first. Held updates are joined into one "Catching up on N updates" text as far as they fit, and the rest follow in the next one. A long reply is split into numbered texts, such as (1/2), instead of being cut off. Only an exact repeat to the same chat is dropped: within 10 minutes for longer texts, and within a minute for short replies of 40 characters or less, so a real second "Done." still goes out. The chat's memory only records texts that actually went out; a held text is recorded when its catch-up text is sent. On 2026-11-30 a loop sent about 480 texts in three hours and Apple signed the Mac out of iMessage; the guard keeps any future loop to a handful of combined texts.

The bridge only listens on `127.0.0.1`, so BlueBubbles must run on the same Mac. To keep it running after you log out, start `bridge.mjs` from a launchd agent with `KeepAlive`. That agent must run the script from a checkout of `main`, not from a feature worktree. Use [`integrations/imessage-bridge/imessage-bridge.json.example`](integrations/imessage-bridge/imessage-bridge.json.example) and [`integrations/imessage-bridge/install-launchd.sh`](integrations/imessage-bridge/install-launchd.sh) to render the plist without loading it. A local app can POST plain text to the webhook URL plus `/notify`; the bridge records those texts so their echo is not treated as a command.

For the Grok CLI pin, the context-provider file, self-prompt environment variables, Keychain-backed administrator, 1Password, and Bitwarden helpers, and the full local Mac layout, see [Local Mac setup](docs/user/local-mac-setup.md).

## Talk to Screddy through Blurt

On macOS, the voice button in a chat's composer, or Blurt's "Activate Jarvis" shortcut, turns on **Blurt mode** in the Blurt Mac app, starting a closed Blurt in the background (press it again to turn it off; every pane's button shows when it is on or off, right away, even when you switch it in Blurt, for example with the X on Blurt's bar). While Screddy is in front, what you say goes to the chat you have open and Blurt speaks the reply (see **Blurt mode in the IDE** below). Blurt mode on the Context map still runs its own voice session: Blurt listens and turns what you say into text, Screddy sends it to that chat, and when the reply comes back Blurt speaks it and listens again. The session stays on like a conversation: silence just keeps it listening, and it ends when you turn it off. It pauses when the chat needs your approval or an answer, or after about five minutes with nothing said, so the microphone is never left open. Starting voice never brings Blurt's window forward: a running Blurt is used as it is, and one that isn't running starts in the background. The loop lives in `useBlurtVoiceSession` (`apps/web/src/components/chat/useBlurtVoiceSession.ts`), so any screen can run a session. It also keeps the last thing you said and the last reply spoken, for a transcript.

**Blurt mode in the IDE.** When Blurt mode is on in the Blurt Mac app (its own shortcut, or the Home button) and Screddy is the app in front, Blurt hands what you say to the chat you have open instead of reading the screen: the request becomes a turn in that thread, the agent answers with everything it knows about the project, and Blurt speaks the reply. Each chat that can take a turn waits for Blurt mode over its own connection (`useBlurtModeHandoff`, `apps/web/src/components/chat/useBlurtModeHandoff.ts`), which never uses the microphone, so it runs beside a voice session. Say "write the next prompt" and Screddy puts its suggested next prompt in the message box and reads it to you; "send the next prompt" sends that suggestion. It only connects to a Blurt that is already running and never launches it. In every other app, Blurt mode keeps working the screen as before. The protocol is "Blurt mode handoff" in Blurt's `docs/AGENT_MCP.md`.

Blurt mode on the Context map talks to the same Texting assistant chat the iMessage bridge uses. It finds the chat by its title, "Texting assistant", so text Screddy once to create it. Voice waits while that chat is busy and pauses while it waits on your approval or answer.

Blurt can also do plain dictation. Whenever the desktop app on macOS finds Blurt installed, the composer's mic dictates with Blurt, with no setup. Only turning voice off is kept; another destination is switched back to Blurt while it is installed. Without Blurt, the first press of the mic asks you to set up a provider. To change it, open **Settings → Voice** and set **Transcribe with** (Blurt is under **On this Mac**). The composer's mic then hands each take to the Blurt Mac app, which records it and transcribes it with the same model its own dictation uses, so a change to Blurt's dictation model applies here too. Settings shows that model, read from the non-secret fields of Blurt's `config.json`. Blurt keeps recording through pauses until you press the mic again to stop (10 minutes at most), and everything you said lands in your draft. A Blurt too old for this ends the take at your first pause instead. If Blurt isn't installed, or is too old to speak the IDE voice protocol, the option stays listed with the reason and can't be chosen.

## Build and run on Apple Silicon

Use Node 26.12.1, pnpm 12.14.0, Xcode Command Line Tools, and Rust with the `aarch64-apple-darwin` target. From the repository root:

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm exec node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 --build-version 0.1.9
```

The optional `.env` step includes the upstream public T3 Connect configuration. The local build uses its own app bundle and stores server data in `~/.screddys-ide/userdata` and its macOS browser profile in `~/Library/Application Support/screddys-ide-v2`. Development uses `~/.screddys-ide-dev` by default. To run from source, use `pnpm run dev:desktop --no-seed`.

If a background service (for example a launchd agent with `KeepAlive`) keeps a server running for `~/.screddys-ide` after you quit, opening the app takes over from it, whatever version it runs: the app stops that server, waits for it to exit, and starts its own. If the service restarts its server first and takes the data folder back, the app stops it again and retries, up to four times, before it shows "This T3 home is unavailable". The service starts its server again after you quit the app, on the installed version, so you no longer need to stop it by hand. The app only stops a process its own server entry point started; a server from any other program or install (such as the stock `t3` service) is never touched and still gets that message. With "Local environment" turned off in Settings the app starts no server of its own, so it leaves the background server running. The four retries count again each time the app's server comes up, so a race later in the same session gets them too. The window opens while the app's server is still starting, so after such a retry it reloads once that server is up instead of staying on an error from the background server.

## Continuous integration

GitHub Actions runs `.github/workflows/ci.yml` on pull requests and on pushes to `main`. It runs the Mission Control and chat tests in `scripts/verify-screddy-ci.sh`. To check one commit on macOS as well, start **Package Screddy for Apple Silicon** by hand on `main` with the commit in `fallback_sha`: it runs the same script and posts its result on that commit.

Browser tests that mount the whole app, such as the split composer and model picker tests, talk to the fake environment in `apps/web/test/fakeEnvironment.ts`. It answers the environment's HTTP requests from the moment a test file loads. The app starts looking for its environment while its modules load, before any test runs, and if that first try fails it waits 3 seconds before trying again. When the fake answered only once a test had started, the first test in each file sat through that wait. That was enough to push the four-pane split composer test past the 15-second limit on CI runners. CI runners take two to three times as long as a recent Mac, so split a browser test that takes more than about 5 seconds locally: the split composer scenario, at 6.5 seconds locally, kept hitting the 15-second limit until it became four tests of about 2 seconds each. Split-pane assignments persist in `localStorage` (`screddy:split-workspace:v1`), so those tests clear that key and all load the same four threads; otherwise one test's panes leak into the next. Measure pane sizes only after the split layout is on screen (wait for its pane region): reading them right after choosing a layout catches the single-pane size first. Accepting a follow-up suggestion with Tab no longer moves the caret a frame later when the composer already has focus, so selecting the text right after accepting it is not undone; the model picker test clears the composer with keystrokes, because `fill()` could leave the draft in place on a loaded runner. Scroll-position checks allow 2 pixels, because the runner's layout can settle exactly 2 pixels from the end while the timeline still follows within 40. Each split-composer mount clears the fake environment's composer drafts first, so a draft typed in one test cannot leak into the next. The pane-stacking test waits for the layout's own view transition to finish instead of polling for a second, because a busy runner can draw that animation for longer. Chromium gets three minutes to connect for the same reason.

CI also scores self-prompting: when an iMessage chat should continue, stop or text you, and whether the drafted prompt is specific enough. To run those cases yourself, use `pnpm self-prompt --dry-run --out runs/self-prompt` in `evals/`. It calls no model and sends no texts. [`evals/harbor`](evals/harbor/README.md) has starter benchmark jobs that compare self-prompting off and on; those use model quota unless you pass `--dry-run`.

Before opening a pull request, run `pnpm exec vp run typecheck` inside the package you changed. `apps/web` passes with no warnings, so a new warning comes from your change.

## Build a preview from main

Run **Package Screddy for Apple Silicon** on the `main` branch in GitHub Actions with a version such as `0.1.42-preview.20261122.1`. The workflow runs the same Mission Control and chat checks before it packages. Builds from `main` attach the DMG, ZIP, and SHA-256 checksums to the workflow run.

## Build a signed release for a private feed

Run **Sign Screddy stable for Apple Silicon** on `main` with the release version, such as `0.1.42`. Set `CSC_LINK` and `CSC_KEY_PASSWORD` for the Developer ID Application signing identity and `APPLE_API_KEY`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` for notarization in the repository's Actions secrets. Publish the verified DMG, ZIP, blockmaps, `latest-mac.yml`, and `SHA256SUMS` together on the private GitHub release for the exact build commit.

Install the signed stable DMG once and sign in to GitHub CLI on that Mac with access to this repository. Screddy checks the private stable feed automatically and prompts before installing an update.

This repository imports the Screddy source snapshot based on `bb564f6e` and retains the upstream MIT license. The original T3 Code workflows are available under `.github/upstream-workflows` for reference.

## Use Xcode

Open a thread in a local project or worktree and choose **Open in → Xcode**. The IDE looks for a top-level `.xcworkspace`, `.xcodeproj`, or `Package.swift`, in that order. You can also use the editor menu on individual files. Use the integrated terminal for `xcodebuild` and `xcrun simctl` with the full Xcode installation selected.

## Screddy mobile

[Build the standalone mobile app](./apps/mobile/README.md). For a personal build configured for automatic T3 Connect setup, sign in once with the account that owns both machines. The phone adds the matching Mac and SRC routes and selects Screddy’s IDE for your first new thread. For direct pairing, add both servers separately over a network the phone can reach. Open **Settings → Environments** and check **Preferred Mac** on the Mac and **SRC fallback** on the Linux server. A personal build can preselect these roles by server ID. Otherwise select them once. Tap either selection again to turn off automatic handoff. Enable this only for machines you trust with the conversation.

- Register the same personal GitHub repository on each host. The destination must have exactly one active project for that `github.com/Screddyice` remote. Scratch projects, other owners and ambiguous matches keep their usual routing.
- With the Mac online, open its threads directly from the phone. When the Mac disconnects, the composer shows **SRC** for eligible new threads and follow-ups. Send a text message to start the continuation. When the Mac reconnects, the next text message on SRC returns to the original Mac thread if it is still idle and unchanged. Otherwise it starts a separate continuation on the Mac.
- Screddy quotes up to 40,000 characters of recently synced conversation and includes the previous model and branch. Open the thread on the phone before going offline. If the phone has no history for a follow-up or the selected model is unavailable on the destination, the draft stays on the phone. Choose an available model in thread settings.
- Handoff does not move a running process, push code or copy files. Check that both checkouts have the commits you need. Attachments, explicit worktrees for new tasks, commands, pending approvals and busy threads stay on their selected machine. A connection change alone never starts an agent.

## Connect the T3 mobile app

1. In Screddy, open **Settings → Sharing & access** and turn on **Network access**.
2. Create a pairing link and select a network address your phone can reach.
3. In the existing T3 Code app for [iOS](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Android](https://play.google.com/store/apps/details?id=com.t3tools.t3code), open **Settings → Environments → Add environment** and scan the QR code or paste the pairing URL.

Keep the IDE running while using its local environment from your phone. Direct pairing works over a shared LAN or a reachable private network such as Tailscale. For the optional hosted route, see the [upstream T3 Connect setup](./docs/user/remote-access.md#t3-connect).

## Models in the picker

Cursor models, including Auto, stay in the picker. They share the Cursor quota. Grok is not offered for a new thread. A thread that already used Grok still opens, and its composer moves to Cursor Auto when Cursor is ready.

## Delete or sign in to a provider

In **Settings → Providers**, each provider row has a delete button. It first opens a dialog that names the provider, and nothing changes until you confirm. There is no undo. Deleting a provider you added removes its saved settings, its keys and any agent files Screddy downloaded for it. Deleting a built-in that starts off, such as Cursor or Grok, clears its settings and drops it from the list. Codex and Claude always keep a row, so deleting one turns it off and clears its settings. Choose **Add provider** to bring a provider back, or switch Codex or Claude on again.

Rows that report being signed out show a sign-in button, and so do switched-off providers other than ACP agents. One click switches the provider on if needed, starts sign-in and opens the sign-in page in your browser once the link is ready. When an ACP agent such as Devin supplies its own sign-in link, you still press **Open browser**.

## Devin starts in Bypass Permissions

New Devin threads open in Devin's own **Bypass Permissions** mode, so Devin runs tools without asking. Over ACP, Devin ignores `permission_mode` in `~/.config/devin/config.json` and would otherwise open in **Code**. Screddy skips bypass when a managed policy caps permissions below full access, when a thread sets an approval or sandbox policy, or when the installed Devin doesn't offer the mode. Pick another mode in the composer to change a thread.

## Use a local model

On the machine running the IDE, the model picker lists chat models from Ollama at `http://127.0.0.1:11434`. It reads `/api/tags` and hides embedding models such as `nomic-embed-text`. If Ollama is not running, the picker says so and can start `ollama serve`. A discovered model costs no quota. Tool calling is turned on only when that model reports it.

Selecting one saves it for the local environment. The turn runs through OpenCode on that machine’s PATH, using Ollama’s OpenAI-compatible `/v1` endpoint.

For any other loopback OpenAI-compatible server, choose **Add local model** and enter its URL and model ID.

For titles, commit messages, and similar text tasks, choose **Settings → Providers → Text generators → Add generator → Custom (OpenAI-compatible)**. Enter the base URL of a running local model server, such as `http://127.0.0.1:11434/v1` for Ollama.

To use a local Grok proxy, choose **Grok proxy** instead. It starts with `http://127.0.0.1:18656/v1` and needs no key; change the URL if the proxy runs on another machine. When the proxy lists `grok-4.20-0309-non-reasoning`, Screddy selects it for all text generation, including the prompts it drafts for itself.

## Scrolling with Page Up and Page Down

Page Up and Page Down glide one page and settle softly, in chat, the sidebar, Settings, Mission Control, diffs and open files. Press again mid-glide and Screddy adds another page without slowing down. Hold the key to keep scrolling, and let go to coast to a stop. A scroll, a click or a touch takes over at once. The keys move the area that has focus, or the one you last clicked. If neither can scroll, they move the main page, so they work in a chat before you click into it.

Paging up in a chat stops it from following the newest message. Page back down to the end, or press **Scroll to end**, and it follows again. If your system asks for reduced motion, pages jump instead. Text fields, lists and the terminal keep their own page keys. So does any shortcut you bind to Page Up or Page Down. Trackpad, mouse wheel and touch scrolling are unchanged.

## Split workspace

Use **Split workspace** in a thread header to add a side-by-side pane. Each pane can show another existing thread. A diff opened from a split pane appears as a sheet on the right.

For contributors: the chooser button is `SplitPaneThreadSelector` and the searchable thread list is `SplitThreadPicker`, so every pane shares one implementation.

The first pane's thread chooser sits in that pane's own header. The eye button beside it hides the chooser and brings it back; hiding it leaves every pane's chat and draft as they were. On the desktop app that header is still the window title bar, so you can drag the window by it and it stays clear of the window controls when the sidebar is collapsed.

## Keep a chat going when a model runs out

A new chat always starts on the default model from **Settings → Threads** (or the project's own default), even if the chat you were in, or an unsent draft, used another model. You can still pick a different model in the composer before sending.
If your default model is on the retired Grok provider, new chats run that same model through Cursor when Cursor offers it (for example Cursor · Grok 4.7), and Cursor Auto otherwise, so the first message and the composer agree and no model handoff is queued.

Picking a different model in the composer no longer puts a "Context handoff pending" row in the chat. The row appears only after you send a message and the conversation is being carried over to the new model, with **Skip** and **Cancel** while it prepares.

Set **Fallback model** in **Settings → Threads** on the Mac that runs your providers. When a chat's model hits its usage limit mid-conversation, the same chat now moves to the fallback model, carries the conversation over, and continues, instead of waiting days for the limit to reset. The switch happens on the Mac, so the iPhone app and every other connected device see it in the same chat with no update of their own.

It does not switch when you tapped **Resume at reset** or **Snooze until reset** on that chat, when the chat is already on the fallback model's provider, or when the fallback provider is signed out or out of usage too. A Claude limit that covers one model family only, such as **Weekly · Fable**, does not stop a fallback to another Claude model such as Sonnet. With no fallback model set, nothing changes.

## Send a message while an agent is working

Type while an agent is working and the composer shows two buttons. **Steer** sends your message into the turn that is running. **Queue** holds it until that turn ends. Enter uses the one set in **Settings → Chat → Follow-up behavior**, and that one is the larger button. When the agent can't be steered, such as while it compacts its history, only **Queue** shows.

Claude stops what it is doing to read a steer, including a long stretch of thinking, and picks up from there. If it is compacting its context, the steer waits until that finishes. Other agents read a steer between steps, so they may finish the command they are running first. While Claude thinks, the chat shows how long it has been at it (**Thinking for 2m 14s**); use **Queue** if you do not want to cut that short. A queued message waits in the chat with a dashed outline, where you can send it now, edit it or remove it.

## Thread status in the sidebar

Each thread shows the tokens it has used so far: next to its title in the sidebar (for example `1.2M`) and beside the title at the top of the chat (`1.2M tokens`); hover either for the exact count. The total adds input (including cached input) and output across every turn the thread's agents ran, plus subagent and compaction usage the provider reports, and it counts turns from rolled-back runs because those tokens were spent. It updates as each turn reports usage. Threads with no reported usage show nothing.

A thread that is setting up or working shows a spinning blue ring in the sidebar, in the same blue the working icon used before. Threads waiting on you or on another thread keep their own icons.

A thread stays in the active list until one of three things happens: its pull request merges into `main` (or `master`), you settle it yourself, or you ask for it to be settled, in the chat or by [iMessage](#text-screddy-over-imessage). Finishing a run, going quiet for a week, a pull request closed without merging, and a merge into any other branch all leave the thread open. With several pull requests, none may still be open and at least one must have merged into `main`. A merge does not settle a thread that is waiting on you, or one you wrote in after the merge. The server logs `thread auto-settled` with the thread id and the reason each time. **Un-settle** works the same as after a manual settle, and turns off automatic settling for that thread until new activity.

Two more rules are off by default. Turn them on in **Settings → Threads**: **Auto-settle finished threads** (`sidebarAutoSettleWhenDone`) settles a thread when its run completes, nothing waits on you, and it has no pull request or all of them merged with passing checks; **Auto-settle inactive threads** (`sidebarAutoSettleAfterDays`) settles a thread after the number of days you choose.

A project whose folder has been deleted or moved shows the default project icon. Screddy no longer logs a "Failed to normalize the workspace root" error for it each time the app loads.

## Links and logos in a thread

When a reply mentions a pull request by number, such as `#1972` or `PR #1972`, Screddy turns it into a link with the GitHub logo. It does this only when the thread already says which pull request that is: one linked to the thread, or one whose full link appears in an earlier or later message. If the thread never gives the link, or uses the same number for two repositories, the number stays plain text. A pull request you removed from the thread no longer counts, on the desktop, the web or the phone app. Claude-Mem mentions link to cmem.ai with its logo. Code, existing links and commands such as `claude-mem:search` are left alone, and links appear once the reply has finished streaming.

Tool steps show the logo of the tool they used. Claude-Mem steps all read **Claude-Mem** with its orange logo, whichever of its servers ran them. Composio, Clean, HyperScale, HyperCrawl, NEBOS, Team Nebula and Apollo steps get their logos too. A collapsed row that mixes tools shows the first logo it has. This applies to threads you already have, on the desktop, the web and the phone app. Logos come from Google's favicon service, so a step shows a plain icon when the app is offline. To add a tool, edit `packages/client-runtime/src/work-log/toolBrands.ts`.

## Auto and Standard chats

Every chat has a prompt mode, shown as a label beside its title on web and desktop and under its title on the phone.

- **Standard**: only you write prompts. Screddy can still suggest the next one for you to accept with `Tab`.
- **Auto**: when a turn finishes, Screddy writes the next prompt toward the chat's goal and sends it. It stops when the reply says the goal is met, when the chat needs you, when nothing in the chat names a next step, when it repeats itself, or after 8 of its own prompts in a row. A message from you starts the count again.

To switch, click the label on web or desktop, or choose **Prompt mode** in the chat's menu. On the phone, long-press the chat and choose **More → Prompt mode**. The choice belongs to the chat, so every device shows the same one, and it takes effect when the next turn finishes. A fork keeps Standard but not Auto.

A chat you have not switched follows the server: Auto when [Autopilot](#autopilot) is on, Standard when it is off. A chat that came from a text switches to Auto the first time Screddy prompts it. Autopilot skips Standard chats. It also acts on Auto chats and has no limit of 8, so with Autopilot on, choose Standard to stop a chat.

Auto runs on the server that owns the chat. Chats on your Mac pause while the Mac sleeps; chats on a cloud server keep going. Autopilot always needs the Mac awake.

If you turn on **Auto-settle finished threads**, a chat you set to Auto still stays open until its reply says the goal is met, because a settled chat stops prompting itself. A chat that only follows the server's default settles as soon as it finishes, and Autopilot skips it from then on.

## Suggested next prompt

After a turn finishes, the empty composer can show a suggested next prompt in grey. Press `Tab` to accept it; nothing is sent until you send it. When Screddy takes the suggestion from a list in the agent's reply, it only uses an item written as an instruction, such as "Deploy the fix once its checks pass". Status lines such as "**Live commit:** …" or "Test results: 12 passed" are never offered, and bold markers are removed. If nothing in the reply reads as a next step, the composer may show no suggestion.

## Appearance

The sun or moon button in the sidebar footer switches between light and dark mode. The same button sits beside **Split workspace** in the thread header. A theme that has only one mode disables the button and says so in its tooltip.

Buttons use the Liquid Glass style: primary buttons carry the green glass tint at every size, outline and secondary buttons are frosted glass, and ghost buttons stay clear until hovered. Every size keeps its own height and side padding, so icons and labels sit inside the pill.

The Token Speedometer's scale numbers sit directly on the bar, with no box behind them. A soft halo in the track colour keeps them readable over the tick marks, and a number the green fill has passed turns dark.

## Token Speedometer in Token Monitor

### Token Monitor fork (`vendor/token-monitor`)

`vendor/token-monitor` is a git submodule of [Screddyice/token-monitor](https://github.com/Screddyice/token-monitor), Screddy's fork of [Javis603/token-monitor](https://github.com/Javis603/token-monitor). It carries fixes Screddy needs before upstream has them. The first one makes Token Monitor read a Claude Code login stored for a custom `CLAUDE_CONFIG_DIR` on macOS: Claude Code keeps that login in the Keychain under `Claude Code-credentials-<first 8 hex digits of sha256(config dir)>`, and without it Token Monitor shows Claude's limits with no plan badge (for example no "Ultra"). The second puts Screddy's SR logo in Token Monitor's collapsed title in place of Σ; clicking it opens shawn-reddy.com. Two more restyle Home (a totals card with a cost badge, accent-coloured limit meters, a share bar on each model row) and open it with Activity and Trend at the top; an order you already saved in Token Monitor stays as it is. The fork's README lists its changes. The pinned commit also counts Grok Bot billing items on the same Cursor account, so that cloud usage can reach the live rate. Grok Build stays on the Grok CLI's own logs.

Fetch it with `git submodule update --init vendor/token-monitor`; a plain clone leaves the folder empty, and CI does not need it. The fork has its own tooling (`npm ci`, `npm test`, `npm run verify`), so Screddy's `vp fmt`, `vp lint` and knip skip `vendor/`. To move to a newer fork commit, check it out inside `vendor/token-monitor` and commit the submodule change here. `scripts/vendor-submodule.test.ts` guards the submodule entry and the `vendor/**` ignores; it loads the root `vite.config.ts` at run time, so `pnpm typecheck` for `scripts` stays within that project's own files.

The desktop app ships the Token Speedometer plug-in for Token Monitor, a separate open-source app. Each time Screddy starts, it copies the plug-in into Token Monitor's plug-in folder if Token Monitor is installed and the copy there is missing, older or changed. Token Monitor only runs a plug-in you have approved, so after a new copy lands, open Token Monitor › Plugins and approve the speedometer. Screddy leaves the copy alone if Token Monitor installed it from a package, if that copy is a newer version, or while Token Monitor is changing plug-ins. It does not install Token Monitor itself. The plug-in also restyles Token Monitor's Home limits as bordered cards; since 1.6.7 each card keeps an even 9px inset with 8px between cards, matching the selectors Token Monitor's own row layout uses so its zero padding no longer wins.

Token Monitor finds most accounts itself, but not ones signed in only inside Screddy, such as a second Cursor login. The plug-in adds a **Screddy accounts** card for Codex, Claude, Grok and Devin, and one for Cursor that since 1.7.3 is titled just "Cursor", with each bar naming its account (for example "Cursor TMN"). Since 1.7.6 the plug-in also hides a Cursor "Overall" bar that repeats a named pool, whichever Screddy build is running, and shows one-day quotas (such as Devin's) as Daily. Devin runs inside Screddy as an ACP registry agent; Screddy reads its daily and weekly quota and plan from Devin's web app with the key `devin auth login` saved, about every five minutes. Each shows the plan limits Screddy reads for every account signed in to Screddy that Token Monitor isn't already showing (matched by email), one bar per account and window; a Cursor "Overall" bar is left out when it repeats a named pool of the same kind, use and reset. Screddy writes these to `token-monitor/screddy-accounts.json` in its data folder whenever usage refreshes; a card waits for data when that file is more than 15 minutes old. Since 1.8.0 there are also **Work** and **Personal** cards, which gather Cursor and Grok by whose account it is: common personal mail addresses such as Gmail, and accounts with no address, go under Personal and every other address under Work. They list only accounts signed in to Screddy, including ones Token Monitor also shows itself, and need Screddy running. To avoid repeats, hide Token Monitor's own Cursor and Grok cards and the plug-in's Cursor and Grok cards, but only if every one of those accounts is signed in to Screddy; otherwise its limits would no longer show. A card with no extra accounts reads as not set up, and you can hide it under Token Monitor's Limits settings. Approve the new plug-in version in Token Monitor › Plugins once after updating.

If you installed the speedometer from a `.tmplugin` file, update it the same way: Token Monitor › Plugins › Install from file. Token Monitor refuses an update that keeps the same version, so any change to the files in `integrations/token-monitor-speedometer` needs a new version in its `manifest.json`. `DesktopTokenMonitorPlugin.test.ts` fails until you bump it and record the new hash.

When Token Monitor is installed, the menu under the SR logo in the macOS menu bar has a Token Monitor section: today's tokens and cost, how much of each plan limit is left (for example "Claude Weekly · 63% left"), and Open Token Monitor…. The text beside the logo and the Agent Swarm row are the same active-throughput string, Token Monitor's live output tok/s. When the speedometer plug-in is not running, the Account Usage helper supplies the number from recent Codex and Claude replies, including those of subagents. There, `0 tok/s` means no reply finished in the last 30 seconds, and the helper shows a dash when it has no current reading. While the speedometer runs in Token Monitor, it writes the rate to `~/.screddys-ide/userdata/token-monitor/snapshot.json` every few seconds, and today's totals about every 30 seconds. Screddy reads that file as soon as it changes, so a new rate reaches the menu bar within a moment of being written, and checks it every 2 seconds as well, which also ages a rate that stopped arriving. The Agent Swarm row reads the same file through Screddy's server; windows and devices that ask within the same second share one read. The plug-in runs in the background so the numbers stay current; Token Monitor asks you to allow that when it installs or updates the plug-in. If it stops writing, the menu says so and asks you to allow the background run again or restart the plug-in. When it stopped because Screddy copied in a new version that Token Monitor has not approved yet, the menu and the Agent Swarm say that instead and point you to Token Monitor's plug-ins; they also say it while Token Monitor keeps running the older approved copy, which can keep the numbers flowing without the new version's features (such as the Screddy accounts limit cards). Screddy rechecks approval every 30 seconds: Screddy compares the installed files with the revision Token Monitor recorded as approved in its `settings.json`, using Token Monitor's own content hash. A plug-in you switched off is not reported as waiting. Numbers more than 10 minutes old are not shown. A rate that is still sampling, or that Token Monitor could not read, is left blank or marked Sampling or n/a rather than shown as zero. Token Monitor calls the rate idle whenever no output arrived in the last few seconds, which happens between tool calls while agents keep working, so while it still counts active agents Screddy keeps showing the last live rate for up to 30 seconds instead of dropping to zero. Zero means the idle gap lasted longer than that or no agent is active.

The menu bar shows one SR meter. While the separate Account Usage app is running, Screddy leaves the menu bar to it, because both draw the SR logo with a tok/s. Screddy's logo comes back about 30 seconds after Account Usage stops. Screddy checks when `~/.local/state/account-usage/token-monitor.json` was last written, which Account Usage does at least every 5 seconds.

When Screddy shows its own logo and Token Monitor is installed, clicking it opens Token Monitor's panel with the speedometer and limits, clicking it again closes the panel, and right-clicking it opens Screddy's token menu; without Token Monitor, either click opens the menu. Screddy does not hide its logo when Token Monitor reports its own icon: on 2026-11-24 Token Monitor's icon was hidden (by a full menu bar or macOS's menu-bar settings, which no other app can check), so hiding Screddy's left no SR logo at all. Token Monitor treats only clicks on its own icon as a toggle and hides its panel when it loses focus, so while the panel is open Screddy watches it (one `osascript` process, `tokenMonitorPanel.ts`); a second click hands focus back to the app that was in front, which closes it. The panel counts as open from the first click, so a second click while it is still appearing closes it too: Token Monitor can take over a second to show the panel and shows it anyway once asked, so Screddy waits for it to appear and then closes it, keeping the next click an open; a second click that comes before Screddy has even asked Token Monitor to open cancels that open, so the panel never appears and focus stays put. A close counts at once, so the next click opens it again even if the watcher never reports the close. If the watcher cannot start or stays silent, Screddy still opens Token Monitor within a second. Token Monitor draws plug-in menu-bar icons in one color to match the menu bar, so its logo is not green.

## Upstream T3 Code documentation

T3 Code is an "agent harness control surface". It enables control of the agents on your machine with a best-in-class mobile app ([iOS](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824), [Android](https://play.google.com/store/apps/details?id=com.t3tools.t3code)), [web app](https://app.t3.codes) and [Electron-based desktop app](https://t3.codes).

Works with your subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, and fx. If they're set up on your computer, T3 Code can control them.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork and build the editor that you want.

## Installing upstream T3 Code

> [!WARNING]
> T3 Code currently supports Codex, Claude, Cursor, Grok Build, OpenCode, Antigravity, and fx. Install and authenticate at least one provider before use:
>
> - Codex: install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`
> - Claude: install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`
> - Cursor: install [Cursor CLI](https://cursor.com/cli) and run `agent login`
> - Grok Build: install [Grok Build CLI](https://x.ai/cli) and run `grok login`
> - OpenCode: install [OpenCode](https://opencode.ai) and run `opencode auth login`
> - Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**. No CLI is required.
> - fx: install [fx](https://fx.sh) and run `fx login` on the machine running the T3 Code server ([setup guide](./docs/user/providers-fx.md))

### Command line

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

Then run `t3` to start the server and open the local web app. `t3 service install` keeps it running in the background, `t3 update` moves to a newer release, and `t3 --help` has the full reference.

To try it once without installing, run `npx t3@latest`. It offers to install the `t3` command for you.

### Desktop app

Install the latest version of the desktop app from [GitHub Releases](https://github.com/pingdotgg/t3code/releases), or from your favorite package registry:

#### Windows (`winget`)

```bash
winget install T3Tools.T3Code
```

#### Windows (`scoop`)

```bash
scoop install extras/t3code
```

#### macOS (Homebrew)

```bash
brew install --cask t3-code
```

#### Debian, Ubuntu (`.deb`)

Download the `.deb` from [GitHub Releases](https://github.com/pingdotgg/t3code/releases), then:

```bash
sudo apt install ./T3-Code-*.deb
```

#### Arch Linux (AUR)

Stable:

```bash
yay -S t3code-bin
```

Nightly:

```bash
yay -S t3code-nightly-bin
```

The AUR packaging is maintained in this repository under [`packaging/aur`](./packaging/aur).

#### Nix (nixpkgs)

```bash
nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code
```

The package is maintained in [nixpkgs](https://github.com/NixOS/nixpkgs/tree/nixos-unstable/pkgs/by-name/t3/t3code)
and includes the desktop app (`t3code-desktop`) and the `t3` command.
See [Nix installation](./docs/user/install.md#nix-nixpkgs) for NixOS configuration and updates.

## Some notes

We are very very early in this project. Expect bugs.

We are (mostly) not accepting contributions yet. Small fixes may be considered. Big features will not be.

## Documentation

Full docs live in [docs/](./docs). There's no docs site yet.

- [FAQ](./docs/user/faq.md)
- [Install and first run](./docs/user/install.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Appearance preferences](./docs/user/appearance.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- [Run T3 Code as a background service](./docs/user/background-service.md)

Building from source? Start at [docs/internals/overview.md](./docs/internals/overview.md).

## If you REALLY want to contribute still.... read this first

### Install `vp`

T3 Code uses Vite+ so you'll need to install the global `vp` command-line tool.

#### macOS / Linux

```bash
curl -fsSL https://vite.plus | bash
```

#### Windows

```bash
irm https://vite.plus/ps1 | iex
```

Checkout their getting started guide for more information: https://viteplus.dev/guide/

### Install dependencies

```bash
vp i
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before reporting a bug or opening a PR.

Have a feature request? Start an [Ideas discussion](https://github.com/pingdotgg/t3code/discussions/categories/ideas).

Need support? Join the [Discord](https://discord.gg/jn4EGJjrvv).
