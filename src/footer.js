// The reply footer: the status line as a small "-#" line under a reply.
// Applied to one outgoing message (message_sending runs once per payload,
// before the channel splits long text), so the line lands once, at the end.

import { DEFAULT_STALE_MARK, fill } from "./format.js";

const SILENT = /^\s*(NO_REPLY|HEARTBEAT_OK)\s*$/;
const REASONING = /^\s*>\s*🧠/; // Discord's reasoning quote ("> 🧠 …")
const FENCE = /^\s*(```|~~~)/;

/**
 * A pattern for a whole footer line as `opts` renders it, with any numbers:
 * used to find footers already in the text (an older one, or one the model
 * copied from the chat history) so there is only ever one.
 * @param {object} opts  template, itemTemplate, missingTemplate, separator, items,
 *   windowTemplate, windowSeparator, windowLabels, resetAtFormat, resetAtTodayFormat, staleMark
 */
export function footerPattern(opts = {}) {
  const {
    template = "-# {items}",
    itemTemplate = "{label} {remaining}%",
    missingTemplate = "{label} ?",
    separator = " | ",
    windowTemplate = "{window} {remaining}%",
    windowSeparator = "・",
    resetAtFormat = "M/D HH:mm",
    resetAtTodayFormat,
    staleMark = DEFAULT_STALE_MARK,
  } = opts;
  const labels = Array.isArray(opts.items) ? opts.items.map((i) => i.label ?? i.source).filter(Boolean) : [];
  const label = labels.length ? `(?:${labels.map(escape).join("|")})` : ".+?";
  const names = Object.values(opts.windowLabels ?? {}).filter(Boolean).map(escape);
  const resetAt = [resetAtFormat, resetAtTodayFormat].filter((f) => f !== undefined).map(dateRegex);
  const vars = {
    label,
    remaining: "\\d{1,3}",
    used: "\\d{1,3}",
    window: `(?:${[...names, "\\S*"].join("|")})`,
    reset: "\\S*",
    resetAt: `(?:${resetAt.join("|")})?`,
    stale: `(?:${escape(staleMark)})?`,
  };
  const win = toRegex(windowTemplate, vars, false);
  vars.windows = `(?:${win}(?:${escape(windowSeparator)}${win})*)`;
  const alts = [toRegex(itemTemplate, vars)];
  if (missingTemplate !== false) alts.push(toRegex(missingTemplate, { label }));
  const item = `(?:${alts.join("|")})`;
  const items = `${item}(?:${escape(separator)}${item})*`;
  return new RegExp(`^${toRegex(template, { items, time: "(?:\\d{2}:\\d{2})?" })}$`);
}

/** A resetAt format as a regex: date tokens → digits, the rest literal. */
function dateRegex(format) {
  return String(format)
    .split(/(YYYY|MM|M|DD|D|HH|H|mm)/)
    .map((part, i) => (i % 2 ? "\\d{1,4}" : escape(part)))
    .join("");
}

/**
 * `content` with `line` at the end, or undefined to leave the message alone:
 * nothing to add to (empty, media only, NO_REPLY, a reasoning quote, only a
 * footer), or an unclosed code fence the line would land inside.
 * Footer lines already at the end are replaced, so applying it twice changes nothing.
 *
 * `join` (optional, from footerJoin()): when the last line matches `join.match`,
 * the line goes at the end of it (after `join.separator`, without its leading
 * "-# ") instead of on a line of its own; a footer joined there earlier is
 * replaced first (`join.suffix`).
 * `context` optionally supplies a fallback line and its recognition pattern.
 * A native joinAfter match takes precedence over this fallback.
 */
export function applyFooter(content, line, pattern, join, context) {
  if (!line || typeof content !== "string" || !content.trim()) return;
  if (SILENT.test(content) || REASONING.test(content)) return;
  const lines = content.replace(/\s+$/, "").split("\n");
  while (lines.length && (!lines.at(-1).trim() || pattern?.test(lines.at(-1).trim()))) lines.pop();
  if (!lines.length) return;
  if (lines.filter((l) => FENCE.test(l)).length % 2) return;
  if (join?.match) {
    const last = lines.at(-1).replace(/\s+$/, "");
    const base = join.suffix ? last.replace(join.suffix, "") : last;
    if (join.match.test(base.trim())) {
      lines[lines.length - 1] = `${base}${join.separator}${line.replace(LEADING_SMALL, "")}`;
      const joined = lines.join("\n");
      return joined === content ? undefined : joined;
    }
  }
  if (context) {
    // Native joinAfter matches above take precedence. Otherwise replace a
    // trailing plugin context line, including any quota suffix joined to it.
    while (lines.length) {
      const last = lines.at(-1).trim();
      const base = join?.suffix ? last.replace(join.suffix, "") : last;
      if (!context.pattern.test(base)) break;
      lines.pop();
      while (lines.length && (!lines.at(-1).trim() || pattern?.test(lines.at(-1).trim()))) lines.pop();
    }
    if (!lines.length) return;
    lines.push(context.line);
    if (join?.match.test(context.line)) {
      lines[lines.length - 1] += `${join.separator}${line.replace(LEADING_SMALL, "")}`;
      const next = lines.join("\n");
      return next === content ? undefined : next;
    }
  }
  const next = `${lines.join("\n")}\n${line}`;
  return next === content ? undefined : next;
}

const LEADING_SMALL = /^\s*-#\s*/;

/**
 * The `join` argument of applyFooter() for footer.joinAfter / footer.joinSeparator,
 * or undefined when joinAfter is unset or not a valid regex.
 * @param {object} opts  the same display options as footerPattern(), plus joinAfter, joinSeparator
 */
export function footerJoin(opts = {}) {
  if (typeof opts.joinAfter !== "string" || !opts.joinAfter) return;
  let match;
  try {
    match = new RegExp(opts.joinAfter);
  } catch {
    return;
  }
  const separator = typeof opts.joinSeparator === "string" ? opts.joinSeparator : " | ";
  // The footer as joined: the template without its leading "-# ", at the end of the line.
  const template = String(opts.template ?? "-# {items}").replace(LEADING_SMALL, "");
  const whole = footerPattern({ ...opts, template }).source; // ^…$
  const suffix = new RegExp(`${escape(separator)}${whole.slice(1, -1)}$`);
  return { match, separator, suffix };
}

/** A template as a regex: literal text escaped, {name} replaced by vars[name] (unknown names stay literal, as fill() leaves them). */
function toRegex(template, vars, trim = true) {
  const keys = Object.keys(vars);
  const marked = fill(template, Object.fromEntries(keys.map((k, i) => [k, `\u0000${i}\u0000`])));
  return escape(trim ? marked.trim() : marked).replace(/\u0000(\d+)\u0000/g, (_, i) => vars[keys[i]]);
}

export function templatePattern(template, vars) {
  return new RegExp(`^${toRegex(template, vars)}$`);
}

function escape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
