"use strict";
/*
 * Runs inside a real VS Code (see test-e2e/run.sh): connects to a real Kofra store, lists its extensions, installs one
 * through VS Code's own installer, and checks VS Code now has it. Writes a JSON report to $KOFRA_E2E_OUT.
 */
const fs = require("node:fs");
const vscode = require("vscode");
const assert = require("node:assert/strict");

exports.run = async function run() {
  const report = { steps: [], ok: false };
  const step = (name, detail) => report.steps.push(detail === undefined ? name : `${name}: ${detail}`);
  try {
    const me = vscode.extensions.getExtension("kofra.kofra");
    assert.ok(me, "the Kofra extension is not loaded");
    await me.activate();
    step("activated", `VS Code ${vscode.version}`);

    const commands = await vscode.commands.getCommands(true);
    for (const c of ["kofra.connect", "kofra.refresh", "kofra.install", "kofra.updateAll", "kofra.search"]) assert.ok(commands.includes(c), `${c} is not registered`);
    step("commands registered");

    const server = process.env.KOFRA_E2E_SERVER;
    await vscode.workspace.getConfiguration("kofra").update("serverUrl", server, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("kofra.refresh");
    step("connected", server);

    // Ask the store the way the extension does, then install the first extension through the extension's own command.
    const gallery = require("../src/gallery.js");
    const list = await gallery.listExtensions({ server, token: process.env.KOFRA_E2E_TOKEN || undefined, vscodeVersion: vscode.version });
    const target = list.find((e) => e.id.toLowerCase() === process.env.KOFRA_E2E_EXTENSION.toLowerCase());
    assert.ok(target, `the store doesn't list ${process.env.KOFRA_E2E_EXTENSION}; it has: ${list.map((e) => e.id).join(", ")}`);
    assert.equal(vscode.extensions.getExtension(target.id), undefined, "already installed before the test");
    step("store lists", `${target.id} ${target.version}`);

    await vscode.commands.executeCommand("kofra.install", target);
    for (let i = 0; i < 40 && !vscode.extensions.getExtension(target.id); i++) await new Promise((r) => setTimeout(r, 250));
    const installed = vscode.extensions.getExtension(target.id);
    assert.ok(installed, "VS Code did not install the extension");
    assert.equal(installed.packageJSON.version, target.version);
    step("installed by VS Code", `${installed.id} ${installed.packageJSON.version}`);
    report.ok = true;
  } catch (err) {
    report.error = String(err && err.stack || err);
    throw err;
  } finally {
    fs.writeFileSync(process.env.KOFRA_E2E_OUT, JSON.stringify(report, null, 2));
  }
};
