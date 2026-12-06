# Context footer routing in OpenClaw 2026.10.6

Read-only inspection of the installed build at
`/home/yousan/opt/openclaw-10.6/lib/node_modules/openclaw/dist`, on 2026-12-06.
File names and line numbers below are specific to that build. No OpenClaw
configuration, state, services, or source files were changed.

## Usage snapshot

- `agent-runner-run-B_pIe15I.mjs:4407`: `projectUsage` computes the prompt
  total as input + cache read + cache write.
- `agent-runner-run-B_pIe15I.mjs:4421`: `buildUsageContract` prefers a positive
  `contextUsedTokens`, otherwise a positive prompt total, and rounds the
  percentage against `contextTokenBudget`.
- `agent-runner-run-B_pIe15I.mjs:4699`: the `num` verb uses one decimal for
  thousands below 10k, rounded thousands above that, and integer values below
  1k. In particular, the used count at 1,000,000 is `1000k`.
- `cli-runner-BQzEVwra.mjs:1082` supplies context budget/reference fields;
  `:1087` builds hook context with `sessionKey: params.sessionKey`.
- `cli-runner-BQzEVwra.mjs:1193` emits `llm_output` when assistant text exists,
  including the model, context fields and `output.usage`. This happens after
  CLI execution, so earlier message-tool sends cannot use this output yet.

## Isolated cron message-tool sends

The usual external Discord send does **not** carry the isolated run's
`llm_output` session key through to `message_sending`.

1. `isolated-agent-Ftw_3NLt.mjs:972` establishes the cron base session.
   `:1003` selects an exact run session for detached/isolated execution;
   `:1026` constructs `${agentSessionKey}:run:${runSessionId}`.
2. `run-executor.runtime-Bb0yaaki.mjs:317` builds common run parameters with
   `sessionKey: params.runSessionKey` at `:322`; `:396` passes them into
   `runCliAgent`. The `llm_output` context therefore carries the run key via
   `cli-runner-BQzEVwra.mjs:1091`.
3. `openclaw-tools-DV-z1IAc.mjs:8296` passes the tool's agent session key into
   the message action. However, `message-action-runner-BvGtwDMs.mjs:1396`
   resolves an **outbound destination route**, and `:1512` uses
   `outboundRoute.sessionKey` for the normal transcript mirror.
4. `message-action-runner-BvGtwDMs.mjs:366` passes that mirror to the send
   helper; `message-DAGxPdCn.mjs:205` forwards it to durable delivery.
5. `deliver-prepare-D-Yjvi4t.mjs:779` selects
   `params.mirror?.sessionKey ?? params.session?.key`; `:791` invokes the
   sending hook with that key. `:220` places it in hook context.

Thus a cached destination conversation snapshot may be used, but it is not
the isolated run's snapshot. This trace describes ordinary external sends:
explicit transcript mirrors can override the route, and an active group
thread dispatch context overrides the hook key at
`deliver-prepare-D-Yjvi4t.mjs:221`. A send without either mirror or session
context has no session key. The plugin deliberately does not guess a mapping.

## Cron final announce delivery

Direct external `announce` delivery **does pass a session key**, normally the
destination conversation key, rather than the isolated run key.

- `isolated-agent-Ftw_3NLt.mjs:424` calls `dispatchCronDelivery`, passing both
  `agentSessionKey` and `runSessionKey` separately.
- `run-delivery.runtime-DtR5arDX.mjs:489` resolves `deliverySessionKey`.
  `delivery-dispatch-awareness-CxzI2ETa.mjs:398` resolves the outbound route
  and returns its canonical key; if resolution fails or returns no route,
  it falls back to `agentSessionKey`, not `runSessionKey`.
- `run-delivery.runtime-DtR5arDX.mjs:500` calls
  `buildOutboundSessionContext` with that delivery key.
  `session-context-3y41L6Jc.mjs:24` includes it as `key`.
- `run-delivery.runtime-DtR5arDX.mjs:541` passes `session: deliverySession`
  into `sendDurableMessageBatchCore`. The shared delivery preparation uses
  `session.key` for `message_sending` at
  `deliver-prepare-D-Yjvi4t.mjs:779`.

This is the direct external delivery path. A `session:<key>` job target uses
`agentSessionKey` explicitly (`run-delivery.runtime-DtR5arDX.mjs:489`). An
isolated announce without a resolved external destination may instead use
source-session completion (`:343`), so not every cron delivery traverses the
same direct-send branch.
