import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerTestingTools } from "../src/testing-tools.ts";
import { TestingProjectChoices } from "../src/testing-projects.ts";
import { TestingDevices } from "../src/testing-device.ts";
import { MatrixRegistry } from "../src/testing-matrix.ts";
import { studioWorkspacePath, writeTestFile, writeTestTarget } from "../src/testing-projects.ts";
import type { DeviceOps } from "../src/testing-prepare.ts";

const ops: DeviceOps = {
  async isBooted() { return true; }, async boot(_p, id) { return id; }, async hasApp() { return false; },
  async copyApp() {}, async launch() {},
};

async function bundledProject(relativePath: string, target: Parameters<typeof writeTestTarget>[2]) {
  const state = await mkdtemp(join(tmpdir(), "tvos-pinned-"));
  process.env.MOBILE_DEV_TESTING_DIRECTORY = join(state, "studio");
  const root = studioWorkspacePath();
  await writeTestFile(root, relativePath, 'test("x", async () => {});\n');
  await writeTestTarget(root, relativePath, target);
  const server = new McpServer({ name: "t", version: "1" });
  registerTestingTools(server, new TestingProjectChoices(join(state, "choices")), new TestingDevices(), undefined, {
    ops, registry: new MatrixRegistry(), run: async () => ({ status: "passed", exitCode: 0, steps: [] }),
  });
  const client = new Client({ name: "c", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { root, client };
}

const previousDirectory = process.env.MOBILE_DEV_TESTING_DIRECTORY;
after(() => {
  if (previousDirectory === undefined) delete process.env.MOBILE_DEV_TESTING_DIRECTORY;
  else process.env.MOBILE_DEV_TESTING_DIRECTORY = previousDirectory;
});

async function matrix(client: Client, root: string, relativePath: string, devices: Record<string, unknown>[]) {
  return client.callTool({ name: "mobile_testing_run_matrix", arguments: { projectPath: root, relativePath, untilSource: 'test("x", async () => {});\n', apps: {}, devices } });
}

test("a bundled test pinned to Apple TV refuses an iPhone lane before anything boots", async () => {
  const { root, client } = await bundledProject("tests/tv.e2e.ts", { platform: "ios", appleOs: "tvos", bundleId: "org.tv.app" });
  const result = await matrix(client, root, "tests/tv.e2e.ts", [{ deviceId: "PHONE", platform: "ios", name: "iPhone 17" }]);
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /targets Apple TV, so iPhone 17 \(iPhone or iPad\) cannot run it/);
});

test("a bundled test pinned to an iPhone app refuses an Apple TV lane", async () => {
  const { root, client } = await bundledProject("tests/phone.e2e.ts", { platform: "ios", bundleId: "org.phone.app" });
  const result = await matrix(client, root, "tests/phone.e2e.ts", [{ deviceId: "TV", platform: "ios", appleOs: "tvos", name: "Apple TV 4K" }]);
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /targets iPhone and iPad, so Apple TV 4K \(Apple TV\) cannot run it/);
});

test("a test pinned to both OS apps does not refuse either lane for a missing app", async () => {
  const { root, client } = await bundledProject("tests/both.e2e.ts", { platform: "ios", bundleId: "org.phone.app" });
  await writeTestTarget(root, "tests/both.e2e.ts", { platform: "ios", appleOs: "tvos", bundleId: "org.tv.app" }, "add");
  const result = await matrix(client, root, "tests/both.e2e.ts", [{ deviceId: "TV", platform: "ios", appleOs: "tvos", name: "Apple TV 4K" }]);
  assert.doesNotMatch(JSON.stringify(result.content), /cannot run it|has no Apple TV/);
});
