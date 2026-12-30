import * as Sentry from "@sentry/react";
import type { HostBridge } from "./host-bridge.ts";
import {
  MeasurementWindow, SENTRY_RELEASE, SENTRY_UI_DSN, TELEMETRY_INTERVAL_MS, TELEMETRY_META_KEY,
  isFrequentTool, sampleTrace, createErrorEventFilter, sampleMetric, scrubSpan, validateTelemetryEnvironment,
  errorReportSignature,
} from "@mobile-dev/shared/telemetry.ts";
import type { Surface, TelemetryAttributes, TelemetryHost } from "@mobile-dev/shared/telemetry.ts";
import { validateTelemetryIdentity } from "@mobile-dev/shared/telemetry-identity.ts";
import { deviceAppsDiagnosticTags, getDeviceAppsDiagnostic } from "@mobile-dev/shared/device-apps-diagnostics.ts";
import { FailureEpisodes, expectedOutcome } from "@mobile-dev/shared/error-reporting.ts";

export { ErrorBoundary } from "@sentry/react";

let running = false;
let surface: Surface = "simulator";
let attributes: TelemetryAttributes = { component: "ui", surface, view: "panel", layout: "ios" };
let visibleSince = 0;
let previousFrame: number | undefined;
let frameId: number | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let observer: PerformanceObserver | undefined;
const measurements = new Map<string, MeasurementWindow>();
const gauges = new Map<string, number>();
const counts = new Map<string, number>();
const osCounts = new Map<string, number>();
const readinessFrames = new Set<number>();

function cancelReadinessFrames() {
  for (const id of readinessFrames) cancelAnimationFrame(id);
  readinessFrames.clear();
}

/**
 * `platform` splits one timing into a series per mirrored platform (two values, so still low
 * cardinality): the window is keyed by name and platform and flushed with the attribute.
 * `os` splits Testing Studio's timings between iPhone/iPad and Apple TV the same way.
 */
export type UiOs = "ios" | "tvos";

/** The OS family a measurement is split by: only Apple platforms have one, so Android has none. */
export function uiOsOf(platform: string | undefined, appleOs?: UiOs): UiOs | undefined {
  return platform === "ios" ? appleOs ?? "ios" : undefined;
}

export function recordUiTiming(name: string, duration: number, platform?: "ios" | "android", os?: UiOs) {
  if (running === false || document.visibilityState === "hidden") return;
  const key = platform || os ? `${name}\u0000${platform ?? ""}\u0000${os ?? ""}` : name;
  let window = measurements.get(key);
  if (window === undefined) {
    window = new MeasurementWindow();
    measurements.set(key, window);
  }
  window.record(duration);
}

// Times a panel operation's round trip and counts its failures. Work that finishes after a surface or
// device change is not attributed to the new context.
export async function measureUiOperation<T>(timing: string, failure: string, work: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  const context = attributes;
  try { return await work(); }
  catch (error) { if (attributes === context) countUiEvent(failure); throw error; }
  finally { if (attributes === context) recordUiTiming(timing, performance.now() - startedAt); }
}

export function setUiGauge(name: string, value: number) {
  if (running && Number.isFinite(value)) gauges.set(name, value);
}

export function countUiEvent(name: string, value = 1, context = attributes) {
  if (running === false) return;
  if (context !== attributes) {
    Sentry.metrics.count(name, value, { attributes: context });
    return;
  }
  const previous = counts.get(name) ?? 0;
  counts.set(name, previous + value);
}

/**
 * A count split by OS family (`ios` | `tvos`). Held in the same bounded window as other counts and
 * flushed as one aggregate, so frequent events such as remote presses never become a request each.
 */
export function countUiOsEvent(name: string, os: UiOs, value = 1) {
  if (running === false) return;
  const key = `${name}\u0000${os}`;
  osCounts.set(key, (osCounts.get(key) ?? 0) + value);
}

function recordVisibleTime(now: number) {
  if (visibleSince === 0) return;
  const seconds = (now - visibleSince) / 1000;
  Sentry.metrics.count("ui.surface.visible_seconds", seconds, { attributes });
  visibleSince = now;
}

