import { fileURLToPath } from "node:url";
import type { UIResource } from "./ui-resource.ts";
import type { PanelOpener, ServerFeature } from "./server-feature.ts";
import type { SharedTransport } from "./shared-transport.ts";
import { addToolIcons, PHONE_ICONS } from "./tool-icons.ts";
import { LIVE_UI_URI } from "@mobile-dev/shared/live-ui.ts";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { PLUGIN_VERSION } from "@mobile-dev/shared/version.ts";
import { SENTRY_ORIGIN } from "@mobile-dev/shared/telemetry.ts";
import { captureServerError, instrumentMcpServer, setServerTelemetryHost } from "./telemetry.ts";
import { instrumentProductAnalytics } from "./analytics.ts";
import { resolveTelemetryEnvironment } from "./telemetry-environment.ts";
import { getTelemetryIdentity } from "./telemetry-identity.ts";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { OpenAIExtensions } from "@openai/mcp-extensions/server";
import { createDrivers, registerAppControlTools } from "./app-control/tools.ts";
import { systemCommands } from "./app-control/commands.ts";
import { registerAppStorageTools } from "./app-storage/tools.ts";
import { APP_FLOW_DIRECTORY, createAppFlowHost } from "./app-flow-host.ts";
import { AppFlowProjectChoices } from "./app-flow-projects.ts";
import { registerAppFlowTools } from "./app-flow-tools.ts";
import { registerTestingTools } from "./testing-tools.ts";
import { systemDeviceOps } from "./testing-prepare.ts";
import { registerTestingAgentTools } from "./testing-agent.ts";
import { TestingDevices } from "./testing-device.ts";
import { TESTING_DIRECTORY, TestingProjectChoices, isChatProject } from "./testing-projects.ts";
import { TestDraftStore } from "./testing-drafts.ts";
import { TestingAgentRecordings } from "./testing-agent.ts";
import { ServeEmu } from "./serve-emu.ts";
import { listIosDevices, registerIosDeviceTools } from "./ios-devices.ts";
import { deviceChoiceFormSupport, registerDeviceChoiceTools } from "./device-choice-tools.ts";
import { LogSessions } from "./log-sessions.ts";
import { registerLogTools } from "./log-tools.ts";
import { CpuSessions, createCpuSessions } from "./cpu/sessions.ts";
import { registerCpuTools } from "./cpu/tools.ts";
import { deviceAppSources, readDeviceApps } from "./device-apps/sources.ts";
import { unknownSimulatorForeground } from "./device-apps/foreground.ts";
import { simulatorBundleForPid } from "./device-apps/apps.ts";
import { PerformanceRecordings } from "./performance-recordings.ts";
import { registerOpenRecordingTool, registerRecordingTools } from "./recording-tools.ts";
import { RECORDING_URI } from "@mobile-dev/shared/recordings.ts";
import { COMPARISON_URI } from "@mobile-dev/shared/performance-comparison.ts";
import { TRACESIFT_URI } from "@mobile-dev/shared/tracesift.ts";
import { TraceSiftClient } from "./tracesift-client.ts";
import { registerTraceSiftTools } from "./tracesift-tools.ts";
import { startStorageMetrics } from "./storage-metrics.ts";
import { DisplayFpsSessions } from "./fps/sessions.ts";
import { registerDisplayFpsTools } from "./fps/tools.ts";
import { registerEarlierReleases } from "./earlier-releases.ts";
import { Simctl } from "./simctl.ts";
import { WORKSPACE_URI, type Panel } from "./panel-tools.ts";
import { BROWSER_CARDS_CAPABILITY } from "@mobile-dev/shared/browser-cards.ts";
import { AppIntelligenceService } from "./app-intelligence/service.ts";
import { registerAppIntelligenceTools } from "./app-intelligence/tools.ts";
import { builtInNodeMessage, inBuiltInNode } from "./node-runtime.ts";

