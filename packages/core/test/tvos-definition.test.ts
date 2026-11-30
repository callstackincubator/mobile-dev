import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { Baguette } from "../src/baguette.ts";
import { PNG, UDID } from "../../test-support/fixtures.ts";

test("tvOS simulators use screenshot geometry when Baguette has no chrome identifier", async t => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push(path);
    if (path === "/simulators.json") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ running: [{ udid: UDID, name: "Apple TV 4K (3rd generation)",
        state: "Booted", runtime: "tvOS 27.0" }], available: [] }));
    } else if (path.endsWith("/definition.json")) {
      response.writeHead(404, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ definition_diagnostic: {
        schema: "1", stage: "profile_chrome_identifier", failure: "missing",
      } }));
    } else if (path.endsWith("/screenshot.png")) {
      response.writeHead(200, { "Content-Type": "image/png" });
      response.end(PNG);
    } else response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baguette = new Baguette(`http://127.0.0.1:${address.port}`);
  t.after(() => { baguette.dispose(); server.closeAllConnections(); server.close(); });

  const definition = await baguette.definition(UDID);
  assert.deepEqual(definition.identity, { udid: UDID, name: "Apple TV 4K (3rd generation)", model: "Apple TV 4K (3rd generation)" });
  assert.deepEqual(definition.screen.rect, { width: 1, height: 1 });
  assert.equal(requests.filter(path => path.endsWith("/screenshot.png")).length, 1);
});
