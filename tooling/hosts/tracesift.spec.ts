import { expect, test } from "./fixtures.ts";
import type { Theme } from "./profiles.ts";

const task = {
  id: "task-0", taskIndex: 0, startMs: 5500, durationMs: 1057, boundaries: "tasks",
  headline: "List rendering blocked the JavaScript thread", pathline: "LongListScreen.tsx:29", shapeline: "Most time stayed in one app boundary", percentOfProfile: 12,
  boundaryFrames: [{ name: "LongListScreen", location: "src/LongListScreen.tsx:29", nodeId: "b1", totalMs: 925, selfMs: 925, invocations: 1, longestCallMs: 925, shapeText: "1 call · 925 ms", culprits: [], inside: [] }],
  boundaryTailCount: 4, boundaryTailMs: 18, outsideBoundariesMs: 114,
  culprits: [], tree: {}, timeline: {}, subtreeFunctionCount: 1, confidence: "ok",
};
const cpu = { apiVersion: 1, analysisId: "list-scroll", profileType: "cpu", title: "List scroll", summary: { totalMs: 8640, callCountIsExact: true, taskCount: 3 }, cards: [task, { ...task, id: "task-1", taskIndex: 1, startMs: 2760, durationMs: 184, pathline: "ComputeScreen.tsx:9", boundaryFrames: [{ ...task.boundaryFrames[0], name: "ComputeScreen", location: "src/ComputeScreen.tsx:9", totalMs: 184, selfMs: 184 }], boundaryTailCount: 0, boundaryTailMs: 0, outsideBoundariesMs: 0 }] };

for (const theme of ["light", "dark"] as Theme[]) {
  test(`TraceSift Focus ${theme}`, { tag: "@visual" }, async ({ openView, server, pageErrors, page }) => {
    const callTool = server.client.callTool.bind(server.client);
    let ready = false;
    let profiles = [{ path: "/saved/profile-2026-12-29.json.gz", name: "profile-2026-12-29.json.gz", projectName: "social-app", recordedAt: "2026-12-29T09:31:00.000Z", sizeBytes: 123000 }];
    server.client.callTool = async (request, ...options) => {
      const answer = (structuredContent: Record<string, unknown>) => ({ content: [], structuredContent });
      switch (request.name) {
        case "mobile_tracesift_status": return answer(ready ? { apiVersion: 1, status: "ready" } : { apiVersion: 1, status: "setup_required", reason: "missing_cli", message: "Install TraceSift." });
        case "mobile_get_tracesift_project": return answer({ path: "/project/social-app" });
        case "mobile_tracesift_install_profiler": return answer({});
        case "mobile_tracesift_profiler_setup": return answer({ installed: ready, command: "npm install --save-dev @callstack/tracesift-profiler@0.7.0", platforms: ["ios", "android"] });
        case "mobile_tracesift_profile_devices": return answer({ devices: [{ kind: "simulator", id: "sim-1", name: "iPhone 17 Pro", note: "booted" }] });
        case "mobile_tracesift_capture_state": return answer({ apiVersion: 1, recording: false });
        case "mobile_tracesift_list_react_native_targets": return answer({ apiVersion: 1, platform: "rn", metro: "", targets: [{ id: "app", title: "social-app", appId: "com.example.social", deviceName: "iPhone 17 Pro", deviceKind: "simulator", transport: "release", port: 8089, recommended: true, supportsMultipleDebuggers: false }] });
        case "mobile_tracesift_recorded_profiles": return answer({ profiles });
        case "mobile_tracesift_delete_recorded_profile": profiles = []; return answer({ deleted: true });
        case "mobile_analyze_profile": return answer(cpu);
        default: return callTool(request, ...options);
      }
    };
    const { view } = await openView("mobile_open_workspace", { theme });
    await view.locator("#tool-select").click();
    await view.getByRole("option", { name: "TraceSift", exact: true }).click();
    await expect(view.locator(".tracesift-command-copy")).toHaveCount(3);
    await expect(view.locator(".tracesift-rn-badge")).toHaveCount(1);
    await expect(view.getByRole("button", { name: "Build & launch", exact: true })).toHaveCSS("background-color", "rgb(21, 128, 61)");
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-setup-${theme}.png`);
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-setup-narrow-${theme}.png`);
    await page.setViewportSize({ width: 1280, height: 800 });
    ready = true;
    await view.getByRole("button", { name: "Check again", exact: true }).click();
    await expect(view.getByRole("heading", { name: "TraceSift setup" })).toHaveCount(0);
    await view.getByRole("button", { name: "Install TraceSift profiler", exact: true }).click();
    await expect(view.getByRole("button", { name: "Start recording", exact: true })).toBeEnabled();
    await expect(view.getByRole("button", { name: "TraceSift project" })).toContainText("social-app");
    await expect(view.getByRole("button", { name: "Build & launch", exact: true })).toHaveCSS("background-color", "rgb(21, 128, 61)");
    await expect(view.getByText("Recent profiles", { exact: true })).toHaveCount(0);
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-capture-${theme}.png`);
    await view.getByRole("tab", { name: "Import", exact: true }).click();
    await expect(view.getByRole("heading", { name: "Import a profile" })).toBeVisible();
    await expect(view.locator(".tracesift-profile-open")).toContainText("profile-2026-12-29.json.gz");
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-import-${theme}.png`);
    await view.getByRole("tab", { name: "Profiles", exact: true }).click();
    await expect(view.getByRole("heading", { name: "Profiles", exact: true })).toBeVisible();
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-profiles-${theme}.png`);
    await view.locator(".tracesift-profile-open").click();
    await expect(view.getByRole("heading", { name: "List scroll", exact: true })).toBeVisible();
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-analysis-${theme}.png`);
    // A compact host must reflow the same views rather than crop the profile list or findings.
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-analysis-narrow-${theme}.png`);
    await view.getByRole("button", { name: "Back to profiles" }).click();
    await expect.soft(view.locator("body")).toHaveScreenshot(`tracesift-profiles-narrow-${theme}.png`);
    await view.getByRole("button", { name: "Delete profile-2026-12-29.json.gz" }).click();
    await expect(view.getByText("No saved recordings yet.", { exact: false })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
}
