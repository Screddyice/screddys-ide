# Context handoffs

Portable provider and fork handoffs are textual summaries. They do not claim native provider context
parity.

`ContextHandoffServiceV2` includes user messages, assistant messages, command executions, file
changes, checkpoints, and prior handoffs. It skips other turn item types. For text-bearing items,
`compactText` replaces every whitespace run with one space, trims the result, and returns at most
240 characters. A truncated value contains the first 237 characters followed by `...`. File changes
carry the filename, while checkpoints carry only the number of files.

Provider handoffs use either the full eligible app history or the delta since that provider last
participated. The read keeps the first user message and the latest 200 eligible rows whose stored
payload is at most 64,000 bytes. Larger activity stays in the thread and is recovered with
`t3_thread_read`. Fork merge-back handoffs summarize eligible delta items from the child. Neither path
reconstructs provider-native session state, tool state, approvals, or omitted text.

Preparation has a 3 second deadline. Skip, cancel, or that deadline starts the turn from the latest
8 user and assistant messages, each clipped to 800 characters. Cancel of a queued start does not
start the new model. A message that is already being sent keeps that message and uses the trimmed
transcript. A background-work probe that does not return within 1.5 seconds is treated as still busy
so it cannot hold the handoff.

Legacy v1 continuation uses a separate algorithm. It considers only user and assistant messages,
walks backward from the newest message, and builds a transcript suffix within a 32,000-character
budget. Do not describe that migration budget as the limit for portable handoffs, and do not describe
the 240-character prefix as a migration rule.