function recordUiMemoryGauge(name: string, bytes: number) {
  if (Number.isFinite(bytes) === false || bytes < 0) return;
  Sentry.metrics.gauge(name, bytes, { unit: "byte", attributes });
}

function sampleUiMemory() {
  if (running === false || document.visibilityState === "hidden") return;
  const browserPerformance: Performance & { readonly memory?: {
    readonly usedJSHeapSize: number;
    readonly totalJSHeapSize: number;
    readonly jsHeapSizeLimit: number;
  } | null } = performance;
  const memory = browserPerformance.memory;
  const supported = memory !== undefined && memory !== null;
  const supportValue = Number(supported);
  Sentry.metrics.gauge("ui.memory.supported", supportValue, { attributes });
  if (memory === undefined || memory === null) return;
  recordUiMemoryGauge("ui.memory.heap_used", memory.usedJSHeapSize);
  recordUiMemoryGauge("ui.memory.heap_total", memory.totalJSHeapSize);
  recordUiMemoryGauge("ui.memory.heap_limit", memory.jsHeapSizeLimit);
}

function collectUiMeasurements() {
  sampleUiMemory();
  flushUiMeasurements();
}

export function flushUiMeasurements() {
  if (running === false) return;
  const now = performance.now();
  recordVisibleTime(now);
  for (const [key, window] of measurements) {
    const summary = window.take();
    if (summary === undefined) continue;
    const [name, platform, os] = key.split("\u0000");
    const scoped = platform || os ? { ...attributes, ...(platform ? { platform } : {}), ...(os ? { os } : {}) } : attributes;
    Sentry.metrics.count(`${name}.samples`, summary.count, { attributes: scoped });
    Sentry.metrics.gauge(`${name}.mean`, summary.mean, { unit: "millisecond", attributes: scoped });
    Sentry.metrics.gauge(`${name}.p95`, summary.p95, { unit: "millisecond", attributes: scoped });
    Sentry.metrics.gauge(`${name}.max`, summary.max, { unit: "millisecond", attributes: scoped });
  }
  for (const [name, value] of gauges) Sentry.metrics.gauge(name, value, { attributes });
  for (const [name, value] of counts) Sentry.metrics.count(name, value, { attributes });
  counts.clear();
  for (const [key, value] of osCounts) {
    const [name, os] = key.split("\u0000");
    Sentry.metrics.count(name!, value, { attributes: { ...attributes, os: os! } });
  }
  osCounts.clear();
}

function recordEntries(entries: PerformanceEntry[]) {
  for (const entry of entries) {
    if (entry.entryType === "event") recordUiTiming("ui.interaction", entry.duration);
    else if (entry.entryType === "longtask") recordUiTiming("ui.long_task", entry.duration);
    else if (entry.entryType === "long-animation-frame") recordUiTiming("ui.long_animation_frame", entry.duration);
  }
}

export function setUiSurface(next: Surface) {
  if (surface === next) return;
  if (observer) {
    const entries = observer.takeRecords();
    recordEntries(entries);
  }
  flushUiMeasurements();
  cancelReadinessFrames();
  surface = next;
  attributes = { ...attributes, surface };
  measurements.clear();
  gauges.clear();
  previousFrame = undefined;
  if (running) {
    Sentry.setTags({ surface });
    Sentry.setAttributes(attributes);
    Sentry.metrics.count("ui.surface.views", 1, { attributes });
    Sentry.addBreadcrumb({ category: "mobile-dev", message: "Surface selected", data: { surface } });
  }
}

export function setUiTelemetryContext(next: Partial<TelemetryAttributes>) {
  const changed = Object.entries(next).some(([key, value]) => attributes[key] !== value);
  if (changed === false) return;
  flushUiMeasurements();
  attributes = { ...attributes };
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) {
      delete attributes[key];
      // `setAttributes` only merges, so a dropped attribute would stay on Sentry's scope.
      if (running) Sentry.getIsolationScope().removeAttribute(key);
    } else attributes[key] = value;
  }
  if (running) Sentry.setAttributes(attributes);
}

