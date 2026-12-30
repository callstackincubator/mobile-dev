import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

const nitroTargets = [{ id: "nitro-app", title: "Nitro app", appId: "com.example.nitro", deviceName: "iPhone Simulator", deviceKind: "simulator", transport: "release", port: 8089, recommended: true }];

test("TraceSift passes the project's framework on and describes a NitroUI app without Metro", async t => {
  const built = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { TraceSiftView } from "./packages/ui/src/components/tracesift-view.tsx";
      import { TraceSiftPanel } from "./packages/ui/src/tracesift-panel.ts";
      export function mount(app) {
        const panel = new TraceSiftPanel(app);
        panel.setAvailable(true);
        panel.show();
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<TraceSiftView panel={panel} />));
        return { panel, flushSync, close() { root.unmount(); panel.dispose(); } };
      }`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, format: "iife", globalName: "TraceSiftNitroTest", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true, runScripts: "outside-only", url: "https://mobile-dev.test/",
  });
  t.after(() => dom.window.close());
  dom.window.eval(built.outputFiles[0].text);

  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  let connected = false;
  const app = {
    getHostCapabilities: () => ({ serverTools: {} }),
    getHostContext: () => ({ theme: "dark" }),
    async callServerTool(input: { name: string; arguments: Record<string, unknown> }) {
      calls.push(input);
      const reply = (structuredContent: unknown) => ({ content: [], structuredContent });
      if (input.name === "mobile_get_tracesift_project") return reply({});
      if (input.name === "mobile_pick_tracesift_project") return reply({ picked: true, path: "/project/nitro" });
      if (input.name === "mobile_tracesift_profiler_setup") return reply({ framework: "nitro", entryImported: false, installed: false, command: "npm install @callstack/tracesift-profiler-nitro@0.8.0", platforms: ["ios"] });
      if (input.name === "mobile_tracesift_list_react_native_targets") return reply(input.arguments.framework === "nitro"
        ? { apiVersion: 1, platform: "nitro", profilerPort: 9001, targets: connected ? nitroTargets : [] }
        : { apiVersion: 1, platform: "rn", metro: "http://127.0.0.1:8081", targets: [] });
      if (input.name === "mobile_tracesift_record_react_native") return reply({ recording: true, note: "The app has not sent samples yet." });
      return reply({ apiVersion: 1, status: "ready" });
    },
  };
  const mounted = dom.window.TraceSiftNitroTest.mount(app);
  t.after(() => mounted.close());
  const settle = async () => {
    for (let index = 0; index < 3; index++) await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    mounted.flushSync(() => undefined);
  };
  const text = () => dom.window.document.querySelector(".tracesift-upload")?.textContent ?? "";
  await settle();

  const lastList = () => calls.filter(call => call.name === "mobile_tracesift_list_react_native_targets").at(-1)?.arguments;
  // Listed as React Native before a project is known, then again once setup detects NitroUI.
  assert.deepEqual({ ...lastList() }, {});
  await mounted.panel.controller.pickRunProject();
  await settle();
  assert.deepEqual({ ...lastList() }, { projectPath: "/project/nitro", framework: "nitro" });
  assert.deepEqual([...dom.window.document.querySelectorAll(".tracesift-rn-badge")].map(badge => badge.textContent), ["NitroUI", "NitroUI", "NitroUI"]);
  assert.match(text(), /No NitroUI app dialled in on profiler port 9001\. Check that the app's entry imports @callstack\/tracesift-profiler-nitro/);
  assert.match(text(), /entry does not import @callstack\/tracesift-profiler-nitro/);
  assert.equal(dom.window.document.querySelector('[aria-label="TraceSift project"]')?.getAttribute("title"), "/project/nitro");
  assert.doesNotMatch(text(), /Metro|React Native|dev dependency|--save-dev/);

  connected = true;
  await mounted.panel.controller.loadReactNativeTargets();
  await settle();
  assert.match(text(), /com\.example\.nitro · profiler port 8089/);
  assert.doesNotMatch(text(), /Metro/);

  await mounted.panel.controller.startReactNativeCapture();
  await settle();
  const record = calls.find(call => call.name === "mobile_tracesift_record_react_native");
  assert.deepEqual({ ...record?.arguments }, { targetId: "nitro-app", projectPath: "/project/nitro", framework: "nitro" });
  assert.equal(mounted.panel.controller.getSnapshot().capture.step, "recording");
  assert.match(dom.window.document.querySelector('.capture-pane [data-slot="alert"]')?.textContent ?? "", /has not sent samples yet/);
  assert.match(text(), /Stop and analyze/);

  await mounted.panel.controller.installRunProfiler();
  await mounted.panel.controller.buildForTarget({ platform: "ios", kind: "simulator", id: "sim-1", name: "iPhone Simulator", note: "booted" });
  for (const name of ["mobile_tracesift_install_profiler", "mobile_tracesift_profile_build"]) {
    assert.equal(calls.find(call => call.name === name)?.arguments.framework, "nitro", name);
  }
});

test("TraceSift badges and records the running app's framework when the project differs", async t => {
  const built = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { TraceSiftView } from "./packages/ui/src/components/tracesift-view.tsx";
      import { TraceSiftPanel } from "./packages/ui/src/tracesift-panel.ts";
      export function mount(app) {
        const panel = new TraceSiftPanel(app);
        panel.setAvailable(true);
        panel.show();
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<TraceSiftView panel={panel} />));
        return { panel, flushSync, close() { root.unmount(); panel.dispose(); } };
      }`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, format: "iife", globalName: "TraceSiftNitroTest", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true, runScripts: "outside-only", url: "https://mobile-dev.test/",
  });
  t.after(() => dom.window.close());
  dom.window.eval(built.outputFiles[0].text);

  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const app = {
    getHostCapabilities: () => ({ serverTools: {} }),
    getHostContext: () => ({ theme: "dark" }),
    async callServerTool(input: { name: string; arguments: Record<string, unknown> }) {
      calls.push(input);
      const reply = (structuredContent: unknown) => ({ content: [], structuredContent });
      if (input.name === "mobile_get_tracesift_project") return reply({ path: "/project/social-app" });
      if (input.name === "mobile_tracesift_profiler_setup") return reply({ framework: "react-native", installed: false, command: "npm install x", platforms: ["ios"] });
      if (input.name === "mobile_tracesift_list_react_native_targets") return reply({ apiVersion: 1, platform: "rn", targets: [{ ...nitroTargets[0], framework: "nitro" }] });
      if (input.name === "mobile_tracesift_record_react_native") return reply({ recording: true });
      return reply({ apiVersion: 1, status: "ready" });
    },
  };
  const mounted = dom.window.TraceSiftNitroTest.mount(app);
  t.after(() => mounted.close());
  const settle = async () => {
    for (let index = 0; index < 3; index++) await new Promise(resolve => dom.window.setTimeout(resolve, 0));
    mounted.flushSync(() => undefined);
  };
  const text = () => dom.window.document.querySelector(".tracesift-upload")?.textContent ?? "";
  await settle();

  await mounted.panel.controller.loadRunProject();
  await mounted.panel.controller.checkRun();
  await mounted.panel.controller.loadReactNativeTargets();
  await settle();
  // Capture intro, project step, then the running-app section.
  assert.deepEqual([...dom.window.document.querySelectorAll(".tracesift-rn-badge")].map(badge => badge.textContent), ["NitroUI", "React Native", "NitroUI"]);
  assert.match(text(), /This app is NitroUI, but the chosen project is React Native/);
  await mounted.panel.controller.startReactNativeCapture();
  assert.equal(calls.find(call => call.name === "mobile_tracesift_record_react_native")?.arguments.framework, "nitro");
});
