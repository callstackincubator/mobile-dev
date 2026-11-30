import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { TVOS_RECORDING_NOTICE } from "@mobile-dev/shared/apple-os.ts";

/** Mounts the real Testing view with a project and target, mirroring `runtime` on a booted simulator. */
async function mountWith(runtime: string, t: test.TestContext) {
  const built = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { TestingPanel } from "./packages/ui/src/testing-panel.ts";
      import { TestingView } from "./packages/ui/src/components/testing-view.tsx";
      export function mount(scenario) {
        const host = { async callServerTool() { return { content: [], structuredContent: {} }; }, getHostCapabilities() { return undefined; } };
        const state = { device: scenario.device, apps: [], foregroundApp: { bundleId: "com.example.app", pid: 1 }, ready: true };
        const deviceApps = { subscribe: () => () => undefined, getSnapshot: () => state };
        const panel = new TestingPanel(host, deviceApps, { heartbeatMs: 1e9 });
        panel.update({ projectPath: "/proj", available: true, open: true, runtimeMode: "project", targets: [{ name: "app", platform: "ios", bundleId: "com.example.app" }], targetName: "app" });
        const errors = [];
        const root = createRoot(document.getElementById("root"), { onUncaughtError: e => errors.push(String(e)), onCaughtError: e => errors.push(String(e)) });
        flushSync(() => root.render(<TestingView panel={panel} deviceApps={deviceApps} />));
        return { errors, close: () => { root.unmount(); panel.dispose?.(); } };
      }`, resolveDir: process.cwd().replace(/packages\/ui$/, ""), loader: "tsx" },
    bundle: true, write: false, format: "iife", globalName: "RenderTvos", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, runScripts: "outside-only", url: "https://mobile-dev.test/" });
  const window = dom.window;
  window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  window.eval(built.outputFiles[0].text);
  const mounted = window.RenderTvos.mount({ device: { udid: "u", name: "Device", state: "Booted", runtime } });
  t.after(() => { mounted.close(); window.close(); });
  await new Promise(resolve => window.setTimeout(resolve, 25));
  return { window, errors: mounted.errors as string[] };
}

test("a booted Apple TV shows the remote-steps notice and a disabled Record", async t => {
  const { window, errors } = await mountWith("tvOS 27.0", t);
  assert.equal(errors.length, 0, errors.join("\n"));
  assert.match(window.document.querySelector("[data-testing-blocker]")?.textContent ?? "", new RegExp(TVOS_RECORDING_NOTICE.slice(0, 40).replace(/[()]/g, ".")));
  assert.equal((window.document.querySelector("[data-testing-record]") as HTMLButtonElement | null)?.disabled ?? true, true);
});

test("a booted iPhone simulator does not show the tvOS notice", async t => {
  const { window } = await mountWith("iOS 26.0", t);
  assert.ok(!(window.document.body.textContent ?? "").includes("tvOS recording needs remote steps"));
});
