# openclaw-quota-presence

An [OpenClaw](https://github.com/openclaw/openclaw) plugin that shows how much
quota is left on each AI provider as your bot's **Discord custom status** — and,
if you want, as a small line under each reply:

<img src="docs/custom-status.png" alt="Discord member list: the bot's custom status reads “Argon 0% | GPT 98% | Opus 100%”" width="255">

<img src="docs/reply-footer.png" alt="A bot reply in Discord ending with a small grey line “Argon 0% | GPT 98% | Opus 100%”; the message text is blurred" width="778">

*The custom status in the member list, and the optional [reply footer](#reply-footer)
(message text blurred). Taken with 0.4.0, where "Opus" was agy's own Claude pool —
to show the quota of the Claude account your agent actually uses, see
[Claude Code's login](#claude-codes-login-claude-code).*

No model calls anywhere, and nothing from any conversation is sent. Two parts:

1. **The plugin** (a Gateway service) collects the numbers and writes one line
   to `<state dir>/quota-presence/status.json` (`{ text, items, updatedAt }`,
   written atomically).
2. **[`automation/set-presence.js`](automation/set-presence.js)**, an OpenClaw
   automation *script payload*, reads that file every 15 minutes and, when the
   line changed, calls the Discord `set-presence` message action — the
   official, supported way to set the bot's presence.

The plugin never touches `@openclaw/discord`: OpenClaw 2026.10.2 gives a plugin
no way to set another plugin's Discord presence in-process.

The numbers come from:

| source | how | groups |
|---|---|---|
| Antigravity CLI | runs `agy -p /usage` (30 s timeout, one run at a time, lock file) | `agy:<slug of the first column>` — e.g. `agy:gemini-4-argon`, `agy:gemini-models`, `agy:claude-and-gpt-models` |
| OpenClaw provider usage | calls the Gateway's own `loadProviderUsageSummary` (the numbers behind `/status`) **inside the Gateway process** — never the `openclaw` CLI | `usage:<provider id>` — e.g. `usage:openai`, `usage:anthropic` |
| Claude Code's login (opt-in, `claudeCode.enabled`) | `GET https://api.anthropic.com/api/oauth/usage` with Claude Code's own OAuth token, read-only — the request Claude Code's `/usage` makes | `claude-code` |

Each group has windows: `5h`, `week`, `day`, or a slug of the provider's own
label (`opus`, `sonnet`, …). What each source gives (checked 2026-10-23,
OpenClaw 2026.10.2):

| source | windows | note |
|---|---|---|
| `agy:gemini-models` | `5h`, `week` | Antigravity's Gemini pool |
| `agy:claude-and-gpt-models` | `5h`, `week` | Antigravity's **own** pool for Claude/GPT models inside agy — not your Anthropic or OpenAI subscription |
| `agy:gemini-4-argon` | `week` | |
| `usage:openai` | `5h`, `week` | needs an OpenAI OAuth/token profile (ChatGPT subscription) |
| `usage:anthropic` | `5h`, `week`, then `sonnet` or `opus`, per-model limits (`slug` of the model name), `extra-usage` | needs an Anthropic OAuth/token profile in OpenClaw's auth store — see below |
| `claude-code` | `5h`, `week`, then model-scoped weekly limits if the plan has any (`fable`, `opus`, …) | the Claude subscription Claude Code is logged in with — see below |

All of them have a reset time (`{reset}`, `{resetAt}`) except the model
windows of `usage:anthropic` without one (`sonnet`/`opus`) and `extra-usage`.

### Claude Code's login (`claude-code`)

If the agent runs Claude through the `claude-cli` runtime, its quota is the
quota of the Claude subscription **Claude Code is logged in with**. Neither
`usage:anthropic` nor `agy:claude-and-gpt-models` is that:

- OpenClaw's Anthropic usage auth (`resolveAnthropicUsageAuth`, OpenClaw
  2026.10.2) looks for an admin key or an OAuth/token profile in OpenClaw's own
  auth store and **skips the `anthropic:claude-cli` profile**, so
  `usage:anthropic` is missing (or belongs to another profile).
- `agy:claude-and-gpt-models` is Antigravity's own pool for Claude/GPT models
  inside agy. Labelled "Opus", it shows agy's quota, not your Claude plan.

`claudeCode.enabled: true` adds the group `claude-code`, read the way Claude
Code's own `/usage` reads it (checked with Claude Code 2.1.309):
`GET https://api.anthropic.com/api/oauth/usage` with the login's OAuth access
token. One request per refresh (every 15 minutes, and after a turn at most
every 2 minutes); no model call, no request body, nothing from any
conversation.

| window | from | what it is |
|---|---|---|
| `5h` | `five_hour` | the plan's session limit (every model, Claude Code and claude.ai together) |
| `week` | `seven_day` | the plan's weekly limit, all models |
| `fable`, `opus`, … | `limits[]` with a model scope, `seven_day_opus`/`seven_day_sonnet` | a weekly limit on one model — only if the plan has one |

Each window has the reset time the API gave (`{reset}`, `{resetAt}`); one it
did not give has none — nothing is computed from the fetch time. `min` (the
default `window`) leaves out the model-scoped windows: a limit on Fable is not
the limit on Opus. On a Max plan (October 2026) there is **no Opus-only
limit** — Opus counts against `5h` and `week` — so label the item for what it
is (`Claude`), not `Opus`.

The token:

- is read from Claude Code's credentials file, `$CLAUDE_CONFIG_DIR/.credentials.json`
  or `~/.claude/.credentials.json` of the Gateway's user (`claudeCode.credentialsFile`
  to point elsewhere). macOS keeps the login in the Keychain; there is no file
  to read, so the group stays unknown;
- is **never refreshed**: refreshing would rotate the refresh token Claude Code
  holds. Claude Code refreshes it whenever it runs (an agent on `claude-cli`
  runs it all the time). A token within a minute of its expiry counts as expired;
- is never logged or written anywhere, is only sent to that one URL, and does
  not follow redirects.

When there is no usable login — no file, no OAuth token (an API-key login),
an expired token, or an HTTP 401/403 — the group goes **unknown at once**
(`{label} ?`, `remaining: null` in `status.json`). A timeout, 429 or 5xx keeps
the last numbers, which `{stale}` marks after `markStaleAfterMs`; a number
whose window has reset since it was fetched is dropped, never shown for the
new window.

`claude -p /usage` gives the same numbers without a model call too, but takes
about 90 s of CPU (it also analyses the local transcripts) and prints prose
without a year, so the plugin does not run it.

## Install

```jsonc
{
  "plugins": {
    "allow": ["quota-presence"],
    "load": { "paths": ["/path/to/openclaw-quota-presence"] },
    "entries": {
      "quota-presence": {
        "enabled": true,
        // agent_end is a conversation hook; non-bundled plugins need this to refresh after each turn
        "hooks": { "allowConversationAccess": true },
        "config": {
          "items": [
            { "label": "Argon", "source": "agy:gemini-4-argon" },
            { "label": "GPT", "source": "usage:openai" },
            { "label": "Claude", "source": "claude-code", "windows": ["5h", "week"] }
          ],
          "itemTemplate": "{label} {remaining}%{stale}",
          // the Claude subscription Claude Code is logged in with; see above
          "claudeCode": { "enabled": true }
        }
      }
    }
  }
}
```

With no `items`, every group found is listed (`"items": "auto"`).

Then let the agent's message tool set the presence (the `presence` action gate
is off by default) and make sure custom status is not overwritten:

