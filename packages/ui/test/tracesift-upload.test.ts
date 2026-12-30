import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

// Mount the real view and controller: tabs must not strand a live recorder, and
// returning from a reading must land in the library rather than another import.
test("TraceSift Focus separates capture, import and saved profiles through setup and recording", async t => {
  const built = await build({
    stdin: { contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { TraceSiftView } from "./packages/ui/src/components/tracesift-view.tsx";
      import { TraceSiftPanel } from "./packages/ui/src/tracesift-panel.ts";
      export function mount(app) {
        const panel = new TraceSiftPanel(app);
        panel.setAvailable(true); panel.show();
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<TraceSiftView panel={panel} />));
        return { panel, flushSync, close() { root.unmount(); panel.dispose(); } };
      }`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, format: "iife", globalName: "TraceSiftUploadTest", platform: "browser", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, runScripts: "outside-only", url: "https://mobile-dev.test/" });
  t.after(() => dom.window.close());
  dom.window.eval(built.outputFiles[0].text);
  let copied = "", copyFails = false;
  Object.defineProperty(dom.window.navigator, "clipboard", { value: { async writeText(value: string) { if (copyFails) throw new Error("denied"); copied = value; } } });
  let ready = false, installed = false, listFailed = false;
  let versionState = "ok";
  const calls: { name: string; arguments?: unknown }[] = [];
  const profiles = [{ path: "/saved/profile.json.gz", name: "profile.json.gz", recordedAt: "2026-11-25T08:00:00.000Z", sizeBytes: 100, projectName: "expoapp57" }];
  const analysis = { apiVersion: 1, analysisId: "saved", profileType: "cpu", title: "Saved CPU", summary: { totalMs: 0, callCountIsExact: true }, cards: [] };
  const result = (structuredContent: unknown) => ({ content: [], structuredContent });
  const app = {
    getHostCapabilities: () => ({ serverTools: {} }),
    getHostContext: () => ({ theme: "dark", availableDisplayModes: ["inline", "fullscreen"] }),
    async callServerTool(input: { name: string; arguments?: unknown }) {
      calls.push(input);
      switch (input.name) {
        case "mobile_tracesift_recorded_profiles": if (listFailed) throw new Error("private disk error"); return result({ profiles: [...profiles] });
        case "mobile_tracesift_delete_recorded_profile": profiles.length = 0; return result({ deleted: true });
        case "mobile_get_tracesift_project": return result({ path: "/project/expoapp57" });
        case "mobile_tracesift_profiler_setup": return result({ installed, command: "npm install --save-dev @callstack/tracesift-profiler@0.7.0", platforms: ["ios"] });
        case "mobile_tracesift_install_profiler": installed = true; return result({});
        case "mobile_tracesift_capture_state": return result({ apiVersion: 1, recording: false });
        case "mobile_tracesift_list_react_native_targets": return result({ apiVersion: 1, platform: "rn", metro: "http://127.0.0.1:8081", targets: [{ id: "app", title: "Test app", deviceName: "iPhone Simulator", recommended: true, supportsMultipleDebuggers: true }] });
        case "mobile_tracesift_record_react_native": return result({ recording: true });
        case "mobile_tracesift_stop_recording": return result({ path: profiles[0].path, sizeBytes: 100, eventCount: 10 });
        case "mobile_pick_profile_file": return result({ picked: true, path: "/external/react.json" });
        case "mobile_analyze_profile": return result(analysis);
        default: return result(ready ? { apiVersion: 1, status: "ready", versionState } : { apiVersion: 1, status: "setup_required", reason: "missing_cli", message: "Install TraceSift." });
      }
    },
  };
  const mounted = dom.window.TraceSiftUploadTest.mount(app);
  t.after(() => mounted.close());
  const doc = dom.window.document;
  const settle = async () => { await new Promise(resolve => dom.window.setTimeout(resolve, 0)); mounted.flushSync(() => undefined); };
  const tabs = () => [...doc.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const tab = (label: string) => tabs().find(b => b.textContent?.trim() === label)!;
  const button = (text: string) => [...doc.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === text)!;
  const click = (b: HTMLButtonElement) => mounted.flushSync(() => b.click());
  const text = () => doc.querySelector(".tracesift-focus")!.textContent ?? "";
  await settle();
  assert.deepEqual(tabs().map(b => b.textContent?.trim()), ["Capture", "Import", "Profiles"]);
  assert.match(text(), /TraceSift setup/);
  assert.equal(doc.querySelector(".tracesift-inspector"), null);
  const commandButtons = [...doc.querySelectorAll<HTMLButtonElement>(".tracesift-command-copy")];
  assert.equal(commandButtons.length, 3);
  for (const command of commandButtons) {
    click(command); await settle(); await settle();
    assert.equal(copied, command.querySelector("code")!.textContent);
    assert.equal(command.closest(".tracesift-copy-command")!.querySelector('[role="status"]')!.textContent, "Copied");
  }
  copyFails = true;
  click(commandButtons[0]); await settle(); await settle();
  assert.match(commandButtons[0].closest(".tracesift-copy-command")!.textContent!, /Could not copy/);
  click(tab("Profiles")); await settle();
  assert.match(text(), /Your recorded profiles/);
  assert.equal(doc.querySelector<HTMLButtonElement>(".tracesift-profile-open")!.disabled, true, "list is readable before setup, opening still requires readiness");
  const deleteBeforeSetup = doc.querySelector<HTMLButtonElement>('button[aria-label="Delete profile.json.gz"]')!;
  assert.equal(deleteBeforeSetup.disabled, false, "deleting local recordings does not require TraceSift readiness");
  const savedProfile = profiles[0];
  click(deleteBeforeSetup); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(c => c.name === "mobile_tracesift_delete_recorded_profile")?.arguments)), { path: savedProfile.path });
  assert.match(text(), /No saved recordings yet/);
  profiles.push(savedProfile);
  await mounted.panel.controller.loadRecordedProfiles(); await settle();
  assert.equal(doc.querySelector(".tracesift-update-banner"), null);
  ready = true;
  versionState = "update_required";
  await mounted.panel.controller.checkReadiness(); await settle();
  assert.match(doc.querySelector(".tracesift-update-banner")?.textContent ?? "", /NitroUI recording needs TraceSift 0\.8\.0.*Update/);
  versionState = "ok";
  await mounted.panel.controller.checkReadiness(); await settle();
  assert.equal(doc.querySelector(".tracesift-update-banner"), null);
  click(tab("Capture")); await settle();
  assert.doesNotMatch(text(), /Recent profiles|profile.json.gz/);
  assert.deepEqual([...doc.querySelectorAll(".tracesift-rn-badge")].map(badge => badge.textContent), ["React Native"]);
  assert.match(text(), /Install TraceSift profiler/);
  click(doc.querySelector<HTMLButtonElement>('[aria-label="Install TraceSift profiler"]')!); await settle(); await settle();
  assert.doesNotMatch(text(), /Install TraceSift profiler/);
  assert.equal(button("Build & launch").disabled, false);
  click(tab("Import")); await settle();
  assert.match(text(), /Recent profiles/);
  profiles.push(...[1, 2, 3].map(index => ({ ...savedProfile, path: `/saved/older-${index}.json.gz`, name: `older-${index}.json.gz` })));
  await mounted.panel.controller.loadRecordedProfiles(); await settle();
  assert.deepEqual([...doc.querySelectorAll(".tracesift-profile-name")].map(name => name.firstChild?.textContent), ["profile.json.gz", "older-1.json.gz", "older-2.json.gz"]);
  click(button("View all →")); await settle();
  assert.equal(doc.querySelectorAll(".tracesift-profile-open").length, 4);
  profiles.splice(1);
  await mounted.panel.controller.loadRecordedProfiles(); await settle();
  click(tab("Import")); await settle();
  assert.equal(doc.querySelector("#tracesift-profile-type")?.tagName, "SELECT");
  const select = doc.querySelector<HTMLSelectElement>("#tracesift-profile-type")!;
  mounted.flushSync(() => { select.value = "react"; select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  assert.match(text(), /Drop a React components profile/);
  click(doc.querySelector<HTMLButtonElement>(".upload-pane")!); await settle(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(c => c.name === "mobile_analyze_profile")?.arguments)), { path: "/external/react.json", profileType: "react" });
  assert.match(text(), /Saved CPU/);
  click(button("Back to profiles")); await settle();
  assert.match(text(), /Your recorded profiles/);
  assert.equal(doc.querySelector('.tracesift-focus-tabs [aria-selected="true"]')?.textContent, "Profiles");
  click(tab("Import")); await settle();
  assert.equal(doc.querySelector<HTMLSelectElement>("#tracesift-profile-type")!.value, "react", "import type survives opening a profile");
  click(tab("Capture")); await settle();
  assert.equal(doc.querySelector("#tracesift-running-target")?.tagName, "SELECT");
  click(button("Start recording")); await settle();
  assert.match(text(), /Stop and analyze/);
  assert.ok(tabs().every(b => b.disabled || b.getAttribute("aria-disabled") === "true"));
  click(button("Stop and analyze")); await settle(); await settle();
  click(button("Back to profiles")); await settle();
  assert.match(text(), /profile.json.gz/);
  click(doc.querySelector<HTMLButtonElement>('button[aria-label="Delete profile.json.gz"]')!); await settle();
  assert.match(text(), /No saved recordings yet/);
  listFailed = true; await mounted.panel.controller.loadRecordedProfiles(); await settle();
  assert.match(text(), /Saved profiles could not be listed/);
  assert.doesNotMatch(text(), /private disk error/);
  listFailed = false; click(button("Try again")); await settle();
  assert.doesNotMatch(text(), /could not be listed/);
  assert.match(text(), /No saved recordings yet/);
});
