import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { nodeExecutable } from "../src/node-runtime.ts";

const runtime = fileURLToPath(new URL("../src/node-runtime.ts", import.meta.url));

test("plain Node.js starts its subprocesses with its own binary", () => {
  assert.equal(nodeExecutable(), process.execPath);
});

test("inside Claude's built-in Node.js, starting a subprocess tells the user to turn that setting off", () => {
  // The Electron helper reports an electron version and cannot start itself as Node.js.
  const script = `Object.defineProperty(process.versions, "electron", { value: "39.0.0" });
const { nodeExecutable } = await import(${JSON.stringify(runtime)});
try { nodeExecutable(); } catch (error) { console.log(JSON.stringify({ outcome: error.outcome, message: error.message })); }`;
  const output = execFileSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8" });
  const { outcome, message } = JSON.parse(output) as { outcome: string; message: string };
  assert.equal(outcome, "unsupported_platform");
  assert.match(message, /turn off "Use built-in Node\.js for MCP"/);
  assert.match(message, /Node\.js 22\.19 or later/);
});
