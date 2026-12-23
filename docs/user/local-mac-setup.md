# Local Mac setup

These files live on the machine that runs Screddy, not in git. This page is the shape a fresh install should reproduce. Use the example configs and scripts in this repository; never commit secrets, tokens, phone numbers, or personal paths.

Screddy's data directory is `$T3CODE_HOME`, which defaults to `~/.screddys-ide`. The desktop launch agent sets `T3CODE_HOME` explicitly.

## Grok CLI pin

Grok's auto-update to the 2.x "unified" / agent-host channel dropped `cached_token` auth, which is what the IDE uses. Pin a 1.0.96 stable binary so a new machine (or a wiped data directory) can sign in the same way.

```sh
# From a copy of grok 1.0.96 you already have. This script does not download it.
scripts/pin-grok-cli.sh --from /path/to/grok-1.0.96 --update-settings
```

That copies the binary to `$T3CODE_HOME/tools/grok-pinned/grok-1.0.96` and writes `pin.json`:

```json
{ "version": "1.0.96", "binary": "grok-1.0.96" }
```

When Settings → Providers → Grok → Binary path is empty or `grok`, and `T3CODE_HOME` is set, the app uses that pinned executable. An explicit Binary path always wins. The binary itself is not in this repository.

## iMessage bridge

Copy [`integrations/imessage-bridge/imessage-bridge.json.example`](../../integrations/imessage-bridge/imessage-bridge.json.example) to `$T3CODE_HOME/imessage-bridge.json`, fill in the placeholders, and `chmod 600` the file and the BlueBubbles password file.

The bridge must run from a checkout of `main`, not from a feature worktree, so texts use merged code only. Render a launchd plist from the example (this does not load or restart a running agent):

```sh
integrations/imessage-bridge/install-launchd.sh \
  --checkout /path/to/screddys-ide \
  --write "$HOME/Library/LaunchAgents/com.screddy.imessage-bridge.plist"
```

The script refuses a checkout that is not `main` (or detached at `origin/main` with `--allow-detached`). After you review the plist, load it with `launchctl bootstrap`. The agent should keep `KeepAlive` and `RunAtLoad` on, listen only on `127.0.0.1`, and write logs under `$T3CODE_HOME`.

A local app can also POST plain text to the bridge's loopback `/notify` route. The URL is the webhook URL plus `/notify`. See the iMessage section of the [root README](../../README.md#text-screddy-over-imessage).

## Telegram

Settings → Messages → Telegram saves a bot token from BotFather and the Telegram user ids allowed to talk to this Mac. The token goes in the login Keychain when macOS allows it, otherwise in a file mode `0600` under `$T3CODE_HOME`. It is not written into logs. The bridge is off until a token is saved. It long-polls Telegram, so it does not open a port.

The bridge runs inside the IDE server. The background service keeps that server up when the window is closed, and only one process polls at a time. It stays off if this server is pointed at the stock T3 Code home (`~/.t3`).

In Telegram, `/start` from a new user replies with a pairing code. Confirm that code in Settings, or type the user id there. Other people are ignored. `/projects`, `/threads`, `/new`, `/send`, `/stop`, `/approve`, `/deny`, and `/answer` drive the same threads as the app. A plain reply answers the latest question or approval. Long replies are shortened and name the thread to open in the IDE.

## Context provider

To let the `shawn_context_now` MCP tool read an owner-run local service, put a `context-provider.json` in `$T3CODE_HOME`:

```json
{
  "url": "http://127.0.0.1:<port>/v1/context",
  "tokenFile": "<absolute path to a file that contains only the bearer token>"
}
```

See [`integrations/context-provider.json.example`](../../integrations/context-provider.json.example). The URL must be loopback. The token file is not committed. If the file is missing, the tool stays unavailable.

## Self-prompt JEV

The server asks JEV to judge prompts it writes for itself (delegation, swarm parts, usage-limit resume, restart continuation, and automatic follow-ups in Auto chats) and to gate Smart Agents lesson lookups. Logs go to `$T3CODE_HOME/userdata/logs/self-prompt-decisions.jsonl` and, if set, beside `MODEL_ROUTING_LOG`.

Drafts use the environment's text generation model. A Grok proxy text generator at `http://127.0.0.1:18656/v1` with `grok-4.20-0309-non-reasoning` answers inside the 12 second follow-up limit. Point the URL at a tunnel when the proxy is not on this Mac.

After a turn finishes in an Auto chat, the IDE writes one concrete next prompt toward that chat's goal - from the goal, the last reply, open questions, and recent files or errors - and sends it. It never sends a vague "continue" or "keep going". It stops when the goal is done, when the chat needs a decision from you (if the chat came from iMessage, it texts you in plain language over the loopback `/notify` route), or after several follow-ups with no progress. The Texting assistant chat and internal checks are never self-prompted. Until you choose a mode, chats that came from iMessage (a thread id recorded in `imessage-task-ledger.json`) are Auto here and all others are Standard. Standard chats never auto-send: they show a ghost follow-up of that same concrete next action in the composer, and Tab fills it in.

| Variable                       | Effect                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `SCREDDY_SELF_PROMPT_JEV=off`  | Skip judging; prompts pass through unchanged.                                                                     |
| `MODEL_ROUTING_JEV=off`        | Disable the on-device JEV transport (the judge then cannot call it).                                              |
| `MODEL_ROUTING_JEV_LOCAL`      | Path to `jev-decide-local` (default: `~/.local/bin/jev-decide-local`).                                            |
| `MODEL_ROUTING_LOG`            | Optional JSONL path; the decision log is written in the same directory.                                           |
| `SCREDDY_SMART_AGENTS_COMMAND` | Launcher for the Smart Agents MCP (`corpus_search`).                                                              |
| `JEV_OPENROUTER_API_KEY`       | Optional fallback when the local binary is missing. Keep this in the environment or a secret store, never in git. |

Unset, judging is on. Set `SCREDDY_SELF_PROMPT_JEV=off` in the desktop service environment if you want the server to start without JEV.

## Administrator, 1Password, and Bitwarden passwords

The Mac administrator password, the 1Password account password, and Bitwarden unlock secrets are stored only in the login Keychain, never in git. See [`integrations/mac-secrets/README.md`](../../integrations/mac-secrets/README.md).

```sh
integrations/mac-secrets/install.sh
~/.screddys-ide/bin/screddy-secret put admin-password
~/.screddys-ide/bin/screddy-secret put 1password-password
```

`install.sh` points the IDE service at `SUDO_ASKPASS`. Agents should use `sudo -A` when a command truly needs administrator access. For a system or 1Password unlock dialog focused by Cua Driver, use `screddy-secret type-secure --kind admin` or `--kind 1password`. Each use writes a single log line (`admin password used for <command or dialog>`) and sends a plain iMessage through the bridge `/notify` route.

1Password logins are read on demand with `screddy-secret get-login "<item>"`. App integration needs 1Password 8 and Settings → Developer → Integrate with 1Password CLI. Passkeys stay in the 1Password app or browser extension; the CLI cannot export them.

Bitwarden logins are read with `screddy-secret get-login "<item>" --provider bitwarden`. `screddy-secret bw-unlock` unlocks the official `bw` CLI from the Keychain (`bw unlock --passwordenv`) and caches a 0600 session file. If the CLI is signed out, store a personal API key (Bitwarden web vault → Settings → Security → Keys → View API key) as `bitwarden-client-id` and `bitwarden-client-secret` so login can use `bw login --apikey` and skip 2FA prompts. The helpers never create these Keychain entries on their own.
