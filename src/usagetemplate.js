// The quota line inside OpenClaw's own /usage footer.
//
// Any message_sending hook turns Discord's live preview off (see footer in
// openclaw/index.js), so this takes the other way in: OpenClaw renders
// messages.usageTemplate under a reply by itself and watches that file. We
// write the file from a base template, with the current line in place of
// {quota}. No hook, so the preview stays on.

import fs from "node:fs";
import { writeStatusFile } from "./statusfile.js";

export const PLACEHOLDER = "{quota}";

/**
 * `template` with {quota} replaced in every string value. With no line (nothing
 * fetched yet, or everything stale) a string that has {quota} becomes "", so a
 * separator written next to it goes away too.
 */
export function fillUsageTemplate(template, line) {
  if (typeof template === "string") {
    if (!template.includes(PLACEHOLDER)) return template;
    return line ? template.replaceAll(PLACEHOLDER, () => line) : "";
  }
  if (Array.isArray(template)) return template.map((v) => fillUsageTemplate(v, line));
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, fillUsageTemplate(v, line)]));
  }
  return template;
}

/**
 * Write `output` from `base` with the line filled in. Leaves the file alone
 * when nothing changed, so OpenClaw's watcher is not woken for nothing.
 * @returns {boolean} whether the file was written
 */
export function writeUsageTemplate({ base, output }, line) {
  const next = fillUsageTemplate(JSON.parse(fs.readFileSync(base, "utf8")), line);
  if (`${JSON.stringify(next, null, 2)}\n` === read(output)) return false;
  writeStatusFile(output, next);
  return true;
}

function read(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