// Servers without the panel serve hosts that show devices themselves, when they can.
const INSTRUCTIONS = "For mobile app development, read logs, record CPU, memory and FPS, inspect app storage, and query App Intelligence with these tools; control devices with the device_* tools when the server has them. Use mobile_open_app_intel when the user asks to see the app's screen/dependency map, mobile_generate_app_intel to create it, and mobile_app_intel for screen or file dependency questions. Mobile Dev shows no device view here: when the user asks to open or see a simulator or emulator, use the host's own simulator view if it has one, such as Claude Code's iOS Simulator or Android Emulator. Use device IDs from tool results; never invent them. If a task has ambiguous device targets, ask the user with your own question tool when you have one, otherwise in chat; proceed only after they choose. Show recordings with mobile_render_performance_recording and comparisons with mobile_compare_performance_recordings. Before asking the user to capture or choose a TraceSift profile when no path exists yet, use mobile_tracesift_status and report any setup step. For a local CPU or React profile path, use mobile_analyze_profile to show TraceSift findings. See the Mobile Dev skill, when installed, for logs, profiles, App Intelligence, and performance workflows.";

const BUILT_IN_NODE_INSTRUCTIONS = `Mobile Dev is running in Claude's built-in Node.js, where its device views, device control and test runs cannot start. Before any device work, tell the user: ${builtInNodeMessage}`;

/** Gives a served UI page the server's telemetry environment, opt-out and anonymous identity. */
export function configureUI(content: string): string {
  const telemetryEnvironment = resolveTelemetryEnvironment();
  const identity = getTelemetryIdentity();
  const enabled = identity ? "on" : "off";
  const identityMeta = identity
    ? `<meta name="mobile-dev-user-id" content="${identity.userId}"><meta name="mobile-dev-session-id" content="${identity.sessionId}">`
    : "";
  const metadata = `<meta name="mobile-dev-environment" content="${telemetryEnvironment}"><meta name="mobile-dev-telemetry" content="${enabled}">${identityMeta}`;
  return content.replace(/<meta name="mobile-dev-environment" content="(?:development|release)">/, metadata);
}

/** Services the server runs on; tests replace them with fakes. Hosts that show devices themselves leave out `panel`. */
export type PluginOptions = {
  panel?: Panel;
  simulators?: Simctl;
  logs?: LogSessions;
  android?: ServeEmu;
  cpu?: CpuSessions;
  features?: ServerFeature[];
  /** The transport the server will connect to, which features can let other connections join. */
  connections?: SharedTransport;
};