```jsonc
{
  "channels": {
    "discord": {
      "actions": { "presence": true }
      // and no "autoPresence": { "enabled": true }
    }
  }
}
```

Restart (or let the Gateway hot-reload), check that `status.json` appears, then
create the automation. Replace the placeholder with the real path first:

```sh
STATE=~/.openclaw   # your OpenClaw state dir
sed "s#__STATUS_FILE__#$STATE/quota-presence/status.json#g" automation/set-presence.js > /tmp/set-presence.js
openclaw automations create \
  --name "Quota presence" \
  --every 15m \
  --script /tmp/set-presence.js \
  --script-timeout-seconds 60 \
  --script-tool-budget 5 \
  --tools read,message \
  --session isolated \
  --no-deliver
openclaw automations run <job-id> --wait   # first run now, instead of in 15 minutes
```

The script keeps the line it applied in the job's state (`trigger.state`) and
sends again only when the line changes, or after an hour (a Discord reconnect
resets the bot's presence). It cuts the line to 128 UTF-16 code units. A missing
file, an empty line (every source down) or a file older than 6 hours leaves the
current status alone; a broken file or a failed `set-presence` fails the run,
so it shows in `openclaw automations runs` and the next run retries. Its
constants (`STATUS`, `REAPPLY_MS`, …) are at the top of the file.

## Config

| key | default | |
|---|---|---|
| `items` | `"auto"` | `[{ label, source, window, windows }]`. `window`: `min` (the tightest limit of the group; default), or a window id. `windows: ["5h", "week"]`: several windows, shown through `{windows}` |
| `template` | `"{items}"` | `{items}`, `{time}` (HH:MM in `timeZone`; unset = the host's zone) |
| `itemTemplate` | `"{label} {remaining}%"` | also `{used}`, `{window}`, `{reset}` (45m / 3h / 2d), `{resetAt}` (10/28 16:04), `{windows}`, `{stale}` (`staleMark` when the numbers are old). With `windows`, `{remaining}`/`{window}`/… are the tightest of them |
| `missingTemplate` | `"{label} ?"` | an item with no data (none of its windows found); `false` hides it |
| `separator` | `" \| "` | |
| `windowTemplate` | `"{window} {remaining}%"` | one window inside `{windows}`; same placeholders as `itemTemplate`. A window the source lacks is left out |
| `windowSeparator` | `"・"` | between the windows of `{windows}` |
| `windowLabels` | `{}` | names for `{window}`, e.g. `{ "5h": "5h", "week": "1w" }`; others show their id |
| `resetAtFormat` | `"M/D HH:mm"` | `{resetAt}`: `YYYY` `M` `MM` `D` `DD` `H` `HH` `mm`, the rest literal |
| `resetAtTodayFormat` | unset | used instead when the reset is today (in `timeZone`), e.g. `"HH:mm"` |
| `resetPrecision` | `1` | `{reset}` units: `1` → `30h`, `2` → `1d6h` / `3h20m` (the last one rounded) |
| `timeZone` | unset | for `{resetAt}` (unset: **Asia/Tokyo**) and `{time}` (unset: the host's zone) |
| `maxLength` | `128` | Discord's custom status limit (UTF-16 code units); longer text is cut with `…` |
| `intervalMs` | `900000` | refresh every 15 minutes (minimum 60000) |
| `refreshOnAgentEnd` | `true` | also refresh after each agent turn… |
| `minUpdateIntervalMs` | `120000` | …but at most this often; a turn inside the gap schedules one refresh at its end |
| `staleAfterMs` | `10800000` | a source that fails keeps its last numbers this long (0 = forever); never past the window's reset time |
| `markStaleAfterMs` | `2 × intervalMs + 5 min` (35 min) | `{stale}` shows `staleMark` for numbers fetched longer ago than this (0 = never) |
| `staleMark` | `"*"` | what `{stale}` shows |
| `statusFile` | `<state>/quota-presence/status.json` | where the line is written |
| `agy` | `{ enabled: true, command: "agy", args: ["-p", "/usage"], timeoutMs: 30000, lockFile: "<state>/quota-presence/agy.lock" }` | |
| `usage` | `{ enabled: true, timeoutMs: 10000 }` | also `providers` (only these), `agentDir`, `module` (path to the dist chunk, if it cannot be found) |
| `claudeCode` | `{ enabled: false, timeoutMs: 10000 }` | the plan usage of Claude Code's login, group `claude-code`; also `credentialsFile`. See [above](#claude-codes-login-claude-code) |
| `footer` | `{ enabled: false, template: "-# {items}", channels: ["discord"], maxLength: 300 }` | add the status as a small line under each reply; **turns off Discord's streamed preview**. Can have its own display keys. See below |
| `usageTemplate` | `{ enabled: false }` | put the line into OpenClaw's own `/usage` footer instead; **keeps Discord's streamed preview**. Needs `base`; also `output` (`<state>/quota-presence/usage-footer.json`). See [below](#quota-in-openclaws-own-usage-footer-0100) |

### Examples

Rendered from the numbers of 2026-10-23 09:10 JST.

Short custom status (the default templates):

```jsonc
"items": [
  { "label": "Argon", "source": "agy:gemini-4-argon" },
  { "label": "GPT", "source": "usage:openai" },
  { "label": "AG-Claude", "source": "agy:claude-and-gpt-models" }
]
```
```
Argon 0% | GPT 100% | AG-Claude 100%
```

Short, with time to reset in two units:

```jsonc
"itemTemplate": "{label} {remaining}%·{reset}",
"resetPrecision": 2
```
```
Argon 0%·5d7h | GPT 100%·4h51m | AG-Claude 100%·7d
```

Detailed reply footer, both windows and when they reset (the status keeps the short line):

```jsonc
"footer": {
  "enabled": true,
  "items": [
    { "label": "Argon", "source": "agy:gemini-4-argon" },
    { "label": "GPT", "source": "usage:openai", "windows": ["5h", "week"] },
    { "label": "AG-Claude", "source": "agy:claude-and-gpt-models", "windows": ["5h", "week"] }
  ],
  "itemTemplate": "{label} {windows}",
  "windowTemplate": "{window} {remaining}% ↻{resetAt}",
  "windowLabels": { "week": "1w" },
  "resetAtTodayFormat": "HH:mm"
}
```
```
-# Argon 1w 0% ↻10/28 16:04 | GPT 5h 100% ↻14:00・1w 100% ↻10/30 03:01 | AG-Claude 5h 100% ↻14:03・1w 100% ↻10/30 09:03
```

The Claude account your agent uses, with old numbers marked (`claudeCode.enabled: true`;
numbers of 2026-10-23 23:07 JST):

```jsonc
"items": [
  { "label": "Claude", "source": "claude-code", "windows": ["5h", "week"] }
],
"itemTemplate": "{label} {windows}",
"windowTemplate": "{window} {remaining}%{stale} ↻{resetAt}",
"windowLabels": { "week": "1w" },
"resetAtTodayFormat": "HH:mm"
```
```
Claude 5h 65% ↻10/24 01:40・1w 92% ↻10/30 17:00
```

The same after two failed refreshes in a row: `Claude 5h 65%* ↻10/24 01:40・1w 92%* ↻10/30 17:00`;
with no usable login: `Claude ?`.

### Reply footer

Off by default. With `footer.enabled: true` each outgoing Discord message ends
with one small line:

```
Here is the answer…
-# Argon 55% | GPT 84% | Claude 92%
```

```jsonc
"config": {
  "items": [ /* as above */ ],
  "footer": { "enabled": true }   // template "-# {items}", channels ["discord"]
}
```

- Turn it on or off with `"enabled"`, then **`openclaw plugins reload
  quota-presence --wait`** (or restart the Gateway): the hook is registered when
  the plugin loads, so a config hot reload alone does not add or remove it.
- The numbers are the plugin's cached ones (the same as `status.json`). Sending a
  message never runs `agy` or a usage request.
- It runs in OpenClaw's `message_sending` hook, which is called once per outgoing
  message **before** Discord splits long text, so the line is added once, at the
  very end of the last part.
- Exactly one line: footer lines already at the end of the text (an earlier one,
  or one the model copied from the chat) are replaced, so a resend or re-edit
  never stacks them. Other `-#` lines the model writes stay.
- Left alone: empty and attachment-only messages, `NO_REPLY` / `HEARTBEAT_OK`,
  reasoning quotes (`> 🧠 …`), text whose code block is still open, and anything
  before the first refresh (no `Argon ? | GPT ? | Claude ?` line). A text message
  with an attachment gets the line under its text.
- Every outgoing Discord message gets it, not only replies: the agent's own
  `message` tool sends, automation/cron deliveries and error notices too. If one
  turn sends several messages, each ends with the line.
- `channels: []` adds it on every channel; `template` must keep `{items}`.
- `accounts: ["default"]` keeps it to those channel accounts — for one Gateway
  running several Discord bots (multi-agent), where only one bot should show
  the quota. Unset adds it for every account.
- Its own `items`, `itemTemplate`, `separator`, `missingTemplate`,
  `windowTemplate`, `windowSeparator`, `windowLabels`, `resetAtFormat`,
  `resetAtTodayFormat`, `resetPrecision`, `staleMark`, `timeZone`: any it leaves out come
  from the main config, so a footer with only `enabled` shows the same line as
  the custom status (as in 0.3.0). Changing them needs no reload. The line is
  cut to `footer.maxLength` (300); the custom status stays at 128.
- After changing the footer's items or templates, a footer in the old format
  is no longer recognised; an older message re-edited later may end up with
  both lines.
- `joinAfter` (a regex source) puts the status at the end of the message's last
  line when that line matches, instead of on a line of its own — e.g. after
  OpenClaw's `/usage full` line (`messages.responseUsage`, `messages.usageTemplate`),
  so both fit on one small line. `joinSeparator` goes between them (default
  `" | "`); the footer's leading `-# ` is dropped. A status joined there earlier
  is replaced, so it stays idempotent. A last line that does not match gets the
  usual separate line.

  ```jsonc
  "footer": { "enabled": true, "joinAfter": "^-# context" }
  // Answer…
  // -# context 74% (296k / 400k) | Opus 5.5 | GPT 84% | Claude 1w 26% ↻12/4 17:00
  ```

#### Context usage for message-tool sends (0.9.0)

OpenClaw 2026.10.6 adds its own usage line to final interactive replies, but
not to progress notes or reports sent with the message tool. Opt in to a
session context fallback with `footer.context.enabled` (default `false`):

```jsonc
"footer": {
  "enabled": true,
  "joinAfter": "^-# 🧠",
  "joinSeparator": " | ",
  "context": {
    "enabled": true,
    "template": "🧠 {used}/{window} 🗜️{pct}% ┃ 🤖 {model}{fallback}",
    "fallbackText": "",
    "modelLabels": { "claude-opus-5-5": "Opus 5.5" },
    "windowLabels": { "claude-opus-5-5": "1M" }
  }
}
// Progress report…
// -# 🧠 272k/1M 🗜️68% ┃ 🤖 Opus 5.5 | Claude 92%
```

The example model id must match the id emitted by your runtime. Both label
maps default to `{}` and are keyed by **model id**; `footer.context.windowLabels`
is separate from the quota-window names in `footer.windowLabels`.

| placeholder | value |
|---|---|
| `{used}` | Positive `contextUsedTokens`, otherwise the last call's `input + cacheRead + cacheWrite`; formatted like OpenClaw's `num` verb (`272000` → `272k`, `9500` → `9.5k`) |
| `{window}` | `windowLabels[model]`, otherwise compact `contextWindowReferenceTokens` (falling back to `contextTokenBudget`), e.g. `1M` or `400k` |
| `{pct}` | `round(used / contextTokenBudget * 100)`; the budget can differ from the displayed reference window |
| `{model}` | `modelLabels[model]`, otherwise the model id as received |
| `{fallback}` | `fallbackText` only when authoritative final-reply metadata confirms fallback for this output's run; otherwise empty. `fallbackText` defaults to `""` and is inserted verbatim, including any leading space |

- The template excludes the `-# ` prefix; the plugin adds it. Set `joinAfter`
  to match both your native usage line and this template to join quota onto
  that line. Without a matching `joinAfter`, quota stays on a separate line.
- The latest usable `llm_output` is cached by exact execution `sessionKey`.
  `llm_input` records **runId → execution sessionKey** before execution;
  `llm_output` also refreshes that mapping. When `message_sending.ctx.runId`
  has a mapping, only that execution session's snapshot is used. Missing or
  expired usage for a known execution never falls back to the destination.
  Without a runId or a retained mapping, lookup uses `ctx.sessionKey` as in
  0.8.0. Neither sessionId nor channel is used to guess a run.
- Session snapshots and run mappings are separate in-memory caches, each
  bounded to 500 entries and 24 hours. Updating moves an entry to the newest
  position; overflow evicts the oldest update. Reads/writes prune expiry,
  and reads do not extend retention. Unusable output clears the session's
  previous snapshot while retaining run attribution.
- `llm_input`, `llm_output`, and a read-only `reply_payload_sending` observer
  are registered only when both footer flags are enabled. Like `agent_end`,
  the LLM hooks require
  `plugins.entries.quota-presence.hooks.allowConversationAccess: true`.
  Changing either enabled flag requires a plugin reload by the operator.
- If the last non-quota line matches `joinAfter`, it is treated as OpenClaw's
  own usage line and kept; only its quota suffix is replaced. Otherwise a
  trailing context line matching the configured template is replaced before
  adding the new context and quota. Reapplying the hook does not stack lines.
- No matching fresh session entry means the existing quota-only behavior.
  The existing channel/account filters, message exclusions, and requirement
  for usable cached quota still apply. Sending never fetches usage.
- On the CLI runtime, `llm_output` is emitted after a run produces assistant
  text. Progress sent earlier can only use a previous cached output for the
  same session; a fresh session has none. This is a snapshot, not a live
  token counter.

**Isolated cron limitation (checked against installed OpenClaw 2026.10.6):**
the run's `llm_output` uses a key ending in `:run:<sessionId>`, but ordinary
Discord message-tool sends use the destination conversation's route key for
`message_sending`. Direct final `announce` delivery also supplies a session
key, normally the destination conversation key, not the isolated run key.
In this installed build, the direct message-sending path also omits `runId`
unless a group dispatch context supplies it. Consequently, the compatibility
lookup can still show a cached destination snapshot, or quota alone when
there is none. A known run mapping prevents this mix-up, but this plugin
cannot guarantee execution attribution for sends that carry no run identity.
Direct final announce does not expose the isolated run's output via runId.
No OpenClaw changes or guessed session remapping are made here. See
[the source trace](docs/openclaw-2026.10.6-context-routing.md) for file:line
references and exceptions.

#### Generate all usage lines in the plugin

The operator can disable OpenClaw's native line for Discord while keeping
plugin-generated context and quota enabled. In the host configuration, set
the relevant channel in `messages.responseUsage` to `"off"`, preserving any
other channel settings:

```jsonc
"messages": {
  "responseUsage": { "discord": "off" }
}
```

A persisted session-level `responseUsage` override takes precedence over
this channel default; the operator must also clear or disable such overrides
if present. This repository does not change host configuration or reload it.

Keep `footer.joinAfter` unchanged when it already matches `^-# 🧠`; it also
matches the plugin's context line. For example, the plugin configuration can
use the following footer (provider items remain configured as before):

```jsonc
"footer": {
  "enabled": true,
  "template": "-# 🔋 {items}",
  "joinAfter": "^-# 🧠",
  "context": {
    "enabled": true,
    "modelLabels": { "claude-opus-5-5": "Opus 5.5" },
    "fallbackText": " 🔁Fallback model"
  }
}
// Final reply…
// -# 🧠 272k/1M 🗜️68% ┃ 🤖 Opus 5.5 | 🔋 Claude 92%
```

The default context template ends in `{fallback}`. If you configured a
custom template in 0.8.0, append `{fallback}` explicitly to use the marker.
Its text is configurable; leave `fallbackText` empty to hide it.

The fallback marker uses `reply_payload_sending.usageState.fallbackUsed`,
the same authoritative flag that feeds OpenClaw's `model.is_fallback`, only
when it matches the cached output's runId. `llm_output` itself has no such
flag. The plugin does not infer fallback from a different configured model,
provider, alias, or model override. Missing usage state, missing run identity,
or a cached output from another run means the marker stays hidden. A delayed
reply hook cannot mark a newer run's snapshot as fallback.

Remaining differences:

- CLI progress messages sent before `llm_output` use the previous completed
  output in the same session. A fresh session has no context numbers yet.
- Isolated cron progress with a known run mapping has no numbers until that
  run produces output; it never borrows numbers from the destination.
  **The installed direct cron path normally has no runId**, so the allowed
  compatibility lookup can still display the destination's previous numbers.
  It is not possible to promise that all cron progress is context-free in
  this build without removing that compatibility behavior or changing the host.
- Final cron announce normally has the same missing-runId limitation. When
  a sending context does provide a mapped runId, its execution session's
  completed output is used; otherwise the plugin cannot recover it reliably.
- The marker is not predicted during execution. Progress can carry the
  previous snapshot's already-confirmed marker; a fresh output has none until
  matching final-reply usage metadata arrives. Cron delivery generally lacks
  that authoritative metadata, so its fallback status stays unknown.
- Native usage lines that remain enabled keep the 0.8.0 behavior: they are
  preserved and quota is joined once. Rendering still requires usable quota
  data, and the existing message exclusions and channel/account filters apply.

#### Effect on streaming (OpenClaw 2026.10.2)

`@openclaw/discord` checks, for every inbound message, whether any plugin has a
`message_sending` or `reply_payload_sending` hook; if so it does not create the
draft preview message (`allowProviderPreview` in the draft-preview controller).
So while the footer is on, **for every Discord reply of that Gateway**:

- `streaming.mode` `partial` / `block`: no live-updating draft; the reply
  appears in one go when it is done.
- `streaming.mode` `progress`: no tool-progress draft (the "working…" message
  with tool rows); the typing indicator still shows.
- If `agents.defaults.blockStreamingDefault` is `"on"` (and
  `streaming.block.enabled` is unset), losing the preview turns block streaming
  on: the reply goes out in several messages and each gets the line.
- Otherwise nothing changes: the final text, chunking, attachments, threads and
  the custom status are the same.

The two hooks that can change a reply's text are exactly the two that turn the
preview off, so the footer hook cannot have both. `footer.enabled: false` (and
a reload) brings the preview back. To keep the numbers under the reply as well,
use `usageTemplate`.

With the Claude CLI runtime the missing preview has a second effect
(OpenClaw 2026.12.12): the short notes the model writes before each tool call
have nowhere to go, so they all arrive at the top of the final reply.

#### Quota in OpenClaw's own usage footer (0.10.0)

OpenClaw can add a footer to its replies itself (`messages.responseUsage:
"full"`), rendered from a template file that it watches
(`messages.usageTemplate`). With `usageTemplate` on, the plugin writes that file
from your base template, with the footer's line in place of `{quota}`. It
registers no send hook, so the preview stays on.

`~/usage-footer.base.json`:

```json
{
  "schema": "openclaw.usageBar.v1",
  "output": {
    "sep": "",
    "surfaces": {
      "discord": [
        { "text": "-# 🧠 {context.used_tokens|num|?} ┃ 🤖 {model.display_name}" },
        { "map": "agentId", "cases": { "main": " ┃ 🔋 {quota}" } }
      ]
    }
  }
}
```

```json5
{
  messages: {
    responseUsage: { discord: "full" },
    usageTemplate: "~/.openclaw/quota-presence/usage-footer.json", // the output
  },
  plugins: { entries: { "quota-presence": { config: {
    usageTemplate: { enabled: true, base: "~/usage-footer.base.json" },
    footer: { enabled: false, separator: " · " }, // display keys are still used
  } } } },
}
```

- The file is rewritten on each refresh, and only when the line changed. A
  change to the base file shows up at the next refresh.
- With no numbers (nothing fetched yet, or all of them stale), a string that
  contains `{quota}` becomes empty, so keep the separator in the same string.
- Use a `map` on `agentId`, as above, when only some agents should show it.
- OpenClaw adds this footer to final replies in a conversation only. Messages
  sent with the `message` tool or by a cron job do not get it; `footer` does
  cover those, at the cost of the preview.

## How it works / limitations

- The plugin only fetches, formats and writes `status.json`, every refresh
  (so `updatedAt` shows it is alive). A failing source keeps its last numbers
  until `staleAfterMs`.
- The Discord side is the message tool's `set-presence` action
  (`activityType: "custom"`), called from an automation script — no model call,
  no Discord module loading, no extra bot connection or token.
- Up to one interval (15 min) between the file changing and Discord showing it.
- `set-presence` sets the default Discord account's presence. With several
  accounts, run the script for each (the action takes the job's account).
- Do not combine with `channels.discord.autoPresence` — it overwrites the
  status every few seconds.
- A presence API for other plugins would remove the automation step; see
  [`upstream/discord-presence`](../../upstream/discord-presence/README.md) for a
  proposed upstream change.
- `loadProviderUsageSummary` is not on the public plugin SDK; the plugin finds
  the hashed `dist/provider-usage-*.mjs` chunk that exports it. If an OpenClaw
  update renames it, set `usage.module` (and please open an issue).
- A provider OpenClaw cannot read usage for (no subscription/OAuth credential
  in the agent's auth store) has no `usage:` group — `/status` shows nothing
  for it either. For Claude through `claude-cli`, use `claude-code`; an agy
  group is agy's own pool, not that provider's.

## Development

```
npm test   # node --test, no dependencies
```

## License

MIT
