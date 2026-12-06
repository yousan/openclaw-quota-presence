// Session-local context usage from llm_output. No transcript or disk access.
import { fill } from "./format.js";
import { templatePattern } from "./footer.js";

export const DEFAULT_CONTEXT_TEMPLATE = "🧠 {used}/{window} 🗜️{pct}% ┃ 🤖 {model}{fallback}";
const MAX_SESSIONS = 500;
const MAX_AGE_MS = 24 * 60 * 60_000;
const positive = (n) => Number.isFinite(n) && n > 0;
const hasKey = (value) => typeof value === "string" && value.trim().length > 0;

export function createContextCache({ now = Date.now } = {}) {
  const entries = new Map();
  const runs = new Map();
  function prune(at) {
    for (const map of [entries, runs]) {
      for (const [key, entry] of map) {
        if (at - entry.at >= MAX_AGE_MS) map.delete(key);
      }
    }
  }
  function put(map, key, entry) {
    map.delete(key);
    map.set(key, entry);
    while (map.size > MAX_SESSIONS) map.delete(map.keys().next().value);
  }
  function rememberRun(event, ctx) {
    const at = now();
    prune(at);
    const runId = ctx?.runId ?? event?.runId;
    if (!hasKey(runId) || !hasKey(ctx?.sessionKey)) return;
    put(runs, runId, { sessionKey: ctx.sessionKey, at });
    return runId;
  }
  return {
    // llm_input runs before CLI execution, including its message-tool sends.
    rememberRun,
    record(event, ctx) {
      const at = now();
      const runId = rememberRun(event, ctx);
      const key = ctx?.sessionKey;
      if (!hasKey(key)) return;
      const usage = event?.usage ?? {};
      const promptTotal = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      // OpenClaw's buildUsageContract: prefer an explicit context count,
      // otherwise use this call's prompt tokens, never output or turn totals.
      const used = positive(event?.contextUsedTokens) ? event.contextUsedTokens : promptTotal;
      const budget = event?.contextTokenBudget;
      if (!positive(used) || !positive(budget) || typeof event?.model !== "string") {
        entries.delete(key); // Do not attribute a previous model's numbers to this output.
        return;
      }
      put(entries, key, {
        used, budget,
        windowTokens: positive(event.contextWindowReferenceTokens) ? event.contextWindowReferenceTokens : budget,
        model: event.model, at,
        ...(runId ? { runId } : {}),
      });
    },
    get(key) {
      prune(now());
      return entries.get(key);
    },
    forMessage(ctx) {
      prune(now());
      const run = runs.get(ctx?.runId);
      // A known run owns attribution even when its session has no output yet.
      // Never use the destination's cached usage to fill that gap.
      return entries.get(run ? run.sessionKey : ctx?.sessionKey);
    },
    recordFallback(event, ctx) {
      prune(now());
      const runId = event?.runId ?? ctx?.runId;
      if (event?.runId && ctx?.runId && event.runId !== ctx.runId) return;
      const run = runs.get(runId);
      const entry = run && entries.get(run.sessionKey);
      // Only the authoritative final-reply usage state proves fallback.
      // Do not mark an earlier/later output sharing the same session.
      if (!entry || entry.runId !== runId || typeof event?.usageState?.fallbackUsed !== "boolean") return;
      entry.fallbackUsed = event.usageState.fallbackUsed;
    },
  };
}

// OpenClaw's usage-bar `num` verb (including 1.0k and 1000k).
export function contextNumber(n) {
  if (Math.abs(n) >= 1000) {
    const k = n / 1000;
    return Math.abs(k) < 10 ? `${k.toFixed(1)}k` : `${Math.round(k)}k`;
  }
  return String(Math.trunc(n));
}

function windowNumber(n) {
  return n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : contextNumber(n);
}

export function renderContext(entry, config = {}) {
  const label = (labels, fallback) => Object.hasOwn(labels ?? {}, entry.model) ? labels[entry.model] : fallback;
  return `-# ${fill(config.template ?? DEFAULT_CONTEXT_TEMPLATE, {
    used: contextNumber(entry.used),
    window: label(config.windowLabels, windowNumber(entry.windowTokens)),
    pct: Math.round(entry.used / entry.budget * 100),
    model: label(config.modelLabels, entry.model),
    fallback: entry.fallbackUsed === true ? config.fallbackText ?? "" : "",
  })}`;
}

export function contextPattern(config = {}) {
  return templatePattern(`-# ${config.template ?? DEFAULT_CONTEXT_TEMPLATE}`, {
    used: "\\d+(?:\\.\\d+)?k?",
    window: "[^\\r\\n]*?",
    pct: "\\d+",
    model: "[^\\r\\n]*?",
    fallback: "[^\\r\\n]*?",
  });
}
