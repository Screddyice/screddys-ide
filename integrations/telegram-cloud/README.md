# Telegram for the personal SRC project

BlueBubbles stays on the Mac. This optional Linux service uses the running T3 server through its existing CLI. It does not start another T3 server, modify the T3 home layout, or require an inbound port. The stock server's built-in Telegram integration stays off. Only one service may consume updates for this dedicated bot.

## Connect

Create an unused Telegram bot in [BotFather](https://t.me/BotFather) with `/newbot`. Wait for the setup helper to open the bot before tapping **Start**. The helper refuses a bot with an existing webhook or pending updates. Keep Hermes and other existing bots separate.

Open **Connect Screddy Telegram.command** in Terminal on the Mac with access to the existing SSH alias `src`. Paste the bot token into the hidden prompt. Keep it out of chat, logs and command arguments. SSH carries it to the SRC pairing script. The helper opens a one-time link in Telegram for Mac. Check the bot and personal account, then tap **Start** within three minutes. The selected Telegram account gets permission to start and continue work with the project's existing tools and model settings. Use only a trusted personal account.

After pairing, SRC stores the token as an encrypted systemd credential, enables the service at boot, and sends a welcome to the paired private chat. The service snapshots existing cloud runs to suppress historical alerts. Only new status changes and recent assistant responses from this project are delivered. They can contain project information. Telegram is a separate communication channel. There is no copy of Mac iMessage history or automatic forwarding between chat apps.

Send `/threads` for the latest cloud threads, then `/use 1` to select the first entry. Use `/new` followed by a task to start a new thread. Reply directly to a result to follow up on that thread. The bridge checks the latest run about every 20–30 seconds. It can miss intermediate turns between checks. Review approvals and pending questions in Screddy. A mobile handoff is eligible when the continuation actually runs on SRC.

## Installation and recovery

The package lives at `/opt/screddy-telegram` on SRC. Preserve the repository layout for the two runtime modules in this directory, the Telegram API and logic modules from the server, and the iMessage core, guard and providers modules. Write the registered SRC project ID to `integrations/telegram-cloud/project` on the host. Keep that machine-specific value outside version control. Run the `check` command as the unprivileged Screddy account before installing the system unit. The helper expects the established SSH alias and SRC user paths.

```sh
ssh screddy@src 'cd /opt/screddy-telegram && node integrations/telegram-cloud/service.mjs check'
ssh src 'systemctl show screddy-telegram.service -p LoadState -p ActiveState -p UnitFileState'
```

The normal pre-pairing state is loaded, inactive and disabled. After pairing, check for a welcome and an actual reply to `/threads`. To pause, run `ssh src 'systemctl disable --now screddy-telegram.service'`. To resume the same pairing, run `ssh src 'systemctl enable --now screddy-telegram.service'`. If the token is exposed, stop the service and revoke the bot token in BotFather. The setup helper refuses to overwrite a pairing. A new pairing requires a new dedicated credential and fresh state after the old pairing has been retired.

Run the scoped tests from the repository root with `vp test run integrations/telegram-cloud/ apps/server/src/telegram/ integrations/imessage-bridge/`.
