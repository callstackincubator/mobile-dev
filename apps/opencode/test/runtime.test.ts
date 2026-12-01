import assert from "node:assert/strict";
import { test } from "node:test";
import { panelUrl } from "../src/rpc.ts";
import { toolResult } from "../src/runtime.ts";

test("the Desktop adapter only accepts Mobile Dev loopback page URLs", () => {
  const token = "a".repeat(32);
  const url = `http://127.0.0.1:9000/${token}/?tool=mobile_open_simulator`;
  assert.equal(panelUrl(url), url);
  assert.equal(panelUrl(`https://example.com:9000/${token}/`), undefined);
  assert.equal(panelUrl(`http://user:password@127.0.0.1:9000/${token}/`), undefined);
  assert.equal(panelUrl(`http://127.0.0.1:9000/${token}/mcp`), undefined);
});

test("the agent receives structured data and images without the panel credential", () => {
  const result = toolResult({
    content: [
      { type: "text", text: "Open the private browser link." },
      { type: "text", text: "Selected device." },
      { type: "image", data: "YQ==", mimeType: "image/png" },
    ],
    structuredContent: {
      deviceId: "test-device",
      browserPanel: { url: "private", instructions: "Open the private browser link." },
    },
  }, "Open the private browser link.");
  assert.deepEqual(result, {
    content: [
      { type: "text", text: "Selected device." },
      { type: "file", uri: "data:image/png;base64,YQ==", mime: "image/png" },
    ],
    output: { deviceId: "test-device" },
  });
});
