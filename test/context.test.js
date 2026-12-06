import test from "node:test";
import assert from "node:assert/strict";
import { createContextCache, contextNumber, renderContext, contextPattern } from "../src/context.js";
import { footerHook } from "../openclaw/index.js";

const output = {
  model: "claude-opus-5-5", contextTokenBudget: 400_000, contextWindowReferenceTokens: 1_000_000,
  usage: { input: 2000, cacheRead: 260_000, cacheWrite: 10_000, output: 5000, total: 999_999 },
};
const ctx = { channelId: "discord", sessionKey: "agent:test:discord:channel:1" };
const running = { config: { items: [{ label: "Claude", source: "claude-code" }] }, renderWith: () => "-# Claude 92%" };
const config = { context: { enabled: true, modelLabels: { "claude-opus-5-5": "Opus 5.5" } }, joinAfter: "^-# 🧠" };
const contextLine = "-# 🧠 272k/1M 🗜️68% ┃ 🤖 Opus 5.5";
const joined = `${contextLine} | Claude 92%`;
const hook = (content, cache, footer = config, hookCtx = ctx) => footerHook(running, footer, { content }, hookCtx, cache);
function seeded() {
  const cache = createContextCache();
  cache.record(output, ctx);
  return cache;
}

test("context cache uses last-call prompt tokens, explicit context counts, and the reference window", () => {
  const cache = createContextCache({ now: () => 123 });
  cache.record(output, ctx);
  assert.deepEqual(cache.get(ctx.sessionKey), { used: 272_000, budget: 400_000, windowTokens: 1_000_000, model: output.model, at: 123 });
  cache.record({ ...output, contextUsedTokens: 123_456, contextWindowReferenceTokens: undefined }, ctx);
  assert.equal(cache.get(ctx.sessionKey).used, 123_456);
  assert.equal(cache.get(ctx.sessionKey).windowTokens, 400_000);
  for (const contextUsedTokens of [0, -1, undefined, NaN]) {
    cache.record({ ...output, contextUsedTokens }, ctx);
    assert.equal(cache.get(ctx.sessionKey).used, 272_000);
  }
});

test("context cache ignores unusable events and never mixes sessions", () => {
  const cache = seeded();
  cache.record(output, {});
  assert.equal(cache.get(undefined), undefined);
  assert.equal(cache.get("other"), undefined);
  for (const overrides of [{ usage: {} }, { usage: { total: 200 } }, { contextTokenBudget: 0 }, { contextTokenBudget: Infinity }, { model: undefined }]) {
    cache.record(output, ctx);
    cache.record({ ...output, ...overrides }, ctx);
    assert.equal(cache.get(ctx.sessionKey), undefined);
  }
});

test("context cache keeps at most 500 sessions, evicting the least recently updated", () => {
  const cache = createContextCache();
  for (let i = 0; i < 500; i++) cache.record(output, { sessionKey: `s${i}` });
  cache.record({ ...output, contextUsedTokens: 42 }, { sessionKey: "s0" });
  cache.record(output, { sessionKey: "s500" });
  assert.equal(cache.get("s1"), undefined);
  assert.equal(cache.get("s0").used, 42);
  assert.equal(cache.get("s500").used, 272_000);
  assert.equal(Array.from({ length: 501 }, (_, i) => cache.get(`s${i}`)).filter(Boolean).length, 500);
});

test("context cache expires on reads and writes after 24 hours; reads do not extend expiry", () => {
  let now = 0;
  const cache = createContextCache({ now: () => now });
  cache.record(output, ctx);
  now = 24 * 60 * 60_000 - 1;
  assert.ok(cache.get(ctx.sessionKey));
  cache.record(output, { sessionKey: "newer" });
  now++;
  assert.equal(cache.get(ctx.sessionKey), undefined);
  assert.ok(cache.get("newer"));
  now *= 2;
  cache.record(output, { sessionKey: "latest" });
  assert.equal(cache.get("newer"), undefined);
  assert.ok(cache.get("latest"));
});

test("context rendering matches OpenClaw num and uses the budget for percent", () => {
  for (const [n, expected] of [[999, "999"], [1000, "1.0k"], [9500, "9.5k"], [10_000, "10k"], [272_000, "272k"], [1_000_000, "1000k"]]) {
    assert.equal(contextNumber(n), expected);
  }
  const entry = seeded().get(ctx.sessionKey);
  assert.equal(renderContext(entry, config.context), contextLine);
  assert.equal(renderContext({ ...entry, windowTokens: 400_000 }), "-# 🧠 272k/400k 🗜️68% ┃ 🤖 claude-opus-5-5");
  assert.equal(renderContext({ ...entry, used: 500_000 }), "-# 🧠 500k/1M 🗜️125% ┃ 🤖 claude-opus-5-5");
});

