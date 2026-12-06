# Context footer routing in OpenClaw 2026.10.6

Read-only inspection of the installed build at
`/home/yousan/opt/openclaw-10.6/lib/node_modules/openclaw/dist`, on 2026-12-06.
File names and line numbers below are specific to that build. No OpenClaw
configuration, state, services, or source files were changed.

## 0.9.0: run attribution and plugin-owned lines

The plugin now observes `llm_input` to map runId to the execution session,
and prefers that mapping when a message-sending context supplies runId.
`llm_output` also records the mapping. Both maps are bounded and expire;
absent/unknown run identity retains the 0.8.0 session-key lookup.

- `cli-runner-BQzEVwra.mjs:1087` creates hook context with both runId (`:1088`)
  and sessionKey (`:1091`). The input event includes runId (`:1220`).
- `cli-runner-BQzEVwra.mjs:1325` invokes `runAgentHarnessLlmInputHook` before
  `runCliRecovery` at `:1330`, so the mapping exists before CLI tool activity.
  `lifecycle-hook-helpers-C94YC-pD.mjs:46` dispatches this hook;
  `hook-context-DU5ZjspD.mjs:9` and `:13` preserve the two identity fields.
- `deliver-prepare-D-Yjvi4t.mjs:216` builds message-sending context. The only
  runId assignment here is `group.runState.runId` at `:223`, inside the group
  dispatch branch. A normal direct outbound send does not receive runId,
  even though other internal delivery structures may know one.
- `run-delivery.runtime-DtR5arDX.mjs:534` calls direct cron delivery with a
  destination session (`:541`) but no runId or reply-payload hook carrying
  the execution identity. The isolated run's final `llm_output` therefore
  **cannot be selected via runId on this ordinary announce path**.
- If a host sending context supplies a mapped runId, missing execution
  usage produces quota only, even when the destination has cached usage.
  If runId is absent or its mapping has expired/been evicted, compatibility
  lookup can still use destination usage. This is a real limitation, not an
  assertion that direct cron sends have been made execution-specific.

### Confirmed fallback status

The plugin observes `reply_payload_sending` without changing its payload.
It only attaches a boolean fallback flag to an existing output snapshot
whose runId matches that event; an older event cannot mark a newer output.

- `cli-runner-BQzEVwra.mjs:1193` emits model/provider, resolvedRef, context
  fields and usage in `llm_output`, but no fallback flag or requested model.
  `agentsapi-attempt-hooks-grKSTARE.mjs:35` likewise lacks fallback status.
  Different models alone do not prove fallback: explicit overrides and
  runtime aliases also exist.
- `agent-runner-run-B_pIe15I.mjs:4144` populates reply usage state from
  `runResult.meta.executionTrace.fallbackUsed`. This state is recorded at
  `:4160`, independently of the later response-usage display decision.
- `deliver-prepare-D-Yjvi4t.mjs:69` retains `fallbackUsed` in that state.
  Its inbound reply hook at `:124` supplies runId (`:129`) and
  `usageState: consumeReplyUsageState(runId)` (`:130`). The plugin can use
  this even when the native line is disabled.
- `agent-runner-run-B_pIe15I.mjs:4447` maps the same boolean to native
  `model.is_fallback`. No config comparison or undocumented `llm_output`
  flag is needed.
- The direct outbound reply-hook adapter at
  `deliver-prepare-D-Yjvi4t.mjs:257` does not supply usageState. Missing
  metadata, missing matching run identity, and cron paths without this
  inbound hook remain unknown and render an empty `{fallback}`.

### Disabling native usage

`thinking.shared-BI1319dV.mjs:165` resolves `messages.responseUsage` as a
string or a channel map (`configured[channel]`, then `configured.default`).
An explicit session value wins at `:166`. The operator can set
`messages.responseUsage.discord` to `"off"`, accounting for any persisted
session override. `agent-runner-run-B_pIe15I.mjs:4888` then skips native-line
rendering; the plugin's existing footer and `joinAfter` still work.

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