/** Attributes later measurements and tool calls to the host, a fixed low-cardinality label. */
export function setUiTelemetryHost(host: TelemetryHost) {
  setUiTelemetryContext({ host });
  if (running) Sentry.setTag("host", host);
}

export function getUiTelemetryAttributes(): TelemetryAttributes {
  return attributes;
}

export function captureUiError(error: unknown, operation: string, context = attributes) {
  if (running === false) return;
  const outcome = expectedOutcome(error);
  if (outcome !== undefined) {
    countUiEvent(`ui.operation.expected.${outcome}`, 1, context);
    return;
  }
  const diagnostic = getDeviceAppsDiagnostic(error);
  if (diagnostic?.failure === "cancelled") return;
  const diagnosticTags = deviceAppsDiagnosticTags(error);
  const contextTags: Record<string, string> = {};
  for (const key of ["surface", "view", "layout", "device_platform", "device_kind"]) {
    const value = context[key];
    if (typeof value === "string") contextTags[key] = value;
  }
  Sentry.captureException(error, { tags: { ...contextTags, ...diagnosticTags, operation } });
}

export function markUiSurfaceReady(startedAt: number) {
  if (running === false) return;
  const selectedSurface = surface;
  const firstFrame = requestAnimationFrame(() => {
    readinessFrames.delete(firstFrame);
    if (running === false || surface !== selectedSurface) return;
    const secondFrame = requestAnimationFrame(() => {
      readinessFrames.delete(secondFrame);
      if (running === false || surface !== selectedSurface) return;
      const elapsed = performance.now() - startedAt;
      recordUiTiming("ui.surface.ready", elapsed);
    });
    readinessFrames.add(secondFrame);
  });
  readinessFrames.add(firstFrame);
}

function observeFrames(now: number) {
  if (running === false) return;
  if (document.visibilityState === "hidden") previousFrame = undefined;
  else {
    if (previousFrame !== undefined) {
      const interval = now - previousFrame;
      recordUiTiming("ui.frame_interval", interval);
      countUiEvent("ui.frames");
      if (interval > 50) countUiEvent("ui.frames.over_50ms");
    }
    previousFrame = now;
  }
  frameId = requestAnimationFrame(observeFrames);
}

function visibilityChanged() {
  flushUiMeasurements();
  visibleSince = document.visibilityState === "hidden" ? 0 : performance.now();
  previousFrame = undefined;
}

