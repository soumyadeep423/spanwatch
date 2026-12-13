# Changelog

## 0.2.0

Fixes found in a full review of 0.1.0. Each one was reproduced before it was fixed. They share one cause: rules that held for a single hand-made trace and failed on real traffic.

**Fixed**

- **argument_drift flagged different users.** Calls to one tool were compared across the whole file, so two users asking about two cities read as one user whose city drifted, at high severity. Calls are now compared inside one conversation: the session id the trace carries, or else the trace.
- **tool_loop flagged calls it could not compare.** With no arguments recorded, which is the default for many exporters, any tool called three times was called a loop. A loop now needs identical recorded arguments. Without them only a run of eight or more is reported, at low severity, and the finding says why it is unsure.
- **Tokens were counted several times.** Every finding on a turn claimed the whole turn, so one 400,000-token turn was reported as 1,600,000 tokens burned. Each finding now carries the tokens tied to it (a loop wastes its repeats, a runaway turn wastes its excess), and a token is charged to one finding only. The rest is shown as "already counted above".
- **The live receiver was open to the network.** It listened on every interface and accepted bodies of any size. It now listens on `127.0.0.1` by default (`--host` to change) and refuses bodies over 16 MiB.
- **Webhooks repeated.** A growing loop was announced again on every call, because the running count was part of its identity. A finding is announced once, and again only if its severity rises.

**Added**

- `Turn.sessionId`, read from `gen_ai.conversation.id`, `session.id` or `langfuse.session.id`.
- `Finding.tokensShared`, the part of a finding a higher-ranked finding already holds.
