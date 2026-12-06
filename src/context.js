// Session-local context usage from llm_output. No transcript or disk access.
import { fill } from "./format.js";
import { templatePattern } from "./footer.js";

export const DEFAULT_CONTEXT_TEMPLATE = "🧠 {used}/{window} 🗜️{pct}% ┃ 🤖 {model}";
const MAX_SESSIONS = 500;
const MAX_AGE_MS = 24 * 60 * 60_000;
const positive = (n) => Number.isFinite(n) && n > 0;

export function createContextCache({ now = Date.now } = {}) {
  const entries = new Map();
  function prune(at) {
    for (const [key, entry] of entries) {
      if (at - entry.at >= MAX_AGE_MS) entries.delete(key);
    }
  }
  return {
    record(event, ctx) {
      const at = now();
      prune(at);
      const key = ctx?.sessionKey;
      if (typeof key !== "string" || !key.trim()) return;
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
      entries.delete(key);
      entries.set(key, {
        used, budget,
        windowTokens: positive(event.contextWindowReferenceTokens) ? event.contextWindowReferenceTokens : budget,
        model: event.model, at,
      });
      while (entries.size > MAX_SESSIONS) entries.delete(entries.keys().next().value);
    },
    get(key) {
      prune(now());
      return entries.get(key);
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
  })}`;
}

export function contextPattern(config = {}) {
  return templatePattern(`-# ${config.template ?? DEFAULT_CONTEXT_TEMPLATE}`, {
    used: "\\d+(?:\\.\\d+)?k?",
    window: "[^\\r\\n]*?",
    pct: "\\d+",
    model: "[^\\r\\n]*?",
  });
}
