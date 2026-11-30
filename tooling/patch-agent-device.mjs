#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// agent-device 0.21.x brings its own runner app to the foreground before every command that names
// no app, remote presses included. On tvOS that sends each press to the blank runner instead of
// the focused app. Remote presses go to whatever is frontmost, so a press without an app must
// skip that step. So must `alert get`, which the panel runs to start the runner without a press. Runs after `npm run vendor:agent-device`; safe to run twice.
const file = resolve("packages/runtimes/agent-device/node_modules/agent-device/dist/apple/runner/AgentDeviceRunner/AgentDeviceRunnerUITests/RunnerTests+CommandDispatch.swift");
const anchor = "    var activeApp = mainOwned.app ?? app\n";
const guard = "    if requestedBundleId == nil, (command.command == .remotePress || (command.command == .alert && (command.action ?? \"get\").lowercased() == \"get\")) {\n      // mobile-dev patch: a remote press (and the read-only alert lookup that warms the runner) must not bring the runner host app to the front.\n      return .context(ActiveCommandContext(app: mainOwned.app ?? app))\n    }\n\n";
const unscoped = "    if requestedBundleId == nil, command.command == .remotePress || (command.command == .alert && (command.action ?? \"get\").lowercased() == \"get\") {\n      // mobile-dev patch: a remote press (and the read-only alert lookup that warms the runner) must not bring the runner host app to the front.\n      return .context(ActiveCommandContext(app: mainOwned.app ?? app))\n    }\n\n";
// Earlier revision of the guard, covering remote presses only; upgraded in place.
const previous = "    if requestedBundleId == nil, command.command == .remotePress {\n      // mobile-dev patch: a remote press must reach the frontmost tvOS app, not the runner host app.\n      return .context(ActiveCommandContext(app: mainOwned.app ?? app))\n    }\n\n";

const source = await readFile(file, "utf8");
if (source.includes(guard)) process.exit(0);
if (source.includes(unscoped)) { await writeFile(file, source.replace(unscoped, guard)); process.exit(0); }
if (source.includes(previous)) { await writeFile(file, source.replace(previous, guard)); process.exit(0); }
if (source.split(anchor).length !== 2) throw new Error("agent-device runner changed; update tooling/patch-agent-device.mjs for the new pin.");
await writeFile(file, source.replace(anchor, guard + anchor));
