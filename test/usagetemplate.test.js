import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin, { publishUsageTemplate } from "../openclaw/index.js";
import { resolvePluginConfig } from "../openclaw/config.js";
import { fillUsageTemplate, writeUsageTemplate } from "../src/usagetemplate.js";

const BASE = {
  schema: "openclaw.usageBar.v1",
  output: {
    sep: "",
    surfaces: {
      discord: [
        { text: "-# 🤖 {model.display_name}" },
        { map: "agentId", cases: { main: " ┃ 🔋 {quota}" } },
      ],
    },
  },
};
const pieces = (t) => t.output.surfaces.discord;
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "qp-usage-"));

test("{quota} is filled in; other placeholders and the input are left alone", () => {
  const out = fillUsageTemplate(BASE, "GPT 91% · $& 5%");
  assert.equal(pieces(out)[0].text, "-# 🤖 {model.display_name}");
  assert.equal(pieces(out)[1].cases.main, " ┃ 🔋 GPT 91% · $& 5%");
  assert.equal(pieces(BASE)[1].cases.main, " ┃ 🔋 {quota}");
});

test("no line: the string with {quota} is empty, separator included", () => {
  assert.equal(pieces(fillUsageTemplate(BASE, ""))[1].cases.main, "");
});

test("the file is written only when something changed", () => {
  const d = dir();
  const files = { base: path.join(d, "base.json"), output: path.join(d, "out", "usage.json") };
  fs.writeFileSync(files.base, JSON.stringify(BASE));
  assert.equal(writeUsageTemplate(files, "GPT 91%"), true);
  assert.equal(writeUsageTemplate(files, "GPT 91%"), false);
  assert.equal(writeUsageTemplate(files, "GPT 90%"), true);
  assert.equal(pieces(JSON.parse(fs.readFileSync(files.output, "utf8")))[1].cases.main, " ┃ 🔋 GPT 90%");
  assert.deepEqual(fs.readdirSync(path.dirname(files.output)), ["usage.json"]);
});

test("config: off without a base; output defaults to the state dir", () => {
  assert.equal(resolvePluginConfig({}, { stateDir: "/s" }).usageTemplate.enabled, false);
  assert.equal(resolvePluginConfig({ usageTemplate: { enabled: true } }, { stateDir: "/s" }).usageTemplate.enabled, false);
  const c = resolvePluginConfig({ usageTemplate: { enabled: true, base: "~/b.json" } }, { stateDir: "/s" }).usageTemplate;
  assert.deepEqual(c, { enabled: true, base: path.join(os.homedir(), "b.json"), output: "/s/quota-presence/usage-footer.json" });
});

test("it renders with the footer's display keys, and a bad base only warns", () => {
  const d = dir();
  const base = path.join(d, "base.json");
  fs.writeFileSync(base, JSON.stringify(BASE));
  const config = resolvePluginConfig({ usageTemplate: { enabled: true, base } }, { stateDir: d });
  let asked;
  const running = { renderWith: (o) => ((asked = o), "GPT 91%") };
  assert.equal(publishUsageTemplate(running, config, { separator: " · ", template: "-# {items}", enabled: false }), true);
  assert.deepEqual(asked, { separator: " · ", template: "{items}", missingTemplate: false, maxLength: 300 });
  fs.writeFileSync(base, "{");
  const warned = [];
  assert.equal(publishUsageTemplate(running, config, {}, { warn: (m) => warned.push(m) }), false);
  assert.equal(warned.length, 1);
  assert.match(fs.readFileSync(config.usageTemplate.output, "utf8"), /GPT 91%/);
});

test("usageTemplate registers no send hook (one would turn the live preview off)", () => {
  const hooks = [];
  plugin.register({
    pluginConfig: { usageTemplate: { enabled: true, base: "/b.json" }, footer: { enabled: false, context: { enabled: true } } },
    registerService() {},
    on: (name) => hooks.push(name),
  });
  assert.deepEqual(hooks, ["agent_end"]);
});
