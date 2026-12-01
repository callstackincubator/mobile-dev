import type { init } from "@sentry/react";
import { PLUGIN_VERSION } from "./version.ts";
import { isAnonymousUserId, isTelemetrySessionId } from "./telemetry-identity.ts";
import { errorCategory, expectedOutcome } from "./error-reporting.ts";

export const SENTRY_UI_DSN = "https://09bfb50068dbab86252bbb5489ce38ce@o4512180958068736.ingest.de.sentry.io/4512181027471440";
export const SENTRY_SERVER_DSN = "https://2ee03a9449e1f1b48e3e7c7606b6f562@o4512180958068736.ingest.de.sentry.io/4512181033173072";
export const SENTRY_NATIVE_DSN = "https://1deeefda39022a67df902c638dcf3c8f@o4512180958068736.ingest.de.sentry.io/4512181036318800";
export const SENTRY_ORIGIN = "https://o4512180958068736.ingest.de.sentry.io";
export const SENTRY_RELEASE = `mobile-dev@${PLUGIN_VERSION}`;
/** Public token of the Mobile Dev project in Anal. */
export const ANALYTICS_TOKEN = "8f6bad25f85f55b745a41843c257a3c6";
/**
 * Anal's Mixpanel-compatible ingestion endpoints. `ip=0` disables IP-derived
 * location enrichment, and `verbose=1` requests a structured JSON reply.
 */
export const ANALYTICS_TRACK_URL = "https://anal.margelo.com/track?ip=0&verbose=1";
export const ANALYTICS_ENGAGE_URL = "https://anal.margelo.com/engage?ip=0&verbose=1";
export const TELEMETRY_META_KEY = "mobile-dev/telemetry";
export const TELEMETRY_INTERVAL_MS = 30_000;
export const TELEMETRY_HOSTS = ["codex", "claude", "cursor", "mac", "opencode", "other"] as const;
export type TelemetryHost = typeof TELEMETRY_HOSTS[number];

/**
 * Maps the name a host or MCP client reports to a fixed, low-cardinality label.
 * Behavior never depends on it; it only attributes telemetry. Unknown names are `other`.
 */
export function telemetryHost(name: string | undefined): TelemetryHost {
  if (name === undefined) return "other";
  if (/codex|openai/i.test(name)) return "codex";
  if (/claude/i.test(name)) return "claude";
  if (/cursor/i.test(name)) return "cursor";
  if (/opencode/i.test(name)) return "opencode";
  return "other";
}
export const METRIC_SAMPLE_RATE = 0.005;
export const HANDLED_ERROR_SAMPLE_RATE = 0.05;
export type TelemetryEnvironment = "development" | "release";

export function validateTelemetryEnvironment(value: unknown): TelemetryEnvironment {
  if (value === "development" || value === "release") return value;
  throw new Error("Sentry environment must be development or release.");
}

export type Surface = "app-flow" | "logs" | "performance" | "storage" | "simulator" | "recording" | "comparison" | "tracesift" | "app-intel" | "testing";
export type TelemetryAttributes = Record<string, string | number | boolean>;
type Options = NonNullable<Parameters<typeof init>[0]>;
type ErrorEvent = Parameters<NonNullable<Options["beforeSend"]>>[0];
type ErrorHint = Parameters<NonNullable<Options["beforeSend"]>>[1];
type StreamedSpanJSON = Parameters<NonNullable<Options["beforeSendSpan"]>>[0];
type Metric = Parameters<NonNullable<Options["beforeSendMetric"]>>[0];

const frequentTools = new Set([
  "mobile_stream_input", "mobile_android_stream_input", "mobile_ios_mirror_input", "mobile_read_logs", "mobile_read_cpu",
  "mobile_read_display_fps", "mobile_logs_keep_alive", "mobile_log_sources", "mobile_performance_sources",
  "mobile_read_performance_recording", "mobile_testing_runtime_progress", "mobile_testing_press",
  "mobile_appflow_status", "mobile_appflow_next_decision", "mobile_appflow_result",
  "mobile_list_simulators", "mobile_list_ios_devices", "mobile_list_android_devices",
  // agent-device's discovery and state lookups, as the plugin servers serve them.
  "device_devices", "device_apps", "device_appstate", "device_capabilities", "device_session", "device_events",
]);