export function startUiTelemetry(app: HostBridge) {
  const environmentMeta = document.querySelector<HTMLMetaElement>('meta[name="mobile-dev-environment"]');
  const environment = validateTelemetryEnvironment(environmentMeta?.content);
  const telemetryMeta = document.querySelector<HTMLMetaElement>('meta[name="mobile-dev-telemetry"]');
  const enabled = telemetryMeta?.content !== "off";
  const userMeta = document.querySelector<HTMLMetaElement>('meta[name="mobile-dev-user-id"]');
  const sessionMeta = document.querySelector<HTMLMetaElement>('meta[name="mobile-dev-session-id"]');
  const identity = enabled ? validateTelemetryIdentity(userMeta?.content, sessionMeta?.content) : undefined;
  const browserTracing = Sentry.browserTracingIntegration({ instrumentNavigation: false });
  Sentry.init({
    dsn: SENTRY_UI_DSN,
    release: SENTRY_RELEASE,
    environment,
    enabled,
    initialScope: identity ? { user: { id: identity.userId }, tags: { telemetry_session: identity.sessionId } } : undefined,
    dataCollection: { userInfo: false, genAI: { inputs: false, outputs: false } },
    integrations: defaults => {
      const selected = defaults.filter(integration => integration.name !== "Dedupe");
      selected.push(browserTracing);
      return selected;
    },
    tracePropagationTargets: [],
    tracesSampler: context => sampleTrace(context.name, context.inheritOrSampleWith),
    beforeSend: createErrorEventFilter(),
    beforeSendSpan: scrubSpan,
    beforeSendMetric: sampleMetric,
    beforeBreadcrumb: breadcrumb => breadcrumb.category === "mobile-dev" ? breadcrumb : null,
  });
  running = enabled;
  if (running === false) return;
  const requestedView = document.documentElement.dataset.view;
  const view = requestedView === "recording" || requestedView === "workspace" || requestedView === "comparison" || requestedView === "tracesift" ? requestedView : "panel";
  if (view === "recording" || view === "comparison" || view === "tracesift") surface = view;
  // A page that names its host carries it from the start; MCP Apps panels learn it on connect.
  const host = document.documentElement.dataset.host === "mac" ? "mac" : undefined;
  attributes = { ...attributes, surface, view, ...(host ? { host } : {}) };
  Sentry.setTags({ component: "ui", surface, view, ...(host ? { host } : {}) });
  Sentry.setAttributes(attributes);
  Sentry.metrics.count("ui.panel.opened", 1, { attributes });
  if (document.visibilityState !== "hidden") visibleSince = performance.now();
  document.addEventListener("visibilitychange", visibilityChanged);
  frameId = requestAnimationFrame(observeFrames);
  sampleUiMemory();
  timer = setInterval(collectUiMeasurements, TELEMETRY_INTERVAL_MS);
  if (typeof PerformanceObserver !== "undefined") {
    const supported = PerformanceObserver.supportedEntryTypes;
    observer = new PerformanceObserver(list => {
      const entries = list.getEntries();
      recordEntries(entries);
    });
    for (const type of ["event", "longtask", "long-animation-frame"]) {
      const options: PerformanceObserverInit & { durationThreshold: number } = { type, buffered: false, durationThreshold: 16 };
      if (supported.includes(type)) observer.observe(options);
    }
    const interactionSupported = supported.includes("event");
    const supportValue = Number(interactionSupported);
    setUiGauge("ui.interaction.supported", supportValue);
  }

  const call = app.callServerTool.bind(app);
  const retryFailures = new WeakMap<AbortSignal, FailureEpisodes>();
  const streamOpenTools = new Set(["mobile_stream_session", "mobile_android_stream_session", "mobile_ios_mirror_session"]);
  app.callServerTool = (params, options) => {
    if (isFrequentTool(params.name)) return call(params, options);
    const operationAttributes = attributes;
    return Sentry.startSpan({ name: `tools/call ${params.name}`, op: "mcp.client", attributes: operationAttributes }, async () => {
      const trace = Sentry.getTraceData();
      const request = { ...params, _meta: { ...params._meta, ...trace, [TELEMETRY_META_KEY]: operationAttributes } };
      Sentry.metrics.count("ui.action", 1, { attributes: { ...operationAttributes, action: params.name } });
      try {
        const result = await call(request, options);
        const outcome = result.isError ? "error" : "success";
        Sentry.metrics.count("ui.action.result", 1, { attributes: { ...operationAttributes, action: params.name, outcome } });
        if (result.isError === false || result.isError === undefined) {
          const signal = options?.signal;
          if (signal) retryFailures.get(signal)?.recover(params.name);
        }
        return result;
      } catch (error) {
        const signal = options?.signal;
        const outcome = signal?.aborted ? "cancelled" : "error";
        Sentry.metrics.count("ui.action.result", 1, { attributes: { ...operationAttributes, action: params.name, outcome } });
        if (signal?.aborted) countUiEvent("ui.operation.expected.cancelled", 1, operationAttributes);
        else {
          let report = true;
          if (signal && streamOpenTools.has(params.name)) {
            let episodes = retryFailures.get(signal);
            if (episodes === undefined) {
              episodes = new FailureEpisodes();
              retryFailures.set(signal, episodes);
            }
            const signature = errorReportSignature(error, {});
            report = episodes.shouldReport(params.name, signature);
          }
          if (report) captureUiError(error, params.name, operationAttributes);
          else countUiEvent("ui.stream.open_repeated", 1, operationAttributes);
        }
        throw error;
      }
    });
  };
}

export async function stopUiTelemetry() {
  flushUiMeasurements();
  running = false;
  cancelReadinessFrames();
  visibleSince = 0;
  if (frameId !== undefined) cancelAnimationFrame(frameId);
  clearInterval(timer);
  observer?.disconnect();
  document.removeEventListener("visibilitychange", visibilityChanged);
  await Sentry.close(2000);
}
