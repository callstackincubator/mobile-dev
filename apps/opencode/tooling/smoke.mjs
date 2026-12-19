import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";

const root = await realpath(await mkdtemp(join(tmpdir(), "mobile-dev-opencode-")));
const project = join(root, "project");
const directories = Object.fromEntries(["CONFIG", "DATA", "CACHE", "STATE"].map(name => [`XDG_${name}_HOME`, join(root, name.toLowerCase())]));
const config = join(directories.XDG_CONFIG_HOME, "opencode");
const password = randomUUID();
const git = process.argv[2] === "--git";
const plugin = git ? process.argv[3] : resolve(process.argv[2] ?? "release/opencode/mobile-dev");
assert.ok(plugin, "Pass a Git package specifier after --git.");
const cli = process.env.OPENCODE_CLI_PATH ?? "opencode";
const env = {
  ...process.env, ...directories, HOME: root, OPENCODE_CONFIG_DIR: config, OPENCODE_DB: ":memory:",
  OPENCODE_SERVER_PASSWORD: password, MOBILE_DEV_TELEMETRY: "off",
};
await Promise.all([mkdir(config, { recursive: true }), mkdir(project)]);
try {
  if (git) {
    execFileSync(cli, ["plugin", "add", plugin], { cwd: project, env, timeout: 90_000, stdio: "inherit" });
  } else {
    await writeFile(join(config, "opencode.json"), JSON.stringify({
      plugins: [{ package: plugin, options: { node: process.execPath } }],
    }));
  }
} catch (error) {
  await rm(root, { recursive: true, force: true });
  throw error;
}
const server = spawn(cli, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
  cwd: project, env, stdio: ["ignore", "pipe", "inherit"],
});
const closed = once(server, "close");
const lines = createInterface({ input: server.stdout });
const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
let browser;
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("OpenCode did not start.")), 20_000);
    server.once("error", reject);
    server.once("exit", code => reject(new Error(`OpenCode exited (${code}).`)));
    lines.on("line", line => {
      const url = /^server listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });
  async function api(path, method = "GET", body) {
    const response = await fetch(new URL(path, base), {
      method, headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(45_000),
    });
    const text = await response.text();
    assert.ok(response.ok, `${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  }
  const query = `?${new URLSearchParams({ "location[directory]": project })}`;
  const { data: first } = await api("/api/session", "POST", { location: { directory: project } });
  await expect.poll(async () => (await api(`/api/plugin${query}`)).data.find(entry => entry.id === "mobile-dev"), {
    timeout: 20_000,
  }).toMatchObject({ features: { server: true, gui: true }, state: { status: "active" } });
  const { data: skills } = await api(`/api/skill${query}`);
  for (const name of ["mobile-dev", "agent-device", "mobile-dev-testing"]) {
    assert.ok(skills.some(skill => skill.name === name), `OpenCode registered ${name}`);
  }
  const open = async sessionID => (await api(`/api/rpc/mobile-dev/open${query}`, "POST", { input: { sessionID } })).output.url;
  const { data: second } = await api("/api/session", "POST", { location: { directory: project } });
  const [firstUrl, secondUrl] = await Promise.all([open(first.id), open(second.id)]);
  assert.equal(await open(first.id), firstUrl, "one runtime is reused within a session");
  assert.notEqual(new URL(firstUrl).origin, new URL(secondUrl).origin, "each session has its own panel server");
  browser = await chromium.launch();
  const page = await browser.newPage();
  const scriptErrors = [];
  page.on("pageerror", error => scriptErrors.push(error.message));
  await page.goto(firstUrl);
  await page.frameLocator("iframe").getByRole("button", { name: "Add device" }).waitFor({ timeout: 20_000 });
  assert.deepEqual(scriptErrors, []);
  await api(`/api/session/${second.id}`, "DELETE");
  await expect.poll(async () => {
    try { return (await fetch(secondUrl, { signal: AbortSignal.timeout(1000) })).status; }
    catch { return "closed"; }
  }).toBe("closed");
  assert.equal((await fetch(firstUrl)).status, 200);
  console.log("OpenCode loaded the plugin, registered its skills, rendered the panel, and cleaned up an isolated session.");
} catch (error) {
  const log = await readFile(join(directories.XDG_DATA_HOME, "opencode/log/opencode.log"), "utf8").catch(() => "");
  if (log) console.error(log.split("\n").slice(-15).join("\n"));
  throw error;
} finally {
  await browser?.close();
  lines.close();
  server.kill("SIGTERM");
  await closed.catch(() => {});
  await rm(root, { recursive: true, force: true });
}
