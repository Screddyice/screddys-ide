# Recent output on Mac and phone

The Account Usage menu and token-monitor.json publish the same recent speed every two seconds when the rate changes. Unchanged values have a periodic heartbeat. The phone uses the existing authenticated dashboard reader and drops stale samples. The result is a sum of recent observed rates, not a billing metric or a measurement of instantaneous decoding.

- Local timed sessions use changes in archive output and model duration.
- The personal Codex Cloud listener uses the output on observed usage events and the matching completed turn duration, including tool waits. It requires the signed-in Mac. The listener follows paginated recent thread listings and periodically searches deeper for active tasks. A short task can finish before subscription, so its monthly token total is observed, not an authoritative account total. Catch-up totals do not enter the rate.
- Claude Cloud uses per-request output and duration from the five configured environments. SRC streams recent aggregate rates over SSH to live-output.py. Account totals are independent of the rate.
- Grok Build on the Mac uses outputTokens in newly appended local_loop token ring records, divided by an eight-second observation window for each profile. The watcher ignores old records and never stores log text. Grok Cloud estimates appear separately.

Keep the account usage launch agents for codex-cloud.cjs and live-output.py running. The latter uses the existing SSH alias src and the .claude-personal-cloud binding. Speed samples are under ~/.local/state/account-usage/.rate-* and expire from the display automatically. The scheduled account report never adds them to token totals.

## Agent Swarm and the Screddy menu

Both readers use the Token Speedometer plug-in when it reports a current measurement. If that reading is unavailable, they use the Mac helper’s validated `token-monitor.json` rate for up to 15 seconds from `sampled`. A measured zero remains zero. The helper supplies output only. It never refreshes the age of the plug-in’s limits or totals. The agent rows use separate transcript windows and can differ from the headline.

## Grok Cloud estimates

The com.screddy.account-usage.grok-cloud LaunchAgent runs ~/.local/lib/account-usage-grok/grok-cloud.py under its own Python environment. It uses both existing Grok CLI profiles, each bound by a SHA-256 digest of the signed-in user ID. A mismatch stops updates for that profile. It checks the 25 most recent tasks per profile and skips excluded or sensitive projects. It never sends a prompt. Only numeric status and speed samples go to the existing Mac and paired phone reader.

The service uses grok cloud transcript --format json, which returns the conversation through stdout. It counts only visible AI message text since the latest human message, locally with tiktoken o200k_base. It discards the reply text, ignores reasoning and tool results, and never writes the conversation. The tokenizer is a proxy. The speed is not comparable to a provider billing quantity. The menu shows P for personal and T for Team Nebula.

While replies are unavailable the indicator says running. A change in visible output between active observations can produce an approximate rate. When Grok only exposes messages on completion, last is the visible token estimate divided by the entire step duration, including pauses and tools. Last samples clear after 22 seconds. A short run can be missed while the Mac sleeps or the CLI is unavailable. The latest estimates are never added to exact account counts or measured tok/s.

The menu helper also uses a rolling 30-second output rate from recent local Codex and Claude sessions discovered by Agent Sync. The reader baselines Codex's running totals, counts Claude replies from the last 30 seconds even when it finds their session late, ignores repeated records, and publishes only numeric rates, a timestamp and hashed provider/session identities. An active archive sample takes precedence for the same session; unmatched local sessions remain included. Unidentified legacy samples are only used when no archive output is active. A working agent waiting on a tool can still have no measured output.

The reader also follows the transcripts of a Claude session's subagents, including workflow agents, because the parent session writes nothing while it waits for them. A reading stays valid for the 30 seconds it covers. When there is no current reading the menu shows a dash, so `0 tok/s` means that no reply finished in the last 30 seconds.

Run `com.screddy.account-usage.live-output` with `ProcessType` set to `Standard`. As a `Background` job it was held back for up to 40 seconds on a busy Mac, and the menu showed zero while agents were working. To change an installed job:

```bash
plutil -replace ProcessType -string Standard ~/Library/LaunchAgents/com.screddy.account-usage.live-output.plist
launchctl bootout gui/$(id -u)/com.screddy.account-usage.live-output
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.screddy.account-usage.live-output.plist
```

## Coverage and accounting

Device transcripts, synced remote environment transcripts, and provider account reports have different scopes. Daily Token Monitor aggregates lack request identities, so overlapping Cursor and Devin days are reported as partial with separate observed counts, rather than summed. Calendar-day history cannot be rebucketed into another time zone without request timestamps. A provider account total is not added to device totals unless its overlap is known. Account and cloud reports should retain their source and observation time; an unavailable reading is not zero usage.
