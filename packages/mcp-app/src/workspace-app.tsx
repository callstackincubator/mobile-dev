import { App } from "@modelcontextprotocol/ext-apps";
import { attributeHost } from "./host-telemetry.ts";
import { OpenAIExtensions } from "@openai/mcp-extensions/app";
import "@fontsource-variable/inter";
import "@mobile-dev/ui/theme.css";
import "@mobile-dev/ui/style.css";
import "@xyflow/react/dist/style.css";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Workspace } from "./components/workspace";
import { DisplayModeButton } from "./components/display-mode-button";
import { ContextAttachments } from "./components/context-attachments";
import { panelDisplayModes, panelTargetSchema } from "@mobile-dev/shared/panel-target.ts";
import { DeviceWorkspace } from "@mobile-dev/ui/device-workspace.ts";
import { WorkspaceTools } from "@mobile-dev/ui/workspace-tools.ts";
import type { ToolName } from "@mobile-dev/ui/workspace-tools.ts";
import { startLiveReload } from "./live-reload.ts";
import { ErrorBoundary, captureUiError, startUiTelemetry, stopUiTelemetry } from "@mobile-dev/ui/telemetry.ts";
import { PLUGIN_VERSION } from "@mobile-dev/shared/version.ts";
import { RecordingController } from "@mobile-dev/ui/recording-controller.ts";
import type { WorkspaceOptions } from "./workspace-extension.ts";
import { applyHostStyles } from "./host-styles.ts";