export function isFrequentTool(name: string): boolean {
  return frequentTools.has(name);
}

export function sampleTrace(name: string, inheritOrSampleWith: (rate: number) => number): number {
  if (name.startsWith("resources/") || name.startsWith("notifications/")) return 0;
  const toolName = name.replace(/^tools\/call /, "");
  if (isFrequentTool(toolName)) return 0;
  return inheritOrSampleWith(0.1);
}

export function scrubText(text: string): string {
  if (text.startsWith("Command failed:")) return "Child process command failed";
  let scrubbed = text.replace(/(?:Bearer\s+|sntrys_)[A-Za-z0-9._-]+/gi, "[token]");
  scrubbed = scrubbed.replace(/\b[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}\b/g, "[identifier]");
  scrubbed = scrubbed.replace(/\b[A-Fa-f0-9]{24,}\b/g, "[identifier]");
  scrubbed = scrubbed.replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, "[email]");
  scrubbed = scrubbed.replace(/(?:\/Users\/|\/home\/)[^\s"')]+/g, "[local path]");
  // An unquoted SDK or project path can contain spaces. Keep the error prefix
  // and drop the rest of that line rather than guessing where the path ends.
  scrubbed = scrubbed.replace(/(?:\b[a-z]:[\\/]|\\\\|file:\/\/)[^\r\n]*/gi, "[local path]");
  scrubbed = scrubbed.replace(/https?:\/\/[^\s"')]+/g, "[url]");
  return scrubbed.slice(0, 512);
}

function scrubWindowsFrame(path: string) {
  if (!/^(?:(?:file:\/\/)?\/?[a-z]:[\\/]|\\\\|file:\/\/[^/])/i.test(path)) return path;
  const file = path.split(/[\\/]/).at(-1);
  return file && ["server.mjs", "app-intelligence-worker.mjs", "ios-mirror-service.mjs"].includes(file)
    ? "app:///" + file : "[local path]";
}

export function errorReportSignature(error: unknown, tags: Record<string, string>): string {
  const message = error instanceof Error ? error.message : String(error);
  const scrubbed = scrubText(message);
  const category = errorCategory(error);
  const name = error instanceof Error ? error.name : "unknown";
  return [category, name, scrubbed, tags.discovery_stage, tags.discovery_failure, tags.device_platform, tags.device_kind,
    tags.discovery_command, tags.discovery_cause, tags.discovery_termination].join("|");
}

export function scrubErrorEvent(event: ErrorEvent, hint?: ErrorHint): ErrorEvent | null {
  if (expectedOutcome(hint?.originalException) !== undefined) return null;
  const category = errorCategory(hint?.originalException);
  const operation = event.tags?.operation;
  if (operation) {
    const operationName = String(operation);
    event.fingerprint = ["{{default}}", operationName, category];
    for (const tag of ["resource_kind", "discovery_stage", "discovery_failure", "discovery_command", "discovery_cause"]) {
      const value = event.tags?.[tag];
      if (value !== undefined) {
        const dimension = String(value);
        event.fingerprint.push(dimension);
      }
    }
  }
  if (category !== "unexpected") event.tags = { ...event.tags, error_category: category };
  delete event.request;
  const userId = event.user?.id;
  if (isAnonymousUserId(userId)) event.user = { id: userId };
  else delete event.user;
  if (event.tags && isTelemetrySessionId(event.tags.telemetry_session) === false) delete event.tags.telemetry_session;
  delete event.extra;
  delete event.server_name;
  if (event.message) event.message = scrubText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    if (exception.mechanism) delete exception.mechanism.data;
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.filename) frame.filename = scrubWindowsFrame(frame.filename);
      if (frame.abs_path) frame.abs_path = scrubWindowsFrame(frame.abs_path);
      delete frame.vars;
      delete frame.pre_context;
      delete frame.post_context;
      delete frame.context_line;
    }
  }
  for (const image of event.debug_meta?.images ?? []) {
    if (image.type === "sourcemap") image.code_file = scrubWindowsFrame(image.code_file);
  }
  if (event.contexts) {
    delete event.contexts.device;
    delete event.contexts.app;
    delete event.contexts.culture;
    delete event.contexts.node_system_error;
    if (event.contexts.trace) delete event.contexts.trace.data;
  }
  return event;
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  for (const key of Object.keys(span.attributes)) {
    if (key.includes("argument") || key.includes("content") || key.includes("uri") || key.includes("url") || key.includes("address") || key.includes("session.id") || key.includes("command") || key.startsWith("user.") || key === "telemetry_session") {
      delete span.attributes[key];
    }
  }
  if (span.name.startsWith("resources/read ")) span.name = "resources/read";
  span.name = scrubText(span.name);
  delete span.attributes["error.message"];
  return span;
}