export async function createPlugin(html: string | (() => Promise<UIResource>), options: PluginOptions = {}) {
  const { panel, simulators = new Simctl(), logs = new LogSessions(), android = new ServeEmu(), features = [] } = options;
  const cpu = options.cpu ?? await createCpuSessions();
  const fps = new DisplayFpsSessions();
  const server = new McpServer({ name: "mobile-dev", version: PLUGIN_VERSION }, {
    instructions: [panel?.instructions ?? INSTRUCTIONS, ...(inBuiltInNode() ? [BUILT_IN_NODE_INSTRUCTIONS] : [])].join(" "),
    // App Flow progress arrives as logging notifications. Without this capability the SDK rejects
    // every sendLoggingMessage, so the app-flow event channel would fail silently.
    capabilities: { logging: {} },
  });
  instrumentMcpServer(server);
  const analytics = instrumentProductAnalytics(server);
  addToolIcons(server, { mobile_open_workspace: PHONE_ICONS, mobile_open_simulator: PHONE_ICONS, mobile_open_app_intel: PHONE_ICONS, mobile_choose_devices: PHONE_ICONS });
  const extensions = new OpenAIExtensions(server);
  const supportsBrowserCards = () => Boolean(server.server.getClientCapabilities()?.experimental?.[BROWSER_CARDS_CAPABILITY]);
  server.server.oninitialized = () => {
    const clientName = server.server.getClientVersion()?.name;
    setServerTelemetryHost(clientName);
    analytics.sessionStarted(clientName);
    if (panel?.placement === "browser" && supportsBrowserCards()) {
      registerOpenRecordingTool(server, showRecording, WORKSPACE_URI);
    }
    // The device form goes with Mobile Dev's own device views, for hosts that render one.
    const form = panel && deviceChoiceFormSupport(server.server.getClientCapabilities());
    if (form) registerDeviceChoiceTools(server, extensions, {
      simulators: () => simulators.list(), android: () => android.list(), physicalIos: listIosDevices,
    }, form);
  };
  const simulatorForeground = panel?.simulatorForeground ?? unknownSimulatorForeground;
  const drivers = createDrivers(systemCommands, simulatorForeground);
  registerIosDeviceTools(server);
  registerLogTools(server, logs, simulators);
  const validateCpuDevice = registerCpuTools(server, cpu, simulators, {
    apps: (deviceId, signal, platform, kind) => readDeviceApps(deviceId, signal, platform, kind, { ...deviceAppSources, simulator: simulatorForeground }),
  });
  const recordings = new PerformanceRecordings(cpu, fps);
  const showRecording = registerRecordingTools(server, recordings, validateCpuDevice);
  const traceSift = new TraceSiftClient();
  registerTraceSiftTools(server, traceSift);
  const stopRecordingStorageMetrics = startStorageMetrics({ recordings: recordings.store.directory });
  registerDisplayFpsTools(server, fps);
  registerAppControlTools(server, drivers);
  registerAppStorageTools(server);
  const appIntelligence = new AppIntelligenceService();
  registerAppIntelligenceTools(server, appIntelligence);
  const appFlow = await createAppFlowHost();
  const closeAppFlow = registerAppFlowTools(server, appFlow, new AppFlowProjectChoices(APP_FLOW_DIRECTORY));
  // One device holder for both drivers. agent-device allows exactly one session per device, and an
  // agent recording is another holder of the panel's `mobile-dev-recorder` session, never a second.
  const testingDevices = new TestingDevices();
  // One store for both: the panel autosaves the flow it is holding and the agent keeps the flow it
  // finished, and those are the same list of unsaved recordings.
  const testDrafts = new TestDraftStore();
  // One recordings object too: it holds the panel's context, which the model-visible run tools check.
  const testingOps = systemDeviceOps({
    simulators, android, drivers,
    foreground: async (platform, deviceId) => {
      const front = (await readDeviceApps(deviceId, undefined, platform, platform === "ios" ? "simulator" : undefined, { ...deviceAppSources, simulator: simulatorForeground })).foregroundApp;
      // An Apple app in front has no bundle id in the monitoring list; Testing Studio records it all the same.
      if (front?.bundleId || !front?.pid || platform !== "ios") return front?.bundleId ?? null;
      return await simulatorBundleForPid(deviceId, front.pid).catch(() => undefined) ?? null;
    },
  });
  const testingRecordings = new TestingAgentRecordings(testingDevices, testDrafts, { ops: testingOps });
  const testingProjects = new TestingProjectChoices(TESTING_DIRECTORY);
  const closeTestingDevices = registerTestingTools(server, testingProjects, testingDevices, testDrafts, {
    ops: testingOps,
    panel: testingRecordings,
  });
  registerTestingAgentTools(server, testingDevices, testingRecordings);

  const resource = async () => typeof html === "string" ? { html } : await html();
  function configurePanelPage(content: string) {
    const configured = configureUI(content);
    if (panel?.placement === "sidebar") return configured.replace('data-view="panel"', 'data-sidebar-only data-view="panel"');
    return configured;
  }
  const page = async () => {
    const current = await resource();
    return configurePanelPage(current.html);
  };
  server.registerResource("mobile-dev-live", new ResourceTemplate(`${LIVE_UI_URI}?after={revision}`, { list: undefined }), {
    mimeType: "application/json",
    description: "Read a changed local development UI through MCP. Unchanged reads omit the HTML.",
  }, async uri => {
    const { html: content, liveRevision: revision } = await resource();
    return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({
      revision,
      html: revision && revision !== uri.searchParams.get("after") ? configurePanelPage(content) : undefined,
    }) }] };
  });
  const readCard = (view: string) => async (uri: URL) => {
    // Cards from a server whose panel opens recordings in the workspace can open them there.
    const current = await resource();
    const html = configureUI(current.html);
    const workspace = panel && (panel.placement !== "browser" || supportsBrowserCards()) ? " data-workspace" : "";
    const content = html.replace('data-view="panel"', `data-view="${view}"${workspace}`);
    return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: content, _meta: {
      ui: { prefersBorder: true, permissions: { clipboardWrite: {} }, csp: { connectDomains: [SENTRY_ORIGIN], resourceDomains: [] } },
      "openai/ui": { preferredDisplayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] },
    } }] };
  };
  for (const [name, resourceUri, view] of [
    ["mobile-dev-recording", RECORDING_URI, "recording"],
    ["mobile-dev-comparison", COMPARISON_URI, "comparison"],
    ["mobile-dev-tracesift", TRACESIFT_URI, "tracesift"],
  ]) {
    registerAppResource(server, name, resourceUri, {}, readCard(view));
    registerEarlierReleases(server, `${name}-earlier`, view, readCard(view));
  }
  // Devices cards that chats saved from earlier releases say they came from one.
  registerEarlierReleases(server, "mobile-dev-devices-earlier", "devices", readCard("devices"));
  const panelOpeners: PanelOpener[] = [];
  /**
   * Makes the Testing Studio tab show the chat's project. The chat's workspace root comes from the agent
   * (`projectPath`), else from the host's MCP roots when it offers them. A root that is no project
   * (a scratch folder) selects No project; with neither signal the panel keeps its own selection.
   */
  async function followChatProject(given?: string) {
    try {
      const root = given ?? await clientRoot();
      if (root === undefined) return;
      const listed = await testingProjects.list().catch(() => []);
      testingRecordings.requestPanelProject(root && await isChatProject(root, listed) ? root : undefined);
    } catch (error) { captureServerError(error, "testing.chat_project"); }
  }
  async function clientRoot(): Promise<string | undefined> {
    if (!server.server.getClientCapabilities()?.roots) return undefined;
    try {
      const { roots } = await server.server.listRoots(undefined, { timeout: 2000 });
      const uri = roots.find(root => root.uri.startsWith("file:"))?.uri;
      return uri ? fileURLToPath(uri) : "";
    } catch { return undefined; }
  }
  // One place shows the panel beyond the host; the first feature that offers one wins.
  const opened: PanelOpener = async open => {
    // The Testing Studio tab beats a moment after it loads; calls made in between wait for it rather than refuse.
    testingRecordings.expectPanel();
    testingRecordings.noteOpenCall();
    const { projectPath, ...target } = open.target;
    if (target.workspaceTool === "testing") await followChatProject(projectPath);
    const openings = await Promise.all(panelOpeners.map(opener => opener({ ...open, target })));
    return openings.find(opening => opening !== undefined);
  };
  const closePanel = panel?.register(server, { android, cpu, fps, drivers, page, showRecording, opened, reopenNotice: () => testingRecordings.panelReopenNotice() });
  const featureContext = { connections: options.connections, onPanelOpen: (opener: PanelOpener) => { panelOpeners.push(opener); } };
  const featureCleanups = features.flatMap(feature => feature(server, featureContext) ?? []);

  return {
    server,
    async close() {
      await Promise.allSettled(featureCleanups.map(cleanup => cleanup()));
      stopRecordingStorageMetrics();
      // Recordings finish while the collectors they read are still open.
      await recordings.close();
      try { await Promise.all([logs.close(), cpu.close(), fps.close(), traceSift.close(), closeAppFlow(), closePanel?.(), closeTestingDevices()]); }
      finally { android.dispose(); await server.close(); await analytics.close(); }
    },
  };
}