/** Starts the device workspace: the panel MCP Apps hosts open beside the chat. */
export function startWorkspaceApp(options: WorkspaceOptions = {}) {
  const sidebarOnly = document.documentElement.hasAttribute("data-sidebar-only");
  const availableDisplayModes = panelDisplayModes(sidebarOnly);
  const app = new App({ name: "mobile-dev-ui", version: PLUGIN_VERSION }, { availableDisplayModes }, { autoResize: false });
  startUiTelemetry(app);
  const extensions = new OpenAIExtensions(app);
  // Codex shows context as composer attachments through OpenAI's extension.
  const attachments = () => extensions.modelContext;
  const panels = WorkspaceTools.create(app, attachments);
  const recordingController = new RecordingController(app, { attachments, workspace: true });
  const extension = options.extension?.(app);
  panels.context.onSelectionChange = extension?.onSelectionChange;
  const reactRoot = createRoot(document.getElementById("root")!);
  let automaticTool: ToolName | undefined;
  let automaticToolRevision = 0;
  const devices = new DeviceWorkspace(app, panels);
  function renderWorkspace() {
    const workspace = <ErrorBoundary fallback={<p role="alert">Mobile Dev could not render. Reopen the panel to try again.</p>}>
      <Workspace panels={panels} recordingController={recordingController} banner={extension?.banner} displayModeControl={options.displayModeControl === false ? undefined : <DisplayModeButton app={app} />} contextControl={<ContextAttachments context={panels.context} />} devices={devices} automaticTool={automaticTool} automaticToolRevision={automaticToolRevision} />
    </ErrorBoundary>;
    reactRoot.render(workspace);
  }
  flushSync(() => { renderWorkspace(); });

  panels.testing.setMirrorFocus(platform => devices.focusPlatform(platform));
  panels.testing.setMirrorDevice((platform, deviceId) => devices.showDevice(platform, deviceId));
  panels.logs.setLayout(document.documentElement.dataset.view === "workspace");

  let stopLiveReload = () => {};
  let disposingUI: Promise<void> | undefined;
  function disposeUI() {
    return disposingUI ??= (async () => {
      window.removeEventListener("pagehide", onPageHide);
      app.removeEventListener("hostcontextchanged", hostContext);
      window.removeEventListener("focus", resumeContext);
      window.removeEventListener("pageshow", resumeContext);
      document.removeEventListener("visibilitychange", resumeContext);
      recordingController.dispose();
      panels.context.onSelectionChange = undefined;
      await Promise.allSettled([extension?.dispose(), devices.dispose(), panels.dispose()]);
      reactRoot.unmount();
      await stopUiTelemetry();
    })();
  }
  function onPageHide(event: PageTransitionEvent) { if (!event.persisted) { stopLiveReload(); void disposeUI(); } }
  window.addEventListener("pagehide", onPageHide);
  app.onteardown = async () => { stopLiveReload(); await disposeUI(); return {}; };

  // MCP Apps sizing: fill fullscreen, a fixed container height, or a host that sends
  // no dimensions. A container without a fixed height sizes to the app, so choose an
  // inline height within its maxHeight and report it.
  let reportedInlineHeight: number | undefined;
  function fitContainer(host: ReturnType<App["getHostContext"]>) {
    const dimensions = host?.containerDimensions;
    const flexible = host?.displayMode !== "fullscreen" && !!dimensions && !("height" in dimensions);
    const maximum = flexible && "maxHeight" in dimensions ? dimensions.maxHeight : undefined;
    const height = flexible ? Math.min(600, typeof maximum === "number" && maximum > 0 ? maximum : 600) : undefined;
    const root = document.documentElement;
    root.style.setProperty("--workspace-height", height ? `${height}px` : "100dvh");
    root.style.setProperty("--workspace-bottom-inset", `${host?.safeAreaInsets?.bottom ?? 0}px`);
    if (height === reportedInlineHeight) return;
    reportedInlineHeight = height;
    if (height) void app.sendSizeChanged({ height }).catch(error => captureUiError(error, "workspace.resize"));
  }
  function hostContext() {
    if (disposingUI) return;
    const host = applyHostStyles(app);
    panels.hostChanged();
    recordingController.hostChanged();
    devices.refit();
    // Initial context arrives with connect(), without a hostcontextchanged event.
    fitContainer(host);
  }
  function resumeContext() {
    if (document.visibilityState !== "hidden" && !disposingUI) {
      panels.context.hostChanged();
      panels.context.resume();
      extension?.resume?.();
    }
  }
  window.addEventListener("focus", resumeContext);
  window.addEventListener("pageshow", resumeContext);
  document.addEventListener("visibilitychange", resumeContext);
  function connectionFailed(error: unknown) {
    captureUiError(error, "host.connect");
    const message = error instanceof Error ? error.message : "Could not connect to the host.";
    devices.notice(message);
  }
  function openDevices(input: unknown) {
    const target = panelTargetSchema.safeParse(input);
    if (target.success === false) {
      const error = new Error("Mobile Dev received an invalid opening target.");
      connectionFailed(error);
      return;
    }
    if (target.data.workspaceTool) { automaticTool = target.data.workspaceTool; automaticToolRevision++; renderWorkspace(); }
    if (target.data.workspaceTool === "app-intel" && target.data.appIntelScreen) panels["app-intel"].selectScreen(target.data.appIntelScreen);
    if (target.data.workspaceTool === "app-intel") return;
    void devices.open(target.data).catch(connectionFailed);
  }
  app.ontoolinput = input => {
    if (input.arguments && "recordingId" in input.arguments) return;
    openDevices(input.arguments ?? {});
  };
  app.ontoolresult = result => {
    // mobile_open_performance_recording sends the recording's ID (older servers send the recording).
    if (result.structuredContent?.recording !== undefined || result.structuredContent?.recordingId !== undefined) {
      try { recordingController.accept(result); }
      catch (error) { captureUiError(error, "recording.workspace_result"); }
      return;
    }
    if (result.isError) {
      const message = result.content.filter(item => item.type === "text").map(item => item.text).join("\n");
      devices.notice(message);
      return;
    }
    if (result.structuredContent && "panelTarget" in result.structuredContent) openDevices(result.structuredContent.panelTarget);
  };
  app.addEventListener("hostcontextchanged", hostContext);
  void (async () => {
    try {
      await app.connect();
      if (disposingUI) return;
      attributeHost(app);
      hostContext();
      const capabilities = app.getHostCapabilities();
      const available = !!capabilities?.serverTools && !!capabilities?.serverResources;
      panels.setAvailable(available);
      extension?.setAvailable(available);
      if (!available) devices.notice("This host cannot call the plugin's simulator tools.");
      if (available) {
        stopLiveReload = startLiveReload(app, disposeUI);
      }
      await devices.setAvailable(available);
    } catch (error) {
      connectionFailed(error);
    }
  })();
}
