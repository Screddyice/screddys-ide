# Recent output on Mac and phone

The Account Usage menu and token-monitor.json publish the same recent speed every two seconds when the rate changes. Unchanged values have a periodic heartbeat. The phone uses the existing authenticated dashboard reader and drops stale samples. The result is a sum of recent observed rates, not a billing metric or a measurement of instantaneous decoding.

- Local timed sessions use changes in archive output and model duration.
- The personal Codex Cloud listener uses the output on observed usage events and the matching completed turn duration, including tool waits. It requires the signed-in Mac. A short task can finish before subscription. Catch-up totals do not enter the rate.
- Claude Cloud uses per-request output and duration from the five configured environments. SRC streams recent aggregate rates over SSH to live-output.py. Account totals are independent of the rate.
- Grok Build on the Mac uses outputTokens in newly appended local_loop token ring records, divided by an eight-second observation window for each profile. The watcher ignores old records and never stores log text. Grok Cloud estimates appear separately.

Keep the account usage launch agents for codex-cloud.cjs and live-output.py running. The latter uses the existing SSH alias src and the .claude-personal-cloud binding. Speed samples are under ~/.local/state/account-usage/.rate-* and expire from the display automatically. The scheduled account report never adds them to token totals.

## Grok Cloud estimates

The com.screddy.account-usage.grok-cloud LaunchAgent runs ~/.local/lib/account-usage-grok/grok-cloud.py under its own Python environment. It uses both existing Grok CLI profiles, each bound by a SHA-256 digest of the signed-in user ID. A mismatch stops updates for that profile. It checks the 25 most recent tasks per profile and skips excluded or sensitive projects. It never sends a prompt. Only numeric status and speed samples go to the existing Mac and paired phone reader.

The service uses grok cloud transcript --format json, which returns the conversation through stdout. It counts only visible AI message text since the latest human message, locally with tiktoken o200k_base. It discards the reply text, ignores reasoning and tool results, and never writes the conversation. The tokenizer is a proxy. The speed is not comparable to a provider billing quantity. The menu shows P for personal and T for Team Nebula.

While replies are unavailable the indicator says running. A change in visible output between active observations can produce an approximate rate. When Grok only exposes messages on completion, last is the visible token estimate divided by the entire step duration, including pauses and tools. Last samples clear after 22 seconds. A short run can be missed while the Mac sleeps or the CLI is unavailable. The latest estimates are never added to exact account counts or measured tok/s.