export function scrubMetric(metric: Metric): Metric {
  if (metric.attributes === undefined) return metric;
  delete metric.attributes["server.address"];
  delete metric.attributes["user.id"];
  delete metric.attributes["user.name"];
  delete metric.attributes["user.email"];
  delete metric.attributes["telemetry_session"];
  delete metric.attributes["session.id"];
  return metric;
}

export function sampleMetric(metric: Metric): Metric | null {
  const sample = Math.random();
  if (sample >= METRIC_SAMPLE_RATE) return null;
  const scrubbed = scrubMetric(metric);
  scrubbed.attributes ??= {};
  scrubbed.attributes["telemetry.sample_rate"] = METRIC_SAMPLE_RATE;
  return scrubbed;
}

export function createErrorEventFilter(): NonNullable<Options["beforeSend"]> {
  const reported = new Set<string>();
  let windowStarted = Date.now();
  let handledReports = 0;
  return (event, hint) => {
    const scrubbed = scrubErrorEvent(event, hint);
    if (scrubbed === null) return null;
    const now = Date.now();
    if (now - windowStarted >= 3_600_000) {
      reported.clear();
      handledReports = 0;
      windowStarted = now;
    }
    const exceptions = scrubbed.exception?.values ?? [];
    const unhandled = exceptions.some(exception => exception.mechanism?.handled === false);
    if (unhandled === false) {
      if (handledReports >= 20) return null;
      const sample = Math.random();
      if (sample >= HANDLED_ERROR_SAMPLE_RATE) return null;
    }
    const signatures = exceptions.map(exception => {
      const frames = exception.stacktrace?.frames;
      const frame = frames?.at(-1);
      return [exception.type, exception.value, frame?.filename, frame?.function, frame?.lineno];
    });
    const signature = JSON.stringify([scrubbed.fingerprint, scrubbed.message, signatures]);
    if (reported.has(signature)) return null;
    if (reported.size >= 256) return null;
    reported.add(signature);
    if (unhandled === false) handledReports++;
    return scrubbed;
  };
}

export type MeasurementSummary = { count: number; mean: number; p95: number; max: number };

export class MeasurementWindow {
  private count = 0;
  private total = 0;
  private max = 0;
  private readonly values: number[] = [];

  record(value: number) {
    if (Number.isFinite(value) === false || value < 0) return;
    this.count++;
    this.total += value;
    this.max = Math.max(this.max, value);
    if (this.values.length < 256) this.values.push(value);
    else {
      const random = Math.random();
      const index = Math.floor(random * this.count);
      if (index < 256) this.values[index] = value;
    }
  }

  take(): MeasurementSummary | undefined {
    if (this.count === 0) return;
    this.values.sort((left, right) => left - right);
    const percentileIndex = Math.ceil(this.values.length * 0.95) - 1;
    const result = { count: this.count, mean: this.total / this.count, p95: this.values[percentileIndex], max: this.max };
    this.count = 0;
    this.total = 0;
    this.max = 0;
    this.values.length = 0;
    return result;
  }
}