test("context rendering supports templates and literal model/window labels", () => {
  const entry = seeded().get(ctx.sessionKey);
  const custom = { template: "[{model}] {used} of {window} ({pct}%) {unknown}", modelLabels: { [output.model]: "Opus [5.5]+" }, windowLabels: { [output.model]: "1M (reference)" } };
  const line = renderContext(entry, custom);
  assert.equal(line, "-# [Opus [5.5]+] 272k of 1M (reference) (68%) {unknown}");
  assert.ok(contextPattern(custom).test(line));
  assert.ok(!contextPattern(custom).test("-# an unrelated note"));
  assert.equal(renderContext({ ...entry, model: "toString" }).endsWith("🤖 toString"), true);
});

test("context hook adds context and joins quota once; missing, disabled, or expired entries keep quota-only behavior", () => {
  const cache = seeded();
  assert.deepEqual(hook("hello", cache), { content: `hello\n${joined}` });
  assert.equal(hook(`hello\n${joined}`, cache), undefined);
  for (const absent of [undefined, createContextCache()]) assert.deepEqual(hook("hello", absent), { content: "hello\n-# Claude 92%" });
  assert.deepEqual(hook("hello", cache, { ...config, context: { enabled: false } }), { content: "hello\n-# Claude 92%" });
  assert.deepEqual(hook("hello", cache, config, { ...ctx, sessionKey: "other" }), { content: "hello\n-# Claude 92%" });
  assert.deepEqual(hook("hello", cache, config, { channelId: "discord" }), { content: "hello\n-# Claude 92%" });
  let now = 0;
  const expired = createContextCache({ now: () => now });
  expired.record(output, ctx);
  now = 86_400_000;
  assert.deepEqual(hook("hello", expired), { content: "hello\n-# Claude 92%" });
});

test("context hook preserves native usage, even when quota is already joined or separate", () => {
  const cache = seeded();
  const native = "-# 🧠 273k/1M 🗜️68% ┃ 🤖 Native Model";
  const expected = { content: `hello\n${native} | Claude 92%` };
  for (const suffix of ["", " | Claude 10%", "\n-# Claude 10%\n"]) {
    assert.deepEqual(hook(`hello\n${native}${suffix}`, cache), expected);
  }
  assert.equal(hook(expected.content, cache), undefined);
});

test("context hook replaces standalone context and quota with custom templates and separators", () => {
  const cache = seeded();
  const footer = { ...config, joinAfter: "^-# context", joinSeparator: " ┃ ", context: { ...config.context, template: "context {pct}% ({used}/{window}) {model}" } };
  const line = "-# context 68% (272k/1M) Opus 5.5";
  const expected = `hello\n${line} ┃ Claude 92%`;
  assert.deepEqual(hook("hello", cache, footer), { content: expected });
  assert.deepEqual(hook(`hello\n${line}`, cache, footer), { content: expected });
  assert.deepEqual(hook(`hello\n${line} ┃ Claude 1%`, cache, footer), { content: expected });
  assert.equal(hook(expected, cache, footer), undefined);
  const separate = { ...footer, joinAfter: undefined };
  const old = "-# context 10% (40k/400k) Old Model";
  assert.deepEqual(hook(`hello\n${old}\n-# Claude 1%`, cache, separate), { content: `hello\n${line}\n-# Claude 92%` });
  assert.equal(hook(`hello\n${line}\n-# Claude 92%`, cache, separate), undefined);
  assert.deepEqual(hook(`hello\n${old}\n${old}\n-# Claude 1%`, cache, separate), { content: `hello\n${line}\n-# Claude 92%` });
  const nonmatchingJoin = { ...footer, joinAfter: "^-# native" };
  assert.deepEqual(hook(`hello\n${old} ┃ Claude 1%`, cache, nonmatchingJoin), { content: `hello\n${line}\n-# Claude 92%` });
  assert.deepEqual(hook("hello", cache, { ...separate, joinAfter: "(" }), { content: `hello\n${line}\n-# Claude 92%` });
});

test("context hook retains channel/account filtering and exclusions", () => {
  const cache = seeded();
  for (const content of [undefined, "", " ", "NO_REPLY", "HEARTBEAT_OK", "> 🧠 thinking", "```js\nunclosed", "-# Claude 92%"]) {
    assert.equal(hook(content, cache), undefined, String(content));
  }
  assert.equal(hook(contextLine, cache, { ...config, joinAfter: undefined }), undefined);
  assert.equal(footerHook(null, config, { content: "hello" }, ctx, cache), undefined);
  assert.equal(footerHook({ renderWith: () => "" }, config, { content: "hello" }, ctx, cache), undefined);
  assert.equal(hook("hello", cache, config, { ...ctx, channelId: "slack" }), undefined);
  assert.equal(hook("hello", cache, { ...config, accounts: ["other"] }), undefined);
  assert.deepEqual(hook("hello\n```js\ncode\n```", cache), { content: `hello\n\`\`\`js\ncode\n\`\`\`\n${joined}` });
});
