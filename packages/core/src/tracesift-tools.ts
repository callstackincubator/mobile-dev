import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorMessage } from "@mobile-dev/shared/protocol.ts";
import { TRACESIFT_URI, traceSiftAnalysisSchema, traceSiftCaptureSchema, traceSiftCaptureUrlSchema, traceSiftFrameworkSchema, traceSiftHandoffSchema, traceSiftMetroUrlSchema, traceSiftProfileInputSchema, traceSiftReactCardSchema, traceSiftRnTargetsSchema, traceSiftSetupActionResultSchema, traceSiftSetupReasonSchema, traceSiftTaskCardSchema, traceSiftVersionFields, type TraceSiftFramework } from "@mobile-dev/shared/tracesift.ts";
import { TRACESIFT_MIN_VERSION, TRACESIFT_VERSION, traceSiftVersionState } from "@mobile-dev/shared/tracesift-version.ts";
import { gzip as gzipCallback } from "node:zlib";
import { randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";
import { promisify } from "node:util";
import { TRACE_SIFT_PAYLOAD_GZIP_MIN_BYTES, TRACE_SIFT_PAYLOAD_MAX_BYTES, traceSiftExploreEnvelopeSchema, TRACE_SIFT_PAYLOAD_TOO_LARGE, traceSiftPayloadTooDeep } from "@mobile-dev/shared/tracesift-explore.ts";
import { captureServerError, recordTraceSiftOperation, recordTraceSiftPayload, recordTraceSiftUpdate } from "./telemetry.ts";
import type { TraceSiftClient } from "./tracesift-client.ts";
import { TraceSiftError } from "./tracesift-client.ts";
import { pickProfileFile, pickProjectFolder } from "./profile-picker.ts";

// Async so compressing a large tree does not stall other tool calls.
const gzip = promisify(gzipCallback);
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
// Analysis replaces the latest-input reference; remember replaces the host-view reference.
const persist = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
// Service-backed reads can start a local background process; Explore also opens a browser.
const localService = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
// These fixed setup commands modify global/local TraceSift state and may contact npm.
const setupMutation = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const visibility: ("app" | "model")[] = ["app", "model"];
const frameworkInput = z.enum(["auto", ...traceSiftFrameworkSchema.options]).default("auto")
  .describe("Which framework the app uses. auto detects it from projectPath, and is react-native without one.");
const frameworkName = (framework: TraceSiftFramework) => framework === "nitro" ? "NitroUI" : "React Native";
/** The port a NitroUI app's profiler dials when the CLI does not report one. */
const NITRO_PROFILER_PORT = 8089;
const analysisOutput = {
  apiVersion: z.literal(1), analysisId: z.string(), profileType: z.enum(["cpu", "react"]), title: z.string(),
  summary: z.record(z.string(), z.unknown()), cards: z.array(z.union([traceSiftTaskCardSchema, traceSiftReactCardSchema])),
};

function failure(error: unknown, operation: "ready" | "install" | "init" | "analyze" | "remember" | "restore" | "handoff" | "task" | "payload" | "pick" | "project" | "record" | "profile", startedAt: number, signal: AbortSignal, framework?: TraceSiftFramework): CallToolResult {
  recordTraceSiftOperation(operation, "failed", performance.now() - startedAt, framework);
  captureServerError(error, `tracesift.${operation}`, { signal });
  return { isError: true, content: [{ type: "text", text: errorMessage(error) }] };
}

export function registerTraceSiftTools(server: McpServer, client: TraceSiftClient) {
  type Build = { id: string; projectPath: string; status: "running" | "completed" | "failed"; log?: string; error?: string };
  let build: Build | undefined;
  // Without a project there is nothing to detect, so auto keeps the React Native behavior.
  const resolveFramework = async (framework: TraceSiftFramework | "auto", projectPath?: string): Promise<TraceSiftFramework> =>
    framework !== "auto" ? framework : projectPath ? client.detectFramework(projectPath) : "react-native";
  registerAppTool(server, "mobile_tracesift_status", {
    title: "Check TraceSift readiness",
    description: "Check whether TraceSift is installed, initialized, compatible, and ready for profile analysis. Reuses a compatible local service or starts `tracesift start --no-open`. Call this before asking the user to capture or choose a profile when no profile path has been provided yet. Setup requirements are returned as a normal structured status with the exact next step.",
    inputSchema: {},
    outputSchema: {
      apiVersion: z.literal(1), status: z.enum(["ready", "setup_required"]),
      reason: traceSiftSetupReasonSchema.optional(), message: z.string().optional(), ...traceSiftVersionFields,
    },
    annotations: localService,
    _meta: { ui: { visibility } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    // Read after the service check, so a service that just started reports its own version.
    const versions = async (reason?: string) => {
      const { commandFound: _found, ...found } = await client.versionInfo();
      const versionState = traceSiftVersionState(found.installedVersion, found.latestVersion, reason);
      const update = versionState === "update_available" || versionState === "update_required";
      if (update) recordTraceSiftUpdate(versionState);
      return {
        fields: { ...found, versionState, minimumVersion: TRACESIFT_MIN_VERSION },
        hint: update ? ` TraceSift ${found.installedVersion} is installed; ${versionState === "update_required" ? `NitroUI needs ${TRACESIFT_MIN_VERSION} or newer` : `${found.targetVersion} is available`}. Ask the user to press Update in the TraceSift panel.` : "",
      };
    };
    try {
      await client.readyService(context.signal);
      recordTraceSiftOperation("ready", "success", performance.now() - startedAt);
      const { fields, hint } = await versions();
      return {
        content: [{ type: "text", text: `TraceSift is installed, initialized, and ready for profile analysis.${hint}` }],
        structuredContent: { apiVersion: 1 as const, status: "ready" as const, ...fields },
      };
    } catch (error) {
      if (error instanceof TraceSiftError && (error.kind === "setup" || error.kind === "version" || error.kind === "startup")) {
        recordTraceSiftOperation("ready", "failed", performance.now() - startedAt);
        const reason = error.setupReason ?? (error.kind === "version" ? "unsupported" : "startup_failed");
        const { fields, hint } = await versions(reason);
        return {
          content: [{ type: "text", text: `${error.message}${hint}` }],
          structuredContent: { apiVersion: 1 as const, status: "setup_required" as const, reason, message: error.message, ...fields },
        };
      }
      return failure(error, "ready", startedAt, context.signal);
    }
  });

  registerAppTool(server, "mobile_install_tracesift_cli", {
    title: "Install or update the TraceSift CLI",
    description: `Install or update the TraceSift CLI with \`npm install -g @callstack/tracesift@<version>\` (at least ${TRACESIFT_VERSION}, else the registry's latest), run \`tracesift init\`, and restart the service Mobile Dev started. Installs nothing when TRACE_SIFT_COMMAND is set. App-only: called after the user presses Install or Update in the TraceSift panel. Modifies the global npm installation and may access the npm registry.`,
    inputSchema: {}, outputSchema: traceSiftSetupActionResultSchema.shape,
    annotations: setupMutation,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    let state = "ok";
    try {
      const before = await client.versionInfo();
      state = traceSiftVersionState(before.installedVersion, before.latestVersion, before.commandFound ? undefined : "missing_cli");
      const { version } = await client.installCli(context.signal);
      recordTraceSiftOperation("install", "success", performance.now() - startedAt);
      recordTraceSiftUpdate(state, "success");
      const structuredContent = { apiVersion: 1 as const, action: "install" as const, completed: true as const, message: `TraceSift ${version} installed and initialized. Checking readiness…` };
      return { content: [{ type: "text", text: structuredContent.message }], structuredContent };
    } catch (error) {
      recordTraceSiftUpdate(state, "failure");
      return failure(error, "install", startedAt, context.signal);
    }
  });

  registerAppTool(server, "mobile_initialize_tracesift", {
    title: "Initialize TraceSift",
    description: "Initialize or replace the local TraceSift app with the fixed command `tracesift init`. App-only: called after the user presses Initialize in the TraceSift setup panel. Modifies the user's local TraceSift installation and may download the matching app release.",
    inputSchema: {}, outputSchema: traceSiftSetupActionResultSchema.shape,
    annotations: setupMutation,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      await client.initialize(context.signal);
      recordTraceSiftOperation("init", "success", performance.now() - startedAt);
      const structuredContent = { apiVersion: 1 as const, action: "init" as const, completed: true as const, message: "TraceSift initialized. Checking readiness…" };
      return { content: [{ type: "text", text: structuredContent.message }], structuredContent };
    } catch (error) { return failure(error, "init", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_analyze_profile", {
    title: "Analyze a CPU or React profile with TraceSift",
    description: "Upload a local CPU profile or React DevTools profiling export to the local TraceSift service and render its measured findings as inline cards, each dividing its task between the features it entered, with an Explore view for the call tree and timeline. Use when the user provides a profile path and asks to investigate performance or find a root cause. Set profileType only when the format is known; auto detects supported JSON formats. May start the local TraceSift service, saves analysis files, and replaces the latest analysis reference for this profile input. After rendering, wait for the user to choose Investigate before changing code.",
    inputSchema: traceSiftProfileInputSchema.shape,
    outputSchema: analysisOutput, annotations: persist,
    _meta: { ui: { resourceUri: TRACESIFT_URI, visibility } },
  }, async ({ path, profileType }, context) => {
    const startedAt = performance.now();
    try {
      const analysis = await client.analyze(path, profileType, context.signal,
        (outcome, duration) => recordTraceSiftOperation("ready", outcome, duration));
      recordTraceSiftOperation("analyze", "success", performance.now() - startedAt);
      // Name each card with its ID so the agent can fetch a card's handoff where the card cannot.
      const kind = analysis.profileType === "cpu" ? "task" : "React commit";
      const cards = analysis.cards.map((card, index) => `#${index + 1} (card ${card.id}, ${Math.round(card.durationMs)} ms): ${card.headline}`).join("; ");
      return { content: [{ type: "text", text: `TraceSift found ${analysis.cards.length} ${kind} cards in analysis ${analysis.analysisId}: ${cards}. Show the inline cards and wait for the user to choose Investigate.` }], structuredContent: analysis };
    } catch (error) { return failure(error, "analyze", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_pick_profile_file", {
    title: "Choose a profile file to analyze",
    description: "Open the host's file dialog so the TraceSift panel can choose a local CPU or React profile, and return the chosen path. A panel frame only sees a browser file, which carries no path, so this is how its upload pane reaches `mobile_analyze_profile`. Opens a window and waits for a person; pressing Cancel returns picked false.",
    inputSchema: {},
    outputSchema: { picked: z.boolean(), path: z.string().optional() }, annotations: localService,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const chosen = await pickProfileFile();
      recordTraceSiftOperation("pick", "success", performance.now() - startedAt);
      return {
        content: [{ type: "text", text: chosen.picked ? "A profile file was chosen." : "No profile file was chosen." }],
        structuredContent: chosen.picked ? { picked: true, path: chosen.path } : { picked: false },
      };
    } catch (error) { return failure(error, "pick", startedAt, context.signal); }
  });

  // Recording a running app. The web and React Native routes differ in who may
  // drive them, and the difference is the point.
  //
  // Web takes four verbs and is app-only: the recording has to begin after the
  // person has signed in or navigated, the browser outlives the trace so
  // several recordings can come from one sign-in, and a model that started a
  // browser nobody is sitting at would record an empty page.
  //
  // React Native is model-callable, because none of that holds. Nothing is
  // launched, no window opens, and the app is already running in a simulator,
  // emulator or device — so an agent can list, start and stop a recording on
  // its own without control ever leaving the harness.
  registerAppTool(server, "mobile_tracesift_capture_state", {
    title: "Read where a TraceSift recording stands",
    description: "Return whether a recording is running and which app or browser it is attached to, whether a TraceSift-launched Chrome is open, and the trace the last recording wrote. Reads the recorder's own state files and starts nothing, so a reopened panel finds a recording that is still going.",
    inputSchema: {},
    outputSchema: traceSiftCaptureSchema.shape, annotations: read,
    _meta: { ui: { visibility } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const state = await client.captureState();
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: state.recording ? "A TraceSift recording is running." : "No TraceSift recording is running." }], structuredContent: state };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_launch_browser", {
    title: "Open a web app in a Chrome TraceSift can record",
    description: "Launch Chrome against a throwaway profile with the DevTools Protocol enabled and open the given http or https address, leaving it running. Sign in or navigate there by hand, then start the recording so the trace covers the state you reached. Opens a window on this machine.",
    inputSchema: { url: traceSiftCaptureUrlSchema },
    outputSchema: traceSiftCaptureSchema.shape, annotations: localService,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ url }, context) => {
    const startedAt = performance.now();
    try {
      const state = await client.launchBrowser(url, context.signal);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "Chrome is open and ready to record." }], structuredContent: state };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_start_recording", {
    title: "Start recording the open browser",
    description: "Begin a Chrome performance trace of whatever the TraceSift-launched browser is already showing, without navigating it. The trace is written as a local file rather than streamed into the running TraceSift, so the panel can analyze it by path. Only one recording runs at a time.",
    inputSchema: {},
    outputSchema: { recording: z.literal(true) }, annotations: localService,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      await client.startRecording(context.signal);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "Recording." }], structuredContent: { recording: true as const } };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_stop_recording", {
    title: "Stop recording and keep the trace",
    description: "End the running recording, wait for the trace to be written, and return the file it wrote. Stops whichever recording is running, React Native, NitroUI or Chrome. Pass the returned path to mobile_analyze_profile to read it. A launched browser stays open, so another recording can follow from the same signed-in session.",
    inputSchema: {},
    outputSchema: { path: z.string(), sizeBytes: z.number(), eventCount: z.number() }, annotations: persist,
    _meta: { ui: { visibility } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const capture = await client.stopRecording(context.signal);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: `Recorded ${capture.eventCount.toLocaleString()} events.` }], structuredContent: capture };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_recorded_profiles", {
    title: "List locally recorded TraceSift profiles",
    description: "List saved profiles from the local mobile-dev/tracesift folder for reopening in the panel.",
    inputSchema: {},
    outputSchema: { profiles: z.array(z.object({ path: z.string(), name: z.string(), recordedAt: z.string(), sizeBytes: z.number(), projectName: z.string().optional() })) },
    annotations: read,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const profiles = await client.listRecordedProfiles();
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: `${profiles.length} recorded profiles available.` }], structuredContent: { profiles } };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_delete_recorded_profile", {
    title: "Delete a saved TraceSift profile",
    description: "Delete one profile saved by Mobile Dev from the local TraceSift recordings folder. App-only: called from the upload panel's delete button.",
    inputSchema: { path: z.string() }, outputSchema: { deleted: z.literal(true) }, annotations: persist,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ path }, context) => {
    const startedAt = performance.now();
    try {
      await client.deleteRecordedProfile(path);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "Saved profile deleted." }], structuredContent: { deleted: true as const } };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_close_browser", {
    title: "Close the browser TraceSift launched",
    description: "Quit the Chrome opened for recording and delete the throwaway profile it used. Refuses while a recording is still running. Traces already written are left alone.",
    inputSchema: {},
    outputSchema: { closed: z.literal(true) }, annotations: persist,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      await client.closeBrowser(context.signal);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "The browser is closed." }], structuredContent: { closed: true as const } };
    } catch (error) { return failure(error, "record", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_list_react_native_targets", {
    title: "List the React Native or NitroUI apps TraceSift could record",
    description: `Return the React Native or NitroUI apps that can be recorded, each with the id that names it and which one would be recorded by default. Use before recording to confirm an app is reachable, or to pick between several. Starts nothing. Pass projectPath so a NitroUI project is detected. For React Native, finds a debug build through Metro's inspector, which needs Metro running, and a release or profiling build through the @callstack/tracesift-profiler package it carries, which needs no Metro. NitroUI has no Metro: its release builds connect to the profiler on port ${NITRO_PROFILER_PORT} through @callstack/tracesift-profiler-nitro.`,
    inputSchema: { framework: frameworkInput, metro: traceSiftMetroUrlSchema.optional(), projectPath: z.string().min(1).max(4096).optional() },
    outputSchema: traceSiftRnTargetsSchema.shape, annotations: read,
    _meta: { ui: { visibility } },
  }, async ({ framework: requested, metro, projectPath }, context) => {
    const startedAt = performance.now();
    let framework: TraceSiftFramework | undefined;
    try {
      framework = await resolveFramework(requested, projectPath);
      const targets = await client.reactNativeTargets(metro, context.signal, { framework, projectPath });
      recordTraceSiftOperation("record", "success", performance.now() - startedAt, framework);
      const name = frameworkName(framework);
      const none = framework === "nitro"
        ? `No NitroUI app is reachable: no release build dialled in on port ${targets.profilerPort ?? NITRO_PROFILER_PORT}. Check that the app's entry imports @callstack/tracesift-profiler-nitro.`
        : `No React Native app is reachable: none connected to Metro${targets.metro ? ` on ${targets.metro}` : ""}, and no release build dialled in.${requested === "auto" && !projectPath ? " For a NitroUI app, pass its projectPath or set framework to nitro." : ""}`;
      const text = targets.targets.length
        ? `${targets.targets.length} ${name} app(s) can be recorded: ${targets.targets.map(target => `${target.title}${target.transport === "release" ? " (release build)" : ""}${target.recommended ? " (default)" : ""} [${target.id}]`).join("; ")}.`
        : none;
      return { content: [{ type: "text", text }], structuredContent: targets };
    } catch (error) { return failure(error, "record", startedAt, context.signal, framework); }
  });

  registerAppTool(server, "mobile_tracesift_record_react_native", {
    title: "Start recording a running React Native or NitroUI app",
    description: `Begin a Hermes CPU profile of a running React Native or NitroUI app. For agent calls, require a project directory selected in this chat and pass it as projectPath; if none is selected, tell the user: Please select a project in this chat first. Start it, exercise the app, then stop it with mobile_tracesift_stop_recording. React Native debug builds use Metro; release builds use @callstack/tracesift-profiler and need projectPath so the CLI can find the build's source map. NitroUI has no Metro: release builds connect to the profiler on port ${NITRO_PROFILER_PORT}, and projectPath is required because their source maps are read relative to the project. Picks the recommended app unless targetId names one. Refuses while React Native DevTools or another recording is attached.`,
    inputSchema: { framework: frameworkInput, metro: traceSiftMetroUrlSchema.optional(), targetId: z.string().min(1).max(512).optional(), projectPath: z.string().min(1).max(4096).optional() },
    outputSchema: { recording: z.literal(true), note: z.string().optional() }, annotations: localService,
    _meta: { ui: { visibility } },
  }, async ({ framework: requested, metro, targetId, projectPath }, context) => {
    const startedAt = performance.now();
    let framework: TraceSiftFramework | undefined;
    try {
      framework = await resolveFramework(requested, projectPath);
      const { note } = await client.startReactNativeRecording({ framework, metro, targetId, projectPath }, context.signal);
      recordTraceSiftOperation("record", "success", performance.now() - startedAt, framework);
      // The recorder is running either way, so a note is a warning rather than an error.
      const text = note
        ? `Warning: ${note} A recording is running; stop it with mobile_tracesift_stop_recording.`
        : "Recording. Use the app, then stop the recording.";
      return { content: [{ type: "text", text }], structuredContent: { recording: true as const, ...(note ? { note } : {}) } };
    } catch (error) { return failure(error, "record", startedAt, context.signal, framework); }
  });

  // Producing a profiling build. The agent uses the same steps as the panel:
  // inspect the project, install if needed, list devices, build, then poll.
  registerAppTool(server, "mobile_tracesift_profiler_setup", {
    title: "Check whether a project carries the TraceSift profiler",
    description: "Report whether the chosen React Native or NitroUI project already has its profiler package installed (the check `tracesift profile build` makes), which platforms it has, and the exact install command for its package manager. React Native uses @callstack/tracesift-profiler. NitroUI uses @callstack/tracesift-profiler-nitro, a regular dependency whose entry must also be imported, reported as entryImported. Reads the project folder only.",
    inputSchema: { framework: frameworkInput, projectPath: z.string().min(1).max(4096) },
    outputSchema: { framework: traceSiftFrameworkSchema, entryImported: z.boolean().optional(), installed: z.boolean(), manager: z.enum(["npm", "yarn", "pnpm", "bun"]), command: z.string(), platforms: z.array(z.enum(["ios", "android"])), version: z.string().optional(), outdated: z.boolean().optional() },
    annotations: read,
    _meta: { ui: { visibility } },
  }, async ({ framework: requested, projectPath }, context) => {
    const startedAt = performance.now();
    let framework: TraceSiftFramework | undefined;
    try {
      framework = await resolveFramework(requested, projectPath);
      const setup = await client.profilerSetup(projectPath, framework);
      recordTraceSiftOperation("profile", "success", performance.now() - startedAt, framework);
      const status = setup.outdated ? `The profiler package ${setup.version} is older than the TraceSift CLI. Reinstall it with mobile_tracesift_install_profiler.` : setup.installed ? "The profiler package is installed." : `The profiler package is not installed. Run: ${setup.command}`;
      const entry = setup.entryImported === false ? " The app's entry does not import @callstack/tracesift-profiler-nitro; add that import before building." : "";
      return { content: [{ type: "text", text: `${frameworkName(framework)} project. ${status}${entry}` }], structuredContent: setup };
    } catch (error) { return failure(error, "profile", startedAt, context.signal, framework); }
  });

  registerAppTool(server, "mobile_tracesift_install_profiler", {
    title: "Install the TraceSift profiler package in a project",
    description: `Add the TraceSift profiler at ${TRACESIFT_VERSION} (or the newer release matching the CLI) to the chosen project with its own package manager: @callstack/tracesift-profiler as a dev dependency for React Native, or @callstack/tracesift-profiler-nitro as a regular dependency for NitroUI, whose entry the app must then import. The optional packagePath accepts a local folder of the matching package. Modifies the project's package.json and lockfile; registry installation may contact npm.`,
    inputSchema: { framework: frameworkInput, projectPath: z.string().min(1).max(4096), packagePath: z.string().min(1).max(4096).optional() },
    outputSchema: { installed: z.literal(true) },
    annotations: setupMutation,
    _meta: { ui: { visibility } },
  }, async ({ framework: requested, projectPath, packagePath }, context) => {
    const startedAt = performance.now();
    let framework: TraceSiftFramework | undefined;
    try {
      framework = await resolveFramework(requested, projectPath);
      await client.installProfiler(projectPath, context.signal, packagePath, framework);
      recordTraceSiftOperation("profile", "success", performance.now() - startedAt, framework);
      const entry = framework === "nitro" ? " Import @callstack/tracesift-profiler-nitro in the app's entry before building." : "";
      return { content: [{ type: "text", text: `The profiler package is installed.${entry}` }], structuredContent: { installed: true as const } };
    } catch (error) { return failure(error, "profile", startedAt, context.signal, framework); }
  });

  registerAppTool(server, "mobile_tracesift_profile_devices", {
    title: "List the targets a profiling build can go to",
    description: "Return the booted iOS simulators, USB-attached iPhones and Android devices and emulators `tracesift profile devices` reports, each with the id `mobile_tracesift_profile_build` takes as its device. Starts nothing.",
    inputSchema: {},
    outputSchema: { devices: z.array(z.object({ kind: z.enum(["device", "simulator", "android"]), id: z.string(), name: z.string(), note: z.string() })) },
    annotations: read,
    _meta: { ui: { visibility } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const devices = await client.profileDevices(context.signal);
      recordTraceSiftOperation("profile", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: `${devices.length} target(s) found.` }], structuredContent: { devices } };
    } catch (error) { return failure(error, "profile", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_profile_build", {
    title: "Build and launch a profiling build",
    description: "Start a React Native or NitroUI profiling build, install and launch in the background. The framework is detected from projectPath. NitroUI builds are release only, run as `tracesift profile build --platform nitro --os ios|android`. First check profiler setup and list devices; pass the selected device id from mobile_tracesift_profile_devices. Poll mobile_tracesift_profile_build_status for completion. This may modify native build outputs and install and launch an app on the device.",
    inputSchema: { framework: frameworkInput, projectPath: z.string().min(1).max(4096), platform: z.enum(["ios", "android"]), device: z.string().min(1).max(256).optional() },
    outputSchema: { runId: z.string().uuid(), status: z.literal("running") },
    annotations: setupMutation,
    _meta: { ui: { visibility } },
  }, async ({ framework: requested, projectPath, platform, device }, context) => {
    const startedAt = performance.now();
    let framework: TraceSiftFramework | undefined;
    try {
      const resolved = framework = await resolveFramework(requested, projectPath);
      if (build?.status === "running") throw new TraceSiftError("A profiling build is already running. Wait for it to finish.", "request");
      if (platform === "ios") {
        const disk = await statfs(projectPath);
        const free = disk.bavail * disk.bsize;
        if (free < 8 * 1024 ** 3) throw new TraceSiftError(`The iOS profiling build needs at least 8 GB free. This disk has ${Math.round(free / 1024 ** 3 * 10) / 10} GB. Free space and retry.`, "request");
      }
      const current: Build = { id: randomUUID(), projectPath, status: "running" };
      build = current;
      void client.profileBuild({ projectPath, platform, device, framework }).then(({ log }) => {
        current.status = "completed";
        current.log = log;
        recordTraceSiftOperation("profile", "success", performance.now() - startedAt, resolved);
      }, error => {
        current.status = "failed";
        current.error = errorMessage(error);
        recordTraceSiftOperation("profile", "failed", performance.now() - startedAt, resolved);
        captureServerError(error, "tracesift.profile");
      });
      return { content: [{ type: "text", text: `${frameworkName(framework)} profiling build started. Check its status to learn when the app launches.` }], structuredContent: { runId: current.id, status: "running" as const } };
    } catch (error) { return failure(error, "profile", startedAt, context.signal, framework); }
  });

  registerAppTool(server, "mobile_tracesift_profile_build_status", {
    title: "Check a profiling build",
    description: "Read whether the background profiling build is still running, launched, or failed.",
    inputSchema: { runId: z.string().uuid().optional() },
    outputSchema: { runId: z.string().uuid().optional(), status: z.enum(["idle", "running", "completed", "failed"]), log: z.string().optional(), error: z.string().optional() },
    annotations: read,
    _meta: { ui: { visibility } },
  }, async ({ runId }) => {
    const current = build && (!runId || runId === build.id) ? build : undefined;
    const status = current?.status ?? "idle";
    return { content: [{ type: "text", text: `Profiling build ${status}.` }], structuredContent: { ...(current ? { runId: current.id, ...(current.log ? { log: current.log } : {}), ...(current.error ? { error: current.error } : {}) } : {}), status } };
  });

  registerAppTool(server, "mobile_get_tracesift_project", {
    title: "Read the project TraceSift findings are investigated in",
    description: "Return the source folder a TraceSift investigation should land in, as the panel last chose it. Returns none when nothing is chosen or the saved folder no longer exists.",
    inputSchema: {},
    outputSchema: { path: z.string().optional() }, annotations: read,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const path = await client.readProject();
      recordTraceSiftOperation("project", "success", performance.now() - startedAt);
      return {
        content: [{ type: "text", text: path ? "A project folder is chosen." : "No project folder is chosen." }],
        structuredContent: path ? { path } : {},
      };
    } catch (error) { return failure(error, "project", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_pick_tracesift_project", {
    title: "Choose the project TraceSift findings are investigated in",
    description: "Open the host's folder dialog so the TraceSift panel can choose the source folder an investigation should land in, and save that choice. Opens a window and waits for a person; pressing Cancel returns picked false and leaves the saved folder alone. Replaces the previously saved folder.",
    inputSchema: {},
    outputSchema: { picked: z.boolean(), path: z.string().optional() }, annotations: persist,
    _meta: { ui: { visibility: ["app"] } },
  }, async (_input, context) => {
    const startedAt = performance.now();
    try {
      const chosen = await pickProjectFolder();
      // Cancel leaves the saved folder standing, so nothing is written for it.
      const path = chosen.picked ? await client.writeProject(chosen.path) : undefined;
      recordTraceSiftOperation("project", "success", performance.now() - startedAt);
      return {
        content: [{ type: "text", text: path ? "A project folder was chosen." : "No project folder was chosen." }],
        structuredContent: path ? { picked: true, path } : { picked: false },
      };
    } catch (error) { return failure(error, "project", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_remember_tracesift_analysis", {
    title: "Remember a TraceSift analysis for this card",
    description: "Associate an inline TraceSift card's stable host view with its persisted compact analysis so the card can be restored after Codex restarts. Writes a local reference file, replacing the previous association for this host view.",
    inputSchema: { viewId: z.union([z.string(), z.number()]), analysisId: z.string().min(1).max(256) },
    outputSchema: { remembered: z.literal(true) }, annotations: persist,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ viewId, analysisId }, context) => {
    const startedAt = performance.now();
    try {
      await client.remember(viewId, analysisId);
      recordTraceSiftOperation("remember", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "TraceSift analysis remembered for this card." }], structuredContent: { remembered: true as const } };
    } catch (error) { return failure(error, "remember", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_restore_tracesift_analysis", {
    title: "Restore a TraceSift analysis",
    description: "Reload the compact saved analysis for an existing inline TraceSift card after its host view is recreated.",
    inputSchema: { viewId: z.union([z.string(), z.number()]) },
    outputSchema: { apiVersion: z.literal(1), restored: z.boolean(), analysis: traceSiftAnalysisSchema.optional() }, annotations: read,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ viewId }, context) => {
    const startedAt = performance.now();
    try {
      const analysis = await client.restore(viewId);
      recordTraceSiftOperation("restore", "success", performance.now() - startedAt);
      const structuredContent = { apiVersion: 1 as const, restored: analysis !== undefined, ...(analysis ? { analysis } : {}) };
      return { content: [{ type: "text", text: analysis ? "TraceSift analysis restored." : "No saved TraceSift analysis was found." }], structuredContent };
    } catch (error) { return failure(error, "restore", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_restore_tracesift_analysis_by_input", {
    title: "Restore a TraceSift analysis from its original profile input",
    description: "Reload the latest compact saved analysis for the profile input replayed by a recreated inline TraceSift card.",
    inputSchema: traceSiftProfileInputSchema.shape,
    outputSchema: { apiVersion: z.literal(1), restored: z.boolean(), analysis: traceSiftAnalysisSchema.optional() }, annotations: read,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ path, profileType }, context) => {
    const startedAt = performance.now();
    try {
      const analysis = await client.restoreInput(path, profileType);
      recordTraceSiftOperation("restore", "success", performance.now() - startedAt);
      const structuredContent = { apiVersion: 1 as const, restored: analysis !== undefined, ...(analysis ? { analysis } : {}) };
      return { content: [{ type: "text", text: analysis ? "TraceSift analysis restored." : "No saved TraceSift analysis was found." }], structuredContent };
    } catch (error) { return failure(error, "restore", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_open_tracesift_explore", {
    title: "Open a TraceSift finding in its web explorer",
    description: "Open one CPU task or React commit through `tracesift explore`. May start the local service and opens a browser. This app-only action is called after the user presses Explore; the persisted compact analysis carries the selection while full Explore data stays in TraceSift instead of crossing MCP.",
    inputSchema: {
      analysisId: z.string().min(1).max(256), taskIndex: z.number().int().nonnegative().optional(),
      rootId: z.number().int().nonnegative().optional(), commitIndex: z.number().int().nonnegative().optional(),
      focus: z.string().max(16_384).optional(),
    },
    outputSchema: { opened: z.literal(true) }, annotations: localService,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ analysisId, taskIndex, rootId, commitIndex, focus }, context) => {
    const startedAt = performance.now();
    try {
      if (taskIndex !== undefined && rootId === undefined && commitIndex === undefined) {
        await client.openExplore(analysisId, taskIndex, focus, context.signal);
      } else if (taskIndex === undefined && rootId !== undefined && commitIndex !== undefined && focus === undefined) {
        await client.openReactExplore(analysisId, rootId, commitIndex, context.signal);
      } else {
        throw new Error("Explore requires either a CPU task index or a React root and commit index.");
      }
      recordTraceSiftOperation("task", "success", performance.now() - startedAt);
      return { content: [{ type: "text", text: "TraceSift Explore opened." }], structuredContent: { opened: true as const } };
    } catch (error) { return failure(error, "task", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_tracesift_explore_payload", {
    title: "Load the full data one TraceSift finding explores",
    description: "Return the complete call tree and timeline for one CPU task, or every commit timeline for one React analysis, so the inline card can render the Explore view itself. May start the local TraceSift service. This app-only action is called when the user presses Explore; the payload is large, travels compressed as one text item, and is never read back by the model.",
    inputSchema: {
      analysisId: z.string().min(1).max(256), taskIndex: z.number().int().nonnegative().optional(),
    },
    // Only the envelope is schema-checked; the tree inside is megabytes the explorer validates as it draws.
    outputSchema: traceSiftExploreEnvelopeSchema.shape,
    annotations: localService,
    _meta: { ui: { visibility: ["app"] } },
  }, async ({ analysisId, taskIndex }, context) => {
    const startedAt = performance.now();
    try {
      const handoff = taskIndex === undefined
        ? { kind: "react" as const, value: await client.exploreReact(analysisId, context.signal) as unknown }
        : { kind: "task" as const, value: await client.exploreTask(analysisId, taskIndex, context.signal) as unknown };
      // Checked iteratively: `JSON.stringify` recurses and a runaway tree would overflow the stack first.
      if (traceSiftPayloadTooDeep(handoff.value)) throw new TraceSiftError(TRACE_SIFT_PAYLOAD_TOO_LARGE, "response");
      // V8 can still overflow under the depth bound; treat it as too large.
      let json: string;
      try { json = JSON.stringify(handoff.value); }
      catch (error) { throw error instanceof RangeError ? new TraceSiftError(TRACE_SIFT_PAYLOAD_TOO_LARGE, "response") : error; }
      const raw = { kind: handoff.kind, json };
      if (raw.json.length > TRACE_SIFT_PAYLOAD_MAX_BYTES) throw new TraceSiftError(TRACE_SIFT_PAYLOAD_TOO_LARGE, "response");
      // Compressed payloads cross as a string the host's structured decoder never walks.
      const compressed = raw.json.length > TRACE_SIFT_PAYLOAD_GZIP_MIN_BYTES;
      const text = compressed ? (await gzip(raw.json, { level: 6 })).toString("base64") : raw.json;
      const result: CallToolResult = {
        content: [{ type: "text", text }],
        structuredContent: {
          apiVersion: 1 as const, kind: raw.kind,
          encoding: compressed ? "gzip+base64" as const : "json" as const,
          payloadBytes: raw.json.length,
        },
      };
      recordTraceSiftOperation("payload", "success", performance.now() - startedAt);
      recordTraceSiftPayload(result.structuredContent.kind, result.structuredContent.payloadBytes);
      return result;
    } catch (error) { return failure(error, "payload", startedAt, context.signal); }
  });

  registerAppTool(server, "mobile_get_tracesift_handoff", {
    title: "Get a TraceSift card handoff",
    description: "Return the authoritative TraceSift investigation handoff for one card of an analysis, by the analysisId and card ID mobile_analyze_profile reports. The inline card calls it when the user presses Investigate; call it yourself only when the user asks to investigate a card the card cannot hand off. May start the local TraceSift service.",
    inputSchema: { analysisId: z.string().min(1).max(256), cardId: z.string().min(1).max(256) },
    outputSchema: traceSiftHandoffSchema.shape, annotations: localService,
    _meta: { ui: { visibility } },
  }, async ({ analysisId, cardId }, context) => {
    const startedAt = performance.now();
    try {
      const handoff = await client.handoff(analysisId, cardId, context.signal);
      recordTraceSiftOperation("handoff", "success", performance.now() - startedAt);
      const structuredContent = { apiVersion: 1 as const, handoff };
      // The handoff is the evidence an investigation starts from; the agent reads it as text.
      return { content: [{ type: "text", text: handoff }], structuredContent };
    } catch (error) { return failure(error, "handoff", startedAt, context.signal); }
  });
}
