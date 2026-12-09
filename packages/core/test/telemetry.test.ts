import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import * as Sentry from "@sentry/node";
import type { Envelope } from "@sentry/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { MeasurementWindow, sampleTrace, scrubErrorEvent, scrubMetric, scrubSpan, sampleMetric, createErrorEventFilter, METRIC_SAMPLE_RATE, TELEMETRY_META_KEY } from "../../shared/src/telemetry.ts";
import { captureServerError, installTracePropagation, instrumentMcpServer, IOSLogProcessingTelemetry, recordAndroidBackendStartup, recordAndroidBootWait, recordIosMirrorSharing, recordIosMirrorStream, recordIosHitchOperation, recordBrowserPanelContext, recordBrowserPanelSessions, recordPanelRuntime, recordBaguetteDiscoveryTime, recordBaguetteFrameworkRestart, recordResourceSaving, recordSimulatorBoot, recordTestingPressUntilFocused, recordTestingRemotePress } from "../src/telemetry.ts";
import { recordPluginUpdate } from "../../../apps/codex-plugin/server/plugin-updates.ts";
import { deferEpisodeReport, ExpectedOperationError, FailureEpisodes } from "../../shared/src/error-reporting.ts";
import { parseResourceInput } from "../src/resource-input.ts";
import { openRequestSession } from "../src/request-session.ts";
import { registerDeviceAppsTool } from "../src/device-apps/tools.ts";
import { directoryBytes } from "../src/storage-metrics.ts";
import { SimulatorUnavailableError } from "../src/simulator-unavailable.ts";
import { MissingRuntimeError } from "../src/install-integrity.ts";
import { registerDeviceChoiceTools } from "../src/device-choice-tools.ts";
import { listIosDevices, registerIosDeviceTools } from "../src/ios-devices.ts";
import { createPhysicalIosBezelReader } from "../src/physical-ios-bezel.ts";
import { registerIosMirrorTools } from "../src/ios-mirror-tools.ts";
import { IosMirrorSessions } from "../src/ios-mirror.ts";
import type { PhysicalIosDevice } from "../../shared/src/ios-devices.ts";
import { createDrivers, registerAppControlTools } from "../src/app-control/tools.ts";
import { registerDeviceSettingsTools } from "../src/device-settings.ts";
import { Baguette } from "../src/baguette.ts";
import type { ServeEmu } from "../src/serve-emu.ts";
import { setAndroidStartupDiagnostic } from "../../shared/src/android-startup-diagnostics.ts";
import type { OpenAIFormResult } from "@openai/mcp-extensions/server";
import { agentDeviceClient } from "../../test-support/agent-device-fixtures.ts";
import { recordRuntimeAmount, recordRuntimeCount, recordRuntimeTiming } from "../src/app-flow/runtime-telemetry.ts";
import { setDiscoveryCommandDiagnostic } from "../../shared/src/device-apps-command-diagnostics.ts";

type ReportedEvent = { exception?: { values?: { value?: string }[] }; tags?: Record<string, string> };
function reportedEvents(envelopes: Envelope[]) {
  return envelopes.flatMap(envelope => envelope[1]).filter(item => item[0].type === "event").map(item => item[1] as ReportedEvent);
}

// The cause tags a fixed-message report carries, without the scope and operation tags around them.
function causeTags(event: ReportedEvent | undefined) {
  return Object.fromEntries(Object.entries(event?.tags ?? {}).filter(([key]) => key === "device_platform" || key.startsWith("device_command")));
}

function contains(text: string, fragment: string, expected = true) {
  const included = text.includes(fragment);
  assert.equal(included, expected, `Telemetry fragment: ${fragment}`);
}

test("production metric sampling drops 99.5% before transport and preserves sample values and privacy", async t => {
  let sequence = 0;
  t.mock.method(Math, "random", () => (sequence++ % 200) / 200);
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: sampleMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  Sentry.setUser({ id: "anon_0123456789abcdef0123456789abcdef" });
  for (let index = 0; index < 20_000; index++) {
    Sentry.metrics.gauge("sampling.test", index, { attributes: { surface: "logs", telemetry_session: "PRIVATE_SESSION" } });
  }
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const batches = items.filter(item => item[0].type === "trace_metric");
  const retained = batches.flatMap(item => item[1].items);
  assert.equal(retained.length, 100);
  for (const [index, metric] of retained.entries()) {
    assert.equal(metric.value, retained[0].value + index * 200);
    assert.equal(metric.attributes["telemetry.sample_rate"].value, METRIC_SAMPLE_RATE);
    assert.equal(metric.attributes.surface.value, "logs");
    assert.equal(metric.attributes["user.id"], undefined);
    assert.equal(metric.attributes.telemetry_session, undefined);
  }
});

test("production error policy samples handled failures, bounds storms and retains new unhandled failures", t => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const filter = createErrorEventFilter();
  const hint = { originalException: new Error("Unexpected failure") };
  const event = (name: string, handled = true) => ({
    tags: { operation: name },
    exception: { values: [{ type: "Error", value: name, mechanism: { type: "generic", handled } }] },
  });
  const originalRandom = Math.random;
  let random = 0.5;
  Math.random = () => random;
  try {
    const discarded = filter(event("sampled"), hint);
    assert.equal(discarded, null);
    random = 0;
    const first = filter(event("sampled"), hint);
    const repeated = filter(event("sampled"), hint);
    assert.ok(first);
    assert.equal(repeated, null);
    for (let index = 0; index < 19; index++) {
      const accepted = filter(event(`different.${index}`), hint);
      assert.ok(accepted);
    }
    const capped = filter(event("over-budget"), hint);
    assert.equal(capped, null);
    random = 0.99;
    const unhandled = filter(event("unhandled", false), hint);
    assert.ok(unhandled);
    const duplicateUnhandled = filter(event("unhandled", false), hint);
    assert.equal(duplicateUnhandled, null);
    const expected = new ExpectedOperationError("device_unavailable", "No connected device");
    const excluded = filter(event("expected", false), { originalException: expected });
    assert.equal(excluded, null);
    now += 3_600_000;
    random = 0;
    const nextWindow = filter(event("sampled"), hint);
    assert.ok(nextWindow, "The next hourly window permits a fresh report.");
  } finally {
    Math.random = originalRandom;
  }
});

test("expected host lifecycle and discovery conditions do not become Sentry errors", () => {
  for (const cause of ["device_not_found", "device_not_booted", "device_offline", "device_unauthorized", "foreground_unavailable", "unsupported_service"] as const) {
    const error = new Error("Synthetic command failure");
    setDiscoveryCommandDiagnostic(error, { command: "ios_simulator_apps", cause, termination: "exit", elapsed_ms: 10, deadline_ms: 1000 });
    const filtered = scrubErrorEvent({}, { originalException: error });
    assert.equal(filtered, null, cause);
  }
  for (const message of ["MCP error -32600: thread not found: SYNTHETIC_THREAD", "MCP error -32000: CancelledError"]) {
    const error = new Error(message);
    const filtered = scrubErrorEvent({}, { originalException: error });
    assert.equal(filtered, null);
  }
  const deadline = new Error("Synthetic command timeout");
  setDiscoveryCommandDiagnostic(deadline, { command: "ios_simulator_apps", cause: "deadline_exceeded", termination: "deadline", elapsed_ms: 1000, deadline_ms: 1000 });
  const retained = scrubErrorEvent({}, { originalException: deadline });
  assert.ok(retained);
  const missingHelper = new Error("Synthetic bundled helper is missing");
  setDiscoveryCommandDiagnostic(missingHelper, { command: "ios_simulator_foreground", cause: "missing_executable", termination: "spawn_error", elapsed_ms: 1, deadline_ms: 1000 });
  const actionable = scrubErrorEvent({}, { originalException: missingHelper });
  assert.ok(actionable);
});

test("the bundled HTTP dispatcher preserves Sentry fetch tracing and privacy", async t => {
  const envelopes: Envelope[] = [];
  const receivedTraceHeaders: string[] = [];
  const server = createServer((request, response) => {
    const header = request.headers["sentry-trace"];
    if (typeof header === "string") receivedTraceHeaders.push(header);
    response.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => { server.once("listening", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/PRIVATE_PATH?token=PRIVATE_TOKEN`;
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release",
    integrations: [Sentry.nativeNodeFetchIntegration()], tracesSampleRate: 1,
    beforeSend: scrubErrorEvent, beforeSendSpan: scrubSpan,
    beforeBreadcrumb: () => null,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const spanOptions = { name: "http.runtime.test", attributes: { component: "server", surface: "simulator" } };
  await Sentry.startSpan(spanOptions, async () => {
    const response = await fetch(url);
    const text = await response.text();
    assert.equal(text, "ok");
  });
  await Sentry.flush();
  assert.equal(receivedTraceHeaders.length, 1);
  assert.match(receivedTraceHeaders[0], /^[a-f0-9]{32}-[a-f0-9]{16}-1$/);
  const items = envelopes.flatMap(envelope => envelope[1]);
  const spans = items.filter(item => item[0].type === "span");
  const encoded = JSON.stringify(spans);
  contains(encoded, "http.runtime.test");
  contains(encoded, "auto.http.node_fetch");
  contains(encoded, "PRIVATE", false);
  contains(encoded, "simulator");
  contains(encoded, "server");
});

test("UI timing windows retain exact totals, reset, and ignore invalid measurements", () => {
  const window = new MeasurementWindow();
  for (let value = 1; value <= 200; value++) window.record(value);
  window.record(Number.NaN);
  window.record(-1);
  const initial = window.take();
  assert.deepEqual(initial, { count: 200, mean: 100.5, p95: 190, max: 200 });
  const empty = window.take();
  assert.equal(empty, undefined);
  for (let index = 0; index < 100_000; index++) window.record(16);
  const many = window.take();
  assert.deepEqual(many, { count: 100_000, mean: 16, p95: 16, max: 16 });
});

test("high frequency reads and input avoid trace sampling even with a sampled parent", () => {
  let inherited = 0;
  const inherit = (rate: number) => { inherited++; return rate; };
  for (const name of ["resources/read frame://private-session", "notifications/tools/list_changed", "tools/call mobile_stream_input", "tools/call mobile_ios_mirror_input", "tools/call mobile_read_cpu", "tools/call mobile_appflow_status", "tools/call mobile_appflow_next_decision", "tools/call device_devices", "tools/call device_session", "tools/call device_events"]) {
    const rate = sampleTrace(name, inherit);
    assert.equal(rate, 0);
  }
  assert.equal(inherited, 0);
  const rate = sampleTrace("tools/call mobile_cpu_session", inherit);
  assert.equal(rate, 0.1);
  assert.equal(sampleTrace("tools/call device_press", inherit), 0.1);
  const screenshotRate = sampleTrace("tools/call mobile_ios_mirror_capture_screenshot", inherit);
  assert.equal(screenshotRate, 0.1);
});

test("iOS parser telemetry aggregates bounded timings and flushes once on stream cleanup", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const telemetry = new IOSLogProcessingTelemetry("physical");
  t.after(() => telemetry.close());
  for (let index = 0; index < 1000; index++) telemetry.record(2);
  await Sentry.flush();
  const before = JSON.stringify(envelopes);
  contains(before, "logs.ios.parse", false);
  t.mock.timers.tick(30000);
  await Sentry.flush();
  const periodic = JSON.stringify(envelopes);
  for (const name of ["samples", "mean", "p95", "max"]) contains(periodic, `logs.ios.parse.${name}`);
  contains(periodic, "millisecond");
  contains(periodic, '"surface":{"value":"logs"');
  contains(periodic, '"device_kind":{"value":"physical"');
  contains(periodic, '"device_platform":{"value":"ios"');
  telemetry.record(3);
  telemetry.close();
  await Sentry.flush();
  const closed = JSON.stringify(envelopes);
  telemetry.record(4);
  telemetry.close();
  t.mock.timers.tick(60000);
  await Sentry.flush();
  const after = JSON.stringify(envelopes);
  assert.equal(after, closed, "Closing stops the timer and ignores late measurements.");
});

test("Android backend startup metrics retain product attribution and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  recordAndroidBackendStartup(150, "ready");
  recordAndroidBackendStartup(300, "failed");
  recordAndroidBootWait(4200, "booted");
  recordAndroidBootWait(120000, "timeout");
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["android.backend.startup.samples", "android.backend.startup.duration", "android.backend.boot_wait.samples", "android.backend.boot_wait.duration", "millisecond", '"surface":{"value":"simulator"', '"device_platform":{"value":"android"', '"outcome":{"value":"ready"', '"outcome":{"value":"failed"', '"outcome":{"value":"booted"', '"outcome":{"value":"timeout"']) {
    contains(sent, fragment);
  }
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  process.env.MOBILE_DEV_TELEMETRY = "off";
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
  });
  recordAndroidBackendStartup(999, "failed");
  recordAndroidBootWait(999, "timeout");
  await Sentry.flush();
  const afterOptOut = JSON.stringify(envelopes);
  assert.equal(afterOptOut, sent);
});

test("simulator boot phases use bounded runtime attribution and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordSimulatorBoot("request", "tvos", 120);
  recordSimulatorBoot("state_wait", "tvos", 350);
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["simulator.boot.duration", "millisecond", '"surface":{"value":"simulator"', '"device_platform":{"value":"ios"', '"runtime":{"value":"tvos"', '"phase":{"value":"request"', '"phase":{"value":"state_wait"']) contains(sent, fragment);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordSimulatorBoot("request", "ios", 999);
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), sent);
});

test("plugin update metrics measure plugin work without device context and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordPluginUpdate("check", "available", 80);
  recordPluginUpdate("migrate", "migrated", 2000);
  recordPluginUpdate("migrate", "failed", 3000);
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["plugin.update.operations", "plugin.update.duration", "millisecond", '"operation":{"value":"check"', '"outcome":{"value":"migrated"', '"outcome":{"value":"failed"']) contains(sent, fragment);
  for (const fragment of ["device_platform", "device_kind", "latestVersion", "currentVersion", "user.id", "telemetry_session"]) contains(sent, fragment, false);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordPluginUpdate("migrate", "migrated", 999);
  await Sentry.flush();
  const afterOptOut = JSON.stringify(envelopes);
  assert.equal(afterOptOut, sent);
});

test("shared iOS capture metrics retain surface attribution and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordIosMirrorSharing(1, 2, 9);
  recordIosHitchOperation("finish", "success", 123);
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["ios.mirror.shared.captures", "ios.mirror.shared.subscribers", "ios.mirror.shared.queue_dropped", '"surface":{"value":"simulator"', '"device_platform":{"value":"ios"', '"device_kind":{"value":"physical"', '"component":{"value":"ios-mirror-service"']) contains(sent, fragment);
  for (const fragment of ["udid", "sessionId", "user.id", "telemetry_session"]) contains(sent, fragment, false);
  for (const fragment of ["ios.hitches.operation.duration", '"surface":{"value":"recording"', '"operation":{"value":"finish"']) contains(sent, fragment);
  for (const fragment of ["lateMs", "refreshIntervalMs", "swap-id"]) contains(sent, fragment, false);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordIosHitchOperation("connect", "failed", 456);
  recordIosMirrorSharing(1, 3, 10);
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), sent);
});

test("Apple TV mirror metrics carry only the OS family and a bounded stream class", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordIosMirrorSharing(2, 3, 0, 1);
  recordIosMirrorStream("tvos", "uhd-10bit");
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["ios.mirror.shared.apple_tv_captures", "ios.mirror.stream_configured", '"device_os":{"value":"tvos"', '"stream_class":{"value":"uhd-10bit"']) contains(sent, fragment);
  for (const fragment of ["udid", "AppleTV", "sessionId"]) contains(sent, fragment, false);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordIosMirrorStream("ios", "hd-8bit");
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), sent);
});

test("Testing Studio remote presses carry the OS family and outcome, never the button, device or app", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordTestingRemotePress("success", 40);
  recordTestingRemotePress("failed", 90);
  recordTestingPressUntilFocused("found", 3);
  recordTestingPressUntilFocused("exhausted", 12);
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ["testing.remote.press.samples", "testing.remote.press.duration", "testing.press_until_focused.samples", "testing.press_until_focused.presses", '"os":{"value":"tvos"', '"outcome":{"value":"found"', '"outcome":{"value":"exhausted"', '"outcome":{"value":"failed"', '"surface":{"value":"testing"']) contains(sent, fragment);
  for (const fragment of ["button", "select", "udid", "bundleId", "accessibilityLabel"]) contains(sent, fragment, false);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordTestingRemotePress("success", 1);
  recordTestingPressUntilFocused("found", 1);
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), sent);
});

test("a remote press is a frequent tool: it gets a bounded metric and no span of its own", async () => {
  const { isFrequentTool } = await import("../../shared/src/telemetry.ts");
  assert.equal(isFrequentTool("mobile_testing_press"), true);
});

test("agent-device tools continue traces and report failures without native tool payloads", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    tracesSampler: context => context.inheritOrSampleWith(1), beforeSend: scrubErrorEvent, beforeSendSpan: scrubSpan,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  let observedTrace: string | undefined;
  let calls = 0;
  const { client } = await agentDeviceClient(t, async () => {
    calls++;
    const span = Sentry.getActiveSpan();
    observedTrace = span?.spanContext().traceId;
    if (calls === 2) throw new Error("PRIVATE_NATIVE_ERROR with PRIVATE_NATIVE_ARGUMENT");
    if (calls > 2) return { isError: true, content: [], structuredContent: { code: "DEVICE_NOT_FOUND", message: "PRIVATE_STOPPED_DEVICE" } };
    return { isError: true, content: [{ type: "text", text: "PRIVATE_NATIVE_RESULT" }] };
  });
  const traceId = "1234567890abcdef1234567890abcdef";
  await client.callTool({ name: "device_type", arguments: { session: "PRIVATE_SESSION", text: "PRIVATE_NATIVE_ARGUMENT" }, _meta: {
    "sentry-trace": `${traceId}-1234567890abcdef-1`,
  } });
  assert.equal(observedTrace, traceId);
  await client.callTool({ name: "device_type", arguments: { session: "PRIVATE_SESSION", text: "PRIVATE_NATIVE_ARGUMENT" } });
  await Sentry.flush();
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "PRIVATE_", false);
  contains(encoded, traceId);
  contains(encoded, "Agent Device command failed.");
  contains(encoded, "Agent Device tool transport failed.");
  const items = envelopes.flatMap(envelope => envelope[1]);
  const errors = items.filter(item => item[0].type === "event");
  await client.callTool({ name: "device_type", arguments: { session: "PRIVATE_SESSION", text: "PRIVATE_NATIVE_ARGUMENT" } });
  await Sentry.flush();
  const afterItems = envelopes.flatMap(envelope => envelope[1]);
  const afterErrors = afterItems.filter(item => item[0].type === "event");
  assert.equal(afterErrors.length, errors.length, "Expected unavailable devices must not produce Sentry issues");
});

test("Windows SDK and share paths are scrubbed while stack frames still match their source maps", () => {
  const bundle = "file:///C:/Users/private%20user/plugin/dist/server.mjs";
  const filtered = scrubErrorEvent({
    message: "Failed to open D:\\Android Projects\\private project",
    exception: { values: [{ value: "Missing \\\\private-host\\shared folder\\SDK", stacktrace: { frames: [
      { filename: bundle, abs_path: "C:\\Users\\private user\\plugin\\dist\\server.mjs" },
    ] } }] },
    debug_meta: { images: [{ type: "sourcemap", code_file: bundle, debug_id: "example" }] },
  });
  assert.ok(filtered);
  assert.doesNotMatch(JSON.stringify(filtered), /private|Android Projects/i);
  assert.equal(filtered.exception?.values?.[0].stacktrace?.frames?.[0].abs_path, "app:///server.mjs");
  assert.equal(filtered.debug_meta?.images?.[0].code_file, "app:///server.mjs");
});

test("error and streamed-span filters remove app payloads and local identifiers", () => {
  const traceId = "1".repeat(32);
  const spanId = "2".repeat(16);
  const filtered = scrubErrorEvent({
    message: "Failed /Users/alice/private.log for alice@example.com at https://private.test/path Bearer SECRET",
    request: { data: "private request" }, extra: { logs: "private logs" }, user: { email: "alice@example.com" }, server_name: "private-host",
    exception: { values: [{ value: "Command failed: secret --token password", mechanism: { type: "generic", data: { input: "private input" } }, stacktrace: { frames: [{ filename: "app:///mobile-dev-ui.js", vars: { token: "private" }, pre_context: ["private"], context_line: "private", post_context: ["private"] }] } }] },
    contexts: { trace: { trace_id: traceId, span_id: spanId, data: { logs: "private" } }, device: { name: "private device" } },
  });
  const encoded = JSON.stringify(filtered);
  contains(encoded, "private", false);
  contains(encoded, "alice", false);
  contains(encoded, "SECRET", false);
  assert.equal(filtered.exception?.values?.[0].value, "Child process command failed");
  assert.equal(filtered.exception?.values?.[0].stacktrace?.frames?.[0].filename, "app:///mobile-dev-ui.js");
  const span = scrubSpan({
    trace_id: traceId, span_id: spanId, name: "resources/read frame://private-session", start_timestamp: 1, timestamp: 2,
    attributes: { "mcp.request.argument.secret": "private", "mcp.response.content": "private", "mcp.resource.uri": "private", "error.message": "private", surface: "logs" },
  });
  assert.equal(span.name, "resources/read");
  assert.deepEqual(span.attributes, { surface: "logs" });
});

test("Node system error integration cannot send command arguments or output", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    integrations: [Sentry.systemErrorIntegration()], beforeSend: scrubErrorEvent,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const error = new Error("Command failed: PRIVATE_COMMAND PRIVATE_ARGUMENT");
  Object.assign(error, {
    errno: -2, code: "ENOENT", path: "/Users/private/helper", dest: "/Users/private/output",
    cmd: "PRIVATE_COMMAND PRIVATE_ARGUMENT", spawnargs: ["PRIVATE_DEVICE", "PRIVATE_TOKEN"],
    syscall: "spawn PRIVATE_COMMAND", stdout: "PRIVATE_APP_OUTPUT", stderr: "PRIVATE_ERROR_OUTPUT",
  });
  Sentry.captureException(error);
  await Sentry.flush();
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "Child process command failed");
  contains(encoded, "node_system_error", false);
  contains(encoded, "PRIVATE_", false);
  contains(encoded, "/Users/private", false);
});

test("UI trace context crosses the MCP bridge and handled server errors exclude tool payloads", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    tracesSampler: context => context.inheritOrSampleWith(1), beforeSend: scrubErrorEvent, beforeSendSpan: scrubSpan,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const server = new McpServer({ name: "telemetry-test", version: "1" });
  Sentry.wrapMcpServerWithSentry(server, { recordInputs: false, recordOutputs: false });
  let observedTrace: string | undefined;
  let observedTags: Record<string, unknown> | undefined;
  const secret = z.string();
  server.registerTool("test_action", { inputSchema: { secret } }, async () => {
    const span = Sentry.getActiveSpan();
    observedTrace = span?.spanContext().traceId;
    const scope = Sentry.getIsolationScope();
    observedTags = scope.getScopeData().tags;
    const error = new Error("Handled tool failed /Users/alice/private.log");
    captureServerError(error, "test_action");
    return { isError: true, content: [{ type: "text", text: "PRIVATE_TOOL_RESULT" }] };
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  const client = new Client({ name: "test-client", version: "1" });
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const traceId = "1234567890abcdef1234567890abcdef";
  const parentId = "1234567890abcdef";
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_TOOL_ARGUMENT" }, _meta: {
    "sentry-trace": `${traceId}-${parentId}-1`,
    [TELEMETRY_META_KEY]: { surface: "logs", layout: "both", view: "workspace", device_platform: "ios", device_kind: "physical", user: "PRIVATE_USER", logs: "PRIVATE_LOGS", component: "spoofed" },
  } });
  assert.equal(observedTrace, traceId);
  assert.equal(observedTags?.surface, "logs");
  assert.equal(observedTags?.layout, "both");
  assert.equal(observedTags?.user, undefined);
  assert.equal(observedTags?.component, undefined);
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_RECORDING_ARGUMENT" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "recording", view: "recording", recordingId: "PRIVATE_RECORDING_ID" },
  } });
  assert.equal(observedTags?.surface, "recording");
  assert.equal(observedTags?.view, "recording");
  assert.equal(observedTags?.recordingId, undefined);
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_COMPARISON_ARGUMENT" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "comparison", view: "comparison", device_platform: "mixed", device_kind: "none", recordingIds: ["PRIVATE_RUN_A", "PRIVATE_RUN_B"] },
  } });
  assert.equal(observedTags?.surface, "comparison");
  assert.equal(observedTags?.view, "comparison");
  assert.equal(observedTags?.device_platform, "mixed");
  assert.equal(observedTags?.device_kind, "none");
  assert.equal(observedTags?.recordingIds, undefined);
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_APP_FLOW_ARGUMENT" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "app-flow", view: "workspace", projectPath: "PRIVATE_PROJECT_PATH", runId: "PRIVATE_RUN_ID" },
  } });
  assert.equal(observedTags?.surface, "app-flow");
  assert.equal(observedTags?.projectPath, undefined);
  assert.equal(observedTags?.runId, undefined);
  // TraceSift is its own workspace surface; its attribution must survive the metadata allowlist.
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_PROFILE_PATH" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "tracesift", view: "tracesift", profilePath: "PRIVATE_PROFILE_PATH" },
  } });
  assert.equal(observedTags?.surface, "tracesift");
  assert.equal(observedTags?.view, "tracesift");
  assert.equal(observedTags?.profilePath, undefined);
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_APP_INTEL_QUERY" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "app-intel", view: "workspace", projectPath: "/Users/alice/private-app", screen: "PRIVATE_SCREEN" },
  } });
  assert.equal(observedTags?.surface, "app-intel");
  assert.equal(observedTags?.view, "workspace");
  assert.equal(observedTags?.projectPath, undefined);
  assert.equal(observedTags?.screen, undefined);
  // Every host shares this server, so a known host value survives the allowlist; anything else is dropped.
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_HOST_ARGUMENT" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "logs", view: "workspace", host: "claude" },
  } });
  assert.equal(observedTags?.host, "claude");
  await client.callTool({ name: "test_action", arguments: { secret: "PRIVATE_HOST_ARGUMENT" }, _meta: {
    [TELEMETRY_META_KEY]: { surface: "logs", view: "workspace", host: "PRIVATE_HOST" },
  } });
  assert.equal(observedTags?.host, undefined);
  await Sentry.flush();
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "PRIVATE_", false);
  contains(encoded, "alice", false);
  contains(encoded, traceId);
  contains(encoded, "Handled tool failed");
  const eventItems = envelopes.flatMap(envelope => envelope[1]);
  const errors = eventItems.filter(item => item[0].type === "event");
  // One handled failure per tool call above: logs, recording, comparison, App Flow,
  // TraceSift, App Intelligence and two host checks.
  assert.equal(errors.length, 8);
  const unavailable = new SimulatorUnavailableError("Expected stopped simulator");
  captureServerError(unavailable, "expected");
  await Sentry.flush();
  const afterItems = envelopes.flatMap(envelope => envelope[1]);
  const afterErrors = afterItems.filter(item => item[0].type === "event");
  assert.equal(afterErrors.length, 8);
});

test("error filters retain only generated identity while metrics and spans omit user dimensions", async () => {
  const userId = "anon_0123456789abcdef0123456789abcdef";
  const sessionId = "run_1234567890abcdef1234567890abcdef";
  const filtered = scrubErrorEvent({
    user: { id: userId, email: "private@example.com", username: "private-name", ip_address: "127.0.0.1", extra: "private-account" },
    tags: { telemetry_session: sessionId, surface: "logs" },
  });
  assert.deepEqual(filtered.user, { id: userId });
  assert.equal(filtered.tags?.telemetry_session, sessionId);
  const rejected = scrubErrorEvent({ user: { id: "private-account" }, tags: { telemetry_session: "private-thread" } });
  assert.equal(rejected.user, undefined);
  assert.equal(rejected.tags?.telemetry_session, undefined);
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    initialScope: { user: { id: userId }, tags: { telemetry_session: sessionId } },
    beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const error = new Error("Anonymous identity test");
  captureServerError(error, "identity.test");
  Sentry.metrics.count("identity.test", 1, { attributes: { surface: "logs", telemetry_session: sessionId } });
  await Sentry.close();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const errors = items.filter(item => item[0].type === "event");
  assert.equal(errors.length, 1);
  const encodedError = JSON.stringify(errors[0]);
  contains(encodedError, userId);
  contains(encodedError, sessionId);
  const metrics = items.filter(item => item[0].type === "trace_metric");
  assert.ok(metrics.length > 0);
  const encodedMetrics = JSON.stringify(metrics);
  contains(encodedMetrics, userId, false);
  contains(encodedMetrics, sessionId, false);
  const span = scrubSpan({ trace_id: "1".repeat(32), span_id: "2".repeat(16), name: "identity.test", start_timestamp: 1, timestamp: 2,
    attributes: { "user.id": userId, "user.email": "private@example.com", "session.id": sessionId, telemetry_session: sessionId, surface: "logs" } });
  assert.deepEqual(span.attributes, { surface: "logs" });
});

test("native device picker measures preparation and outcomes without private form content", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const server = new McpServer({ name: "picker-telemetry", version: "1" });
  let answer: OpenAIFormResult = { action: "accept", content: { device: "device-1" } };
  registerDeviceChoiceTools(server, { async elicitInput() { return answer; } }, {
    async simulators() { throw new Error("PRIVATE unrelated discovery"); },
    async physicalIos() { throw new Error("PRIVATE unrelated discovery"); },
    async android() { return { connected: true, managed: false, baseUrl: "", devices: [
      { udid: "PRIVATE_SERIAL", name: "PRIVATE_DEVICE_NAME", runtime: "Android", state: "Booted", platform: "android", kind: "physical" },
    ] }; },
  }, "openai");
  const client = new Client({ name: "picker-host", version: "1" }, { capabilities: { extensions: { "openai/elicitation": { form: {} } } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const arguments_ = { selectionMode: "single", message: "PRIVATE_QUESTION", context: "PRIVATE_OPERATION", devices: [
    { platform: "android", kind: "physical", deviceId: "PRIVATE_SERIAL", appName: "PRIVATE_APP" },
  ] };
  for (const action of ["accept", "cancel", "decline"] as const) {
    answer = action === "accept" ? { action, content: { device: "device-1" } } : { action };
    const result = await client.callTool({ name: "mobile_choose_devices", arguments: arguments_ });
    assert.equal(result.isError, undefined);
  }
  answer = { action: "accept", content: { device: "not-offered" } };
  const invalid = await client.callTool({ name: "mobile_choose_devices", arguments: arguments_ });
  assert.equal(invalid.isError, true);
  await Sentry.close();
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "device_picker.prepare");
  contains(encoded, "device_picker.result");
  contains(encoded, "device_picker.selected");
  contains(encoded, "PRIVATE", false);
  contains(encoded, "device-1", false);
  contains(encoded, "selection_mode");
  contains(encoded, "openai");
  contains(encoded, "millisecond");
  const items = envelopes.flatMap(envelope => envelope[1]);
  const errors = items.filter(item => item[0].type === "event");
  assert.equal(errors.length, 0, "Expected stale/invalid device responses do not produce issues.");
});

test("physical iOS discovery accepts an unreported transport and reports malformed responses once without device values", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const source = {
    identifier: "11111111-1111-4111-8111-111111111111",
    properties: {
      hardware: { udid: "PRIVATE_DEVICE", marketingName: "iPhone", productType: "iPhone18,1", reality: "physical", platform: "iOS" },
      state: { name: "PRIVATE_DEVICE_NAME" }, software: { osVersionNumber: { stringValue: "27.0.1" } },
      connection: { state: "unavailable", pairingState: "paired" },
    },
  };
  const payload = { info: { jsonVersion: 5, outcome: "success" }, result: { devices: [source] } };
  const server = new McpServer({ name: "ios-discovery-telemetry", version: "1" });
  instrumentMcpServer(server);
  let olderXcode = false;
  registerIosDeviceTools(server, async () => {
    const stdout = JSON.stringify(payload);
    const run = async () => {
      if (olderXcode) throw Object.assign(new Error("Command failed"), { code: 64, stdout: "", stderr: "Error: Unknown option '--omit-deprecated-fields-in-json'\n" });
      return { stdout };
    };
    return listIosDevices(undefined, run, async () => []);
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const request = { name: "mobile_list_ios_devices", arguments: {} };
  const unavailable = await client.callTool(request);
  assert.equal(unavailable.isError, undefined);
  olderXcode = true;
  const older = await client.callTool(request);
  assert.equal(older.isError, undefined);
  olderXcode = false;
  await Sentry.flush();
  const beforeItems = envelopes.flatMap(envelope => envelope[1]);
  const beforeEvents = beforeItems.filter(item => item[0].type === "event");
  assert.equal(beforeEvents.length, 0);

  Reflect.deleteProperty(source.properties.state, "name");
  const malformed = await client.callTool(request);
  assert.equal(malformed.isError, true);
  const repeated = await client.callTool(request);
  assert.equal(repeated.isError, true);
  await Sentry.flush();
  const afterItems = envelopes.flatMap(envelope => envelope[1]);
  const afterEvents = afterItems.filter(item => item[0].type === "event");
  assert.equal(afterEvents.length, 1);
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "ios.devices.discovery");
  contains(encoded, "server.error.repeated");
  contains(encoded, "PRIVATE", false);
  contains(encoded, source.identifier, false);

  source.properties.state.name = "PRIVATE_DEVICE_NAME";
  await client.callTool(request);
  Reflect.deleteProperty(source.properties.state, "name");
  await client.callTool(request);
  await Sentry.flush();
  const recoveredItems = envelopes.flatMap(envelope => envelope[1]);
  const recoveredEvents = recoveredItems.filter(item => item[0].type === "event");
  assert.equal(recoveredEvents.length, 2);
});

test("storage measurements count owned files without following external symlinks", async t => {
  const temporary = tmpdir();
  const prefix = join(temporary, "mobile-dev-storage-test-");
  const directory = await mkdtemp(prefix);
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  const owned = join(directory, "owned");
  const nested = join(owned, "nested");
  await mkdir(nested, { recursive: true });
  const first = join(owned, "one");
  const second = join(nested, "two");
  await writeFile(first, "123");
  await writeFile(second, "12345");
  const external = join(directory, "external");
  await writeFile(external, "external private data");
  const link = join(owned, "link");
  await symlink(external, link);
  const bytes = await directoryBytes(owned);
  assert.equal(bytes, 8);
  const missing = join(directory, "missing");
  const absentBytes = await directoryBytes(missing);
  assert.equal(absentBytes, 0);
});

test("Node runtime metrics report CPU, memory and event-loop measurements with component labels", async t => {
  const envelopes: Envelope[] = [];
  const runtimeMetrics = Sentry.nodeRuntimeMetricsIntegration({ collectionIntervalMs: 1000, collect: { memExternal: true } });
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false,
    integrations: [runtimeMetrics],
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  Sentry.setAttribute("component", "server");
  await new Promise(resolve => { setTimeout(resolve, 1100); });
  await Sentry.flush();
  const encoded = JSON.stringify(envelopes);
  for (const name of ["node.runtime.cpu.utilization", "node.runtime.mem.rss", "node.runtime.mem.heap_used", "node.runtime.mem.external", "node.runtime.mem.array_buffers", "node.runtime.event_loop.delay.p99", "node.runtime.event_loop.utilization"]) {
    contains(encoded, name);
  }
  contains(encoded, '"component":{"value":"server"');
});

test("definition failure tags survive Sentry scrubbing with surface, release and anonymous attribution", async t => {
  const { parseDefinitionDiagnostic, setDefinitionDiagnostic } = await import("../../shared/src/simulator-definition-diagnostics.ts");
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent,
    environment: "release", release: "mobile-dev@definition-test",
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const error = new Error("Baguette returned HTTP 404 for /simulators/B5C969F6-58A4-4C31-AB12-FB9E56D681DE/definition.json.");
  const diagnostic = parseDefinitionDiagnostic({ definition_diagnostic: {
    schema: "1", stage: "chrome_parse", failure: "invalid", model: "iPhone 17", runtime: "iOS 27.0",
    state: "Booted", panel: "primary", xcode_version: "27.0", private: "PRIVATE_RESPONSE",
  } });
  diagnostic.deviceAfter = "Booted";
  setDefinitionDiagnostic(error, diagnostic);
  const userId = "anon_" + "a".repeat(32);
  Sentry.withScope(scope => {
    scope.setTag("surface", "simulator");
    scope.setUser({ id: userId });
    captureServerError(error, "simulator.tool");
  });
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 1);
  const encoded = JSON.stringify(events[0]);
  for (const expected of ["chrome_parse", "invalid", "iPhone 17", "simulator", "release", "mobile-dev@definition-test"]) contains(encoded, expected);
  contains(encoded, "PRIVATE_", false);
  contains(encoded, "B5C969F6", false);
  contains(encoded, userId);
});

test("MCP reporting retains original failures once and keeps unowned protocol and transport errors", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release",
    beforeSend: scrubErrorEvent, beforeSendSpan: scrubSpan,
    tracesSampler: context => sampleTrace(context.name, context.inheritOrSampleWith),
    initialScope: { user: { id: "anon_0123456789abcdef0123456789abcdef" }, tags: { telemetry_session: "run_1234567890abcdef1234567890abcdef" } },
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const server = new McpServer({ name: "reporting-test", version: "1" });
  instrumentMcpServer(server);
  server.registerResource("unexpected", "logs://unexpected", {}, async () => { throw new Error("Unexpected resource failure"); });
  server.registerResource("expiry", "logs://expiry", {}, async () => { throw new ExpectedOperationError("session_expired", "This log session expired or closed."); });
  server.registerResource("unavailable", "logs://unavailable", {}, async () => { throw new SimulatorUnavailableError("Expected unavailable device"); });
  const numberSchema = z.number();
  server.registerResource("input", "logs://input", {}, async () => { parseResourceInput(numberSchema, "PRIVATE_INPUT"); return { contents: [] }; });
  server.registerResource("response", "logs://response", {}, async () => { numberSchema.parse("PRIVATE_RESPONSE"); return { contents: [] }; });
  server.registerResource("primitive", "logs://primitive", {}, async () => { throw "Plain thrown failure"; });
  server.registerTool("guarded", {}, async () => {
    const error = new Error("Guarded failure");
    captureServerError(error, "guarded");
    return { isError: true, content: [] };
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const reads = ["unexpected", "expiry", "unavailable", "input", "response", "primitive"].map(name => client.readResource({ uri: `logs://${name}` }));
  const results = await Promise.allSettled(reads);
  const rejected = results.every(result => result.status === "rejected");
  assert.equal(rejected, true);
  await client.callTool({ name: "guarded" });
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const eventItems = items.filter(item => item[0].type === "event");
  const events = eventItems.map(item => item[1]);
  assert.equal(events.length, 4);
  const encoded = JSON.stringify(events);
  contains(encoded, "Unexpected resource failure");
  contains(encoded, "ZodError");
  contains(encoded, "Guarded failure");
  contains(encoded, "JsonRpcError", false);
  contains(encoded, "session expired", false);
  contains(encoded, "PRIVATE", false);
  contains(encoded, '"environment":"release"');
  contains(encoded, '"user":{"id":"anon_0123456789abcdef0123456789abcdef"}');
  contains(encoded, '"operation":"resources.read"');
  const spans = items.filter(item => item[0].type === "span");
  const encodedSpans = JSON.stringify(spans);
  contains(encodedSpans, "resources/read", false);
  await serverTransport.send({ jsonrpc: "2.0", id: 123456, error: { code: -32603, message: "Unowned protocol failure" } });
  const transportFailure = new Error("Unexpected transport failure");
  serverTransport.onerror?.(transportFailure);
  await Sentry.flush();
  const afterItems = envelopes.flatMap(envelope => envelope[1]);
  const afterEvents = afterItems.filter(item => item[0].type === "event");
  assert.equal(afterEvents.length, 6);
  const after = JSON.stringify(afterEvents);
  contains(after, "Unowned protocol failure");
  contains(after, "Unexpected transport failure");
});

test("discovery reports the first failure per episode and counts repeated and expected outcomes", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const server = new McpServer({ name: "discovery-reporting-test", version: "1" });
  instrumentMcpServer(server);
  let outcome = "timeout";
  registerDeviceAppsTool(server, async () => {
    if (outcome === "ready") return { apps: [], foregroundApp: null };
    if (outcome === "offline") throw new ExpectedOperationError("device_unavailable", "Device offline");
    const error = new Error(`Discovery ${outcome}`);
    if (outcome === "timeout") error.name = "TimeoutError";
    throw error;
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const request = { name: "mobile_performance_sources", arguments: { platform: "android", deviceId: "PRIVATE_DEVICE" } };
  for (const next of ["timeout", "timeout", "different", "ready", "timeout", "offline"]) {
    outcome = next;
    await client.callTool(request);
  }
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 3);
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "server.error.repeated");
  contains(encoded, "server.error.outcome");
  contains(encoded, "device_unavailable");
  contains(encoded, "PRIVATE_DEVICE", false);
  const capturedEvents = JSON.stringify(events);
  contains(capturedEvents, "Device offline", false);
});

test("physical iOS frames accept profiles without represented models, report a failed render once across reconnects, and count a missing model as expected", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const phone: PhysicalIosDevice = {
    udid: "00008150-0000111122223333", coreDeviceId: "11111111-1111-4111-8111-111111111111", name: "PRIVATE_DEVICE_NAME", model: "iPhone 17 Pro",
    productType: "iPhone18,1", state: "connected", runtime: "iOS 27.0", platform: "ios", kind: "physical", transportType: "wired", pairingState: "paired",
  };
  const unknownPhone: PhysicalIosDevice = { ...phone, udid: "00008150-0000444455556666", productType: "iPhone99,1" };
  const renders: string[] = [];
  const readBezel = createPhysicalIosBezelReader(async (file, args) => {
    const output = (value: unknown) => ({ stdout: Buffer.from(JSON.stringify(value)) });
    if (file === "/usr/bin/xcrun") return output({ devicetypes: [{ name: "iPhone 17 Pro", modelIdentifier: "iPhone18,1", bundlePath: "/PRIVATE_XCODE/iPhone 17 Pro.simdevicetype" }] });
    // Older profiles omit representedModelIdentifiers.
    if (file === "/usr/bin/plutil") return output({});
    renders.push(args[1]);
    throw new Error("Device frame layout failed");
  }, async () => ({}));
  const sessions = new IosMirrorSessions(async () => ({
    async read() { return { generation: 1, sequence: 1, dropped: 0, frames: [] }; }, async touch() {}, async reset() {}, async close() {},
  }));
  const server = new McpServer({ name: "bezel-reporting-test", version: "1" });
  instrumentMcpServer(server);
  const close = registerIosMirrorTools(server, "ui://test/app", sessions, async () => [phone, unknownPhone], readBezel);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  t.after(async () => { await close(); await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  for (let reconnect = 0; reconnect < 3; reconnect++) {
    const opened = await client.callTool({ name: "mobile_ios_mirror_session", arguments: { udid: phone.udid } });
    assert.equal(opened.isError, undefined);
    assert.equal(opened._meta?.bezel, undefined);
  }
  assert.deepEqual(renders, ["layout"]);
  const unframed = await client.callTool({ name: "mobile_ios_mirror_session", arguments: { udid: unknownPhone.udid } });
  assert.equal(unframed.isError, undefined);
  assert.equal(unframed._meta?.bezel, undefined);
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 1);
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "ios-mirror.bezel");
  contains(encoded, '"outcome":{"value":"unsupported_platform"');
  contains(encoded, "Xcode has no Apple device frame", false);
  contains(encoded, "Device frame layout failed");
  contains(encoded, "representedModelIdentifiers", false);
  contains(encoded, "PRIVATE", false);
});

test("an episode's report goes to the first capture site that sends it, and repeats are only counted", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(() => Sentry.close());
  const episodes = new FailureEpisodes();
  const failure = () => {
    const error = new Error("Cannot reach Baguette at http://127.0.0.1:1. Baguette returned HTTP 500 for /simulators.json.");
    deferEpisodeReport(error, () => episodes.shouldReport("start", error.message));
    return error;
  };
  // A cancelled caller and one that only logs the failure don't use up the episode's report.
  const controller = new AbortController();
  controller.abort();
  captureServerError(failure(), "simulator.tool", { signal: controller.signal });
  failure();
  const first = failure();
  captureServerError(first, "simulator.tool");
  // A caller that joined the same start shares its error.
  captureServerError(first, "simulator.tool");
  captureServerError(failure(), "simulator.tool");
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 1);
  const sent = JSON.stringify(envelopes);
  contains(sent, "server.error.repeated");
  contains(sent, '"outcome":{"value":"cancelled"');
});

test("failure episode memory is bounded and inactivity starts a new episode", () => {
  const episodes = new FailureEpisodes();
  const first = episodes.shouldReport("a", "first", 0);
  const repeated = episodes.shouldReport("a", "first", 1);
  const changed = episodes.shouldReport("a", "changed", 2);
  const inactive = episodes.shouldReport("a", "changed", 300002);
  assert.equal(first, true);
  assert.equal(repeated, false);
  assert.equal(changed, true);
  assert.equal(inactive, true);
  episodes.recover("a");
  const recovered = episodes.shouldReport("a", "changed", 300003);
  assert.equal(recovered, true);
  for (let index = 0; index < 64; index++) {
    const key = String(index);
    episodes.shouldReport(key, "failure", 300004);
  }
  const evicted = episodes.shouldReport("a", "changed", 300005);
  assert.equal(evicted, true);
  episodes.clear();
  const cleared = episodes.shouldReport("a", "changed", 300006);
  assert.equal(cleared, true);
});

test("Android startup diagnostics retain stage, device state and anonymous error attribution without private content", async t => {
  const { recordAndroidStartupStages, recordAndroidStartupContext, recordAndroidStartupDeviceState, recordAndroidBackendStop } = await import("../src/telemetry.ts");
  const { setAndroidStartupDiagnostic } = await import("../../shared/src/android-startup-diagnostics.ts");
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release", release: "mobile-dev@test",
    beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    initialScope: { user: { id: "anon_0123456789abcdef0123456789abcdef" }, tags: { telemetry_session: "run_0123456789abcdef0123456789abcdef", device_platform: "ios", device_kind: "simulator" } },
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const context = { deviceKind: "physical", transport: "localNetwork", stateBefore: "online", activeBackends: 2, stoppingBackends: 1, startingBackends: 1 } as const;
  const failure = { stage: "socket-poll", outcome: "timeout" } as const;
  recordAndroidStartupContext(context);
  recordAndroidStartupStages({
    type: "mobile-dev/android-startup-complete", outcome: "failed", failedStage: failure.stage, failure: failure.outcome,
    stages: [{ stage: "socket-poll", samples: 2, totalMs: 2200, maxMs: 2000, timedSamples: 2, spawnedSamples: 2, queueMs: 20, executionMs: 2180, outcomes: { ok: 1, timeout: 1 } }],
  }, context);
  recordAndroidStartupDeviceState("offline", 5, context, failure);
  recordAndroidBackendStop(80, context);
  const error = new Error("Android backend startup failed");
  setAndroidStartupDiagnostic(error, failure, context);
  captureServerError(error, "android.tool");
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const name of ["stage.mean", "stage.max", "stage.outcomes", "queue.mean", "execution.mean", "execution.spawned", "device_state.samples", "active_backends", "stopping_backends", "in_flight"]) contains(sent, `android.backend.startup.${name}`);
  contains(sent, "android.backend.process_shutdown.duration");
  contains(sent, "android_startup_stage");
  contains(sent, "socket-poll");
  contains(sent, "android_device_state_after");
  contains(sent, "offline");
  contains(sent, '"device_platform":"android"');
  contains(sent, '"device_kind":"physical"');
  contains(sent, "anon_0123456789abcdef0123456789abcdef");
  contains(sent, "mobile-dev@test");
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  process.env.MOBILE_DEV_TELEMETRY = "off";
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
  });
  recordAndroidStartupContext(context);
  recordAndroidStartupDeviceState("offline", 5, context, failure);
  recordAndroidBackendStop(80, context);
  recordAndroidStartupStages({ type: "mobile-dev/android-startup-complete", outcome: "ready", stages: [] }, context);
  await Sentry.flush();
  const afterOptOut = JSON.stringify(envelopes);
  assert.equal(afterOptOut, sent);
});

test("missing bundled runtimes report the runtime and install integrity with anonymous attribution", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release", release: "mobile-dev@test", beforeSend: scrubErrorEvent,
    initialScope: { user: { id: "anon_0123456789abcdef0123456789abcdef" } },
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  captureServerError(new MissingRuntimeError("serve-emu"), "android.tool");
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  for (const fragment of ['"install_integrity":"incomplete"', '"bundled_runtime":"serve-emu"', '"operation":"android.tool"', "anon_0123456789abcdef0123456789abcdef", "mobile-dev@test"]) contains(sent, fragment);
});

test("resource teardown is classified before automatic SDK capture", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const server = new McpServer({ name: "cancel-reporting-test", version: "1" });
  instrumentMcpServer(server);
  let started: () => void = () => {};
  const opening = new Promise<void>(resolve => { started = resolve; });
  server.registerResource("cancel", "logs://cancel", {}, async (_uri, extra) => {
    await new Promise<void>((_resolve, reject) => {
      extra.signal.addEventListener("abort", () => {
        const error = new Error("Deliberate teardown rejected the active read");
        reject(error);
      }, { once: true });
      started();
    });
    return { contents: [] };
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  installTracePropagation(serverTransport);
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const abort = new AbortController();
  const pending = client.readResource({ uri: "logs://cancel" }, { signal: abort.signal });
  const rejection = assert.rejects(pending);
  await opening;
  abort.abort();
  await rejection;
  await new Promise<void>(resolve => setImmediate(resolve));
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 0);
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "server.error.outcome");
  contains(encoded, "cancelled");
  contains(encoded, "Deliberate teardown", false);
});

test("cancelled stream requests close late sessions while delivered sessions remain open", async t => {
  const closed: string[] = [];
  const server = new McpServer({ name: "stream-cancellation-test", version: "1" });
  let finishOpen: (id: string) => void = () => {};
  let started: () => void = () => {};
  let settled: () => void = () => {};
  const opening = new Promise<string>(resolve => { finishOpen = resolve; });
  const startedOpening = new Promise<void>(resolve => { started = resolve; });
  const cancelledOpeningSettled = new Promise<void>(resolve => { settled = resolve; });
  server.registerTool("late", { inputSchema: {} }, async (_input, context) => {
    try {
      await openRequestSession(context.signal, () => { started(); return opening; }, id => { closed.push(id); });
      return { content: [] };
    } finally { settled(); }
  });
  server.registerTool("ready", { inputSchema: {} }, async (_input, context) => {
    const id = await openRequestSession(context.signal, async () => "delivered", id => { closed.push(id); });
    return { content: [{ type: "text", text: id }] };
  });
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let failResponse = false;
  const send = serverTransport.send.bind(serverTransport);
  serverTransport.send = async (message, options) => {
    if (failResponse && "result" in message) throw new Error("Test response delivery failed");
    await send(message, options);
  };
  installTracePropagation(serverTransport);
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const abort = new AbortController();
  const pending = client.callTool({ name: "late", arguments: {} }, undefined, { signal: abort.signal });
  const rejection = assert.rejects(pending);
  await startedOpening;
  abort.abort();
  await rejection;
  finishOpen("late");
  await cancelledOpeningSettled;
  assert.deepEqual(closed, ["late"]);
  const delivered = new AbortController();
  const result = await client.callTool({ name: "ready", arguments: {} }, undefined, { signal: delivered.signal });
  assert.equal(result.isError, undefined);
  delivered.abort();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(closed, ["late"]);
  let failed: () => void = () => {};
  const failedResponse = new Promise<void>(resolve => { failed = resolve; });
  server.server.onerror = () => { failed(); };
  failResponse = true;
  const failedAbort = new AbortController();
  const failedCall = client.callTool({ name: "ready", arguments: {} }, undefined, { signal: failedAbort.signal });
  const failedRejection = assert.rejects(failedCall);
  await failedResponse;
  assert.deepEqual(closed, ["late", "delivered"]);
  failedAbort.abort();
  await failedRejection;
});

test("cancellation during stream response preparation closes the session and retains cleanup failures", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const closed: string[] = [];
  const prepared = new AbortController();
  const id = await openRequestSession(prepared.signal, async () => "prepared", id => { closed.push(id); });
  assert.equal(id, "prepared");
  prepared.abort();
  assert.deepEqual(closed, ["prepared"]);
  const late = new AbortController();
  const opening = openRequestSession(late.signal, async () => { late.abort(); return "late"; }, () => {
    throw new Error("Unexpected stream cleanup failure");
  });
  await assert.rejects(opening, { outcome: "cancelled" });
  const alreadyCancelled = new AbortController();
  alreadyCancelled.abort();
  let opened = false;
  const prevented = openRequestSession(alreadyCancelled.signal, async () => { opened = true; return "unexpected"; }, () => {});
  await assert.rejects(prevented, { name: "AbortError" });
  assert.equal(opened, false);
  await Sentry.flush();
  const items = envelopes.flatMap(envelope => envelope[1]);
  const events = items.filter(item => item[0].type === "event");
  assert.equal(events.length, 1);
  const encoded = JSON.stringify(events);
  contains(encoded, "stream.cancel_cleanup");
  contains(encoded, "Unexpected stream cleanup failure");
});

test("app flow runtime metrics report settle, verify and navigate with bounded attributes and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  t.after(() => { delete process.env.MOBILE_DEV_TELEMETRY; });

  // The three measurements the Fast reach path adds, plus the command series Step 6 extends with a
  // new operation rather than a new name — the legacy and fast nav-state reads stay comparable.
  recordRuntimeTiming("app_flow.runtime.settle", 340, { stop: "stable-not-quiet" });
  recordRuntimeTiming("app_flow.runtime.verify", 21, { path: "runtime", verdict: "match" });
  recordRuntimeCount("app_flow.runtime.navigate", { outcome: "nested" });
  recordRuntimeTiming("app_flow.runtime.command", 118, { operation: "nav-state" });
  await Sentry.flush();
  const emitted = JSON.stringify(envelopes);
  for (const name of ["app_flow.runtime.settle", "app_flow.runtime.verify", "app_flow.runtime.navigate", "app_flow.runtime.command"]) contains(emitted, name);
  contains(emitted, "millisecond");
  contains(emitted, '"surface":{"value":"app-flow"');
  contains(emitted, '"device_platform":{"value":"ios"');
  contains(emitted, '"stop":{"value":"stable-not-quiet"');
  contains(emitted, '"path":{"value":"runtime"');
  contains(emitted, '"verdict":{"value":"match"');
  contains(emitted, '"outcome":{"value":"nested"');
  contains(emitted, '"operation":{"value":"nav-state"');
  // Product data a reader might expect to find alongside a route measurement, and which these
  // series must never carry: unbounded route names and node ids.
  contains(emitted, "HomeTab/Profile", false);

  const before = JSON.stringify(envelopes);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordRuntimeTiming("app_flow.runtime.settle", 900, { stop: "timeout" });
  recordRuntimeTiming("app_flow.runtime.verify", 2500, { path: "judge", verdict: "mismatch" });
  recordRuntimeCount("app_flow.runtime.navigate", { outcome: "refused" });
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), before, "Opt-out silences every app-flow runtime metric.");
});

test("runtime replay reports a closed outcome and carries no route, node or parameter", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  t.after(() => { delete process.env.MOBILE_DEV_TELEMETRY; });

  // The two names runtime replay adds. Everything else it spends — the handshake, the dispatch,
  // the settle — is billed to the Fast series above, which is what keeps a replay's runtime cost
  // comparable with a sweep's instead of arriving under names of its own.
  recordRuntimeCount("app_flow.runtime_replay", { outcome: "unresolved-params" });
  recordRuntimeTiming("app_flow.runtime_replay.duration", 4_210, { outcome: "ok" });
  await Sentry.flush();
  const emitted = JSON.stringify(envelopes);
  contains(emitted, "app_flow.runtime_replay");
  contains(emitted, "app_flow.runtime_replay.duration");
  contains(emitted, "millisecond");
  contains(emitted, '"surface":{"value":"app-flow"');
  contains(emitted, '"outcome":{"value":"unresolved-params"');
  contains(emitted, '"outcome":{"value":"ok"');
  // What a replay knows and must never send: the screen it was asked for, the route it dispatched
  // and the parameter value it dispatched with. The param store refuses to log values for the
  // same reason, and the dispatch reason stays in the local console line and on the node.
  contains(emitted, "HomeTab/Profile", false);
  contains(emitted, "/user/", false);
  contains(emitted, "alice.test", false);

  const before = JSON.stringify(envelopes);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordRuntimeCount("app_flow.runtime_replay", { outcome: "refused" });
  recordRuntimeTiming("app_flow.runtime_replay.duration", 90, { outcome: "refused" });
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), before, "Opt-out silences runtime replay too.");
});

test("explore-ui presentation metrics carry a closed outcome/kind pair and honor opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  t.after(() => { delete process.env.MOBILE_DEV_TELEMETRY; });

  // One measurement per opened presentation, one per pass, and one bounded count of the bindings
  // Metro's source maps could not resolve — never one per poll and never one per binding.
  recordRuntimeTiming("app_flow.runtime.presentation", 412, { outcome: "captured", kind: "state" });
  recordRuntimeTiming("app_flow.runtime.presentation", 2100, { outcome: "failed", kind: "control" });
  recordRuntimeTiming("app_flow.runtime.presentation_pass", 9400, { outcome: "completed" });
  recordRuntimeTiming("app_flow.runtime.presentation_open_session", 640, { outcome: "ready" });
  recordRuntimeAmount("app_flow.runtime.presentation_unbound", 7, { stage: "configure" });
  recordRuntimeAmount("app_flow.runtime.presentation_refused", 3, { stage: "list", reason: "unbound" });
  await Sentry.flush();
  const emitted = JSON.stringify(envelopes);
  for (const name of ["app_flow.runtime.presentation", "app_flow.runtime.presentation_pass", "app_flow.runtime.presentation_open_session", "app_flow.runtime.presentation_unbound", "app_flow.runtime.presentation_refused"]) contains(emitted, name);
  contains(emitted, '"reason":{"value":"unbound"');
  contains(emitted, "millisecond");
  contains(emitted, '"surface":{"value":"app-flow"');
  contains(emitted, '"outcome":{"value":"captured"');
  contains(emitted, '"kind":{"value":"control"');
  contains(emitted, '"stage":{"value":"configure"');
  // Product detail these series must never carry: the screen, the recipe, the component it opens.
  contains(emitted, "SettingsSheet", false);
  contains(emitted, "HomeTab/Home", false);
  contains(emitted, "src/Screen.tsx", false);

  const before = JSON.stringify(envelopes);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordRuntimeTiming("app_flow.runtime.presentation", 50, { outcome: "captured", kind: "mount" });
  recordRuntimeTiming("app_flow.runtime.presentation_pass", 60, { outcome: "failed" });
  recordRuntimeTiming("app_flow.runtime.presentation_open_session", 60, { outcome: "unavailable" });
  recordRuntimeAmount("app_flow.runtime.presentation_unbound", 3, { stage: "configure" });
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), before, "Opt-out silences every explore-ui metric.");
});

test("the sweep's in-line UI-state capture emits the same app-flow series, attributed to the sweep and free of screen names", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  t.after(async () => { await Sentry.close(); });
  const { createSweepUiStateCapturer } = await import("../src/app-flow/explore-ui.ts");
  const capturer = createSweepUiStateCapturer({
    note() {},
    open: async () => ({
      catalog: { states: [], actions: [{ id: "open-1", name: "SettingsSheet", file: "src/Screen.tsx", line: 1, owner: "S", component: "B", prop: "p", effect: { kind: "state", site: "s", path: [], value: true } }] },
      ports: {
        runtime: {
          async setup() { return { ok: true, bindings: 1, matched: 1 }; },
          async configure() { return { configured: 0 }; },
          async list() { return { available: [{ id: "open-1", kind: "state" }], unavailable: 0 }; },
          async open() { return { ok: true, kind: "state", checkpoint: 1 }; },
          async rollback() { return { ok: true, checkpoint: 0 }; },
        },
        async bind() { return []; }, async settle() {}, async screenshot(slug: string) { return `screens/${slug}.png`; }, emit() {},
      },
    } as never),
  });
  await capturer.capture({ id: "HomeTab/Home", slug: "home" });
  await Sentry.flush();
  const emitted = JSON.stringify(envelopes);
  for (const name of ["app_flow.runtime.presentation", "app_flow.runtime.presentation_pass", "app_flow.runtime.presentation_open_session", "app_flow.runtime.presentation_unbound"]) contains(emitted, name);
  contains(emitted, '"surface":{"value":"app-flow"');
  contains(emitted, '"outcome":{"value":"completed"');
  contains(emitted, '"outcome":{"value":"ready"');
  contains(emitted, "SettingsSheet", false);
  contains(emitted, "HomeTab/Home", false);
  contains(emitted, "home_state_open_1", false);
});

test("app control reports how unexpected commands failed without command output and skips expected outcomes", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release", beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const run = async (_file: string, args: string[]) => {
    const command = args.join(" ");
    if (command.includes("openurl")) throw Object.assign(new Error(`Command failed: xcrun simctl ${command}`), { code: 1, stderr: "PRIVATE_FAILURE for myapp://PRIVATE_ROUTE", stdout: "" });
    if (command.includes("privacy")) throw Object.assign(new Error(`Command failed: xcrun simctl ${command}`), { killed: true, signal: "SIGTERM", code: null, stderr: "", stdout: "" });
    if (command.includes("terminate")) throw Object.assign(new Error("Command failed"), { code: 149, stderr: "Unable to lookup in current state: Shutting Down", stdout: "" });
    if (command.includes("get-app-locales")) return "PRIVATE_LOCALE_OUTPUT";
    throw Object.assign(new Error("Command failed"), { code: 4, stderr: "FBSOpenApplicationServiceErrorDomain PRIVATE_BUNDLE", stdout: "" });
  };
  const server = new McpServer({ name: "app-control-telemetry", version: "1" });
  instrumentMcpServer(server);
  registerAppControlTools(server, createDrivers({ run, readBinary: async () => Buffer.alloc(0), adb: async () => "adb", aapt2: async () => null, platform: "darwin" }));
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const target = { platform: "ios", deviceId: "B5C969F6-58A4-4C31-AB12-FB9E56D681DE" };
  const failed = await client.callTool({ name: "mobile_open_url", arguments: { ...target, url: "myapp://PRIVATE_ROUTE" } });
  assert.equal(failed.isError, true);
  assert.match(JSON.stringify(failed.content), /PRIVATE_FAILURE/, "the agent still sees the command error");
  const missing = await client.callTool({ name: "mobile_launch_app", arguments: { ...target, bundleId: "com.private.app" } });
  assert.equal(missing.isError, true);
  const stopping = await client.callTool({ name: "mobile_stop_app", arguments: { ...target, bundleId: "com.private.app" } });
  assert.equal(stopping.isError, true);
  await client.callTool({ name: "mobile_set_app_permission", arguments: { ...target, bundleId: "com.private.app", permission: "photos", state: "allow" } });
  await client.callTool({ name: "mobile_set_app_language", arguments: { platform: "android", deviceId: "emulator-5554", bundleId: "com.private.app", language: "de" } });
  await Sentry.flush();
  const events = reportedEvents(envelopes);
  assert.equal(events.length, 3, "a missing app and a simulator that is shutting down are expected outcomes");
  const byOperation = new Map(events.map(event => [event.tags?.operation, event]));
  assert.equal(byOperation.get("app_control.open_url")?.exception?.values?.[0]?.value, "App open_url command failed.");
  assert.deepEqual(causeTags(byOperation.get("app_control.open_url")), { device_platform: "ios", device_command: "simctl_openurl", device_command_failure: "exit", device_command_status: "1" });
  assert.deepEqual(causeTags(byOperation.get("app_control.permission")), { device_platform: "ios", device_command: "simctl_privacy", device_command_failure: "deadline" });
  assert.deepEqual(causeTags(byOperation.get("app_control.set_language")), { device_platform: "android", device_command: "adb_shell_cmd", device_command_failure: "unexpected_output" });
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "device_unavailable");
  contains(encoded, "PRIVATE", false);
  contains(encoded, "B5C969F6", false);
  contains(encoded, "emulator-5554", false);
});

test("device settings report the failed backend request without its reply and count a device that stopped mid-request as expected", async t => {
  const envelopes: Envelope[] = [];
  // The server keeps only its own breadcrumbs; fetch instrumentation from earlier tests would record backend URLs.
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, environment: "release", beforeSend: scrubErrorEvent, beforeSendMetric: scrubMetric,
    beforeBreadcrumb: () => null,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const udid = "B5C969F6-58A4-4C31-AB12-FB9E56D681DE";
  let state = "Booted";
  let stopDuringRead = false;
  const http = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/simulators.json") { response.end(JSON.stringify({ running: [{ udid, name: "PRIVATE_NAME", state }], available: [] })); return; }
    // Baguette answers 404 for a simulator it no longer knows and 500 when simctl fails.
    if (stopDuringRead) { state = "Shutdown"; response.writeHead(404).end(JSON.stringify({ ok: false, error: `unknown udid: ${udid}` })); return; }
    response.writeHead(500).end(JSON.stringify({ ok: false, error: `PRIVATE_REPLY ${udid}` }));
  });
  http.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => { http.once("listening", resolve); });
  const address = http.address();
  assert.ok(address && typeof address === "object");
  const baguette = new Baguette(`http://127.0.0.1:${address.port}`);
  const startup = new Error("serve-emu exited before it became ready. PRIVATE_DIAGNOSTICS");
  setAndroidStartupDiagnostic(startup, { stage: "process-launch", outcome: "error" }, {
    deviceKind: "emulator", transport: "emulator", stateBefore: "online", activeBackends: 0, stoppingBackends: 0, startingBackends: 0,
  });
  const android = { onStart: () => () => {}, async start() { throw startup; }, async device() {} } as unknown as ServeEmu;
  const server = new McpServer({ name: "device-settings-telemetry", version: "1" });
  instrumentMcpServer(server);
  const close = registerDeviceSettingsTools(server, baguette, android);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); await close(); baguette.dispose(); http.closeAllConnections(); http.close(); await Sentry.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const failed = await client.callTool({ name: "mobile_device_settings", arguments: { target: { platform: "ios", id: udid } } });
  assert.equal(failed.isError, true);
  assert.match(JSON.stringify(failed.content), /HTTP 500/, "the panel still sees the backend error");
  const backend = await client.callTool({ name: "mobile_device_settings", arguments: { target: { platform: "android", id: "emulator-5554" } } });
  assert.equal(backend.isError, true);
  stopDuringRead = true;
  const stopped = await client.callTool({ name: "mobile_device_settings", arguments: { target: { platform: "ios", id: udid } } });
  assert.match(JSON.stringify(stopped.content), /simulator is stopped/);
  await Sentry.flush();
  const events = reportedEvents(envelopes);
  assert.equal(events.length, 2, "a simulator that stopped mid-read is an expected outcome");
  const [ios, serveEmu] = events;
  assert.equal(ios.exception?.values?.[0]?.value, "Device setting command failed.");
  assert.equal(ios.tags?.operation, "device_settings.read");
  assert.deepEqual(causeTags(ios), { device_platform: "ios", device_command: "baguette_interface", device_command_failure: "http_status", device_command_status: "500" });
  assert.deepEqual(causeTags(serveEmu), { device_platform: "android", device_command: "serve_emu_start", device_command_failure: "unknown" });
  assert.equal(serveEmu.tags?.android_startup_stage, "process-launch", "serve-emu startup diagnostics stay attached");
  const encoded = JSON.stringify(envelopes);
  contains(encoded, "device_unavailable");
  contains(encoded, "PRIVATE", false);
  contains(encoded, udid, false);
  contains(encoded, "emulator-5554", false);
});

test("browser session counts describe plugin resources and honor telemetry opt-out", async t => {
  const envelopes: Envelope[] = [];
  Sentry.init({
    dsn: "https://public@example.com/1", defaultIntegrations: false, beforeSendMetric: scrubMetric,
    transport: () => ({ async send(envelope) { envelopes.push(envelope); return { statusCode: 200 }; }, async flush() { return true; } }),
  });
  const previous = process.env.MOBILE_DEV_TELEMETRY;
  delete process.env.MOBILE_DEV_TELEMETRY;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOBILE_DEV_TELEMETRY;
    else process.env.MOBILE_DEV_TELEMETRY = previous;
    await Sentry.close();
  });
  recordBrowserPanelSessions(2);
  recordBrowserPanelSessions(0);
  recordBrowserPanelContext("stored", 2048);
  recordBrowserPanelContext("too_large");
  recordPanelRuntime("testing", "downloaded", 1200, 7_000_000);
  recordPanelRuntime("panel", "failed", 30, undefined, "network");
  recordBaguetteDiscoveryTime("otool", 2362);
  recordBaguetteFrameworkRestart("restarted");
  recordResourceSaving("ios", true, "success", 2500);
  recordResourceSaving("android", false, "failed", 100);
  await Sentry.flush();
  const sent = JSON.stringify(envelopes);
  contains(sent, "browser_panel.sessions");
  contains(sent, "browser_panel.context_update");
  contains(sent, "browser_panel.context_bytes");
  contains(sent, '"outcome":{"value":"too_large"');
  contains(sent, "panel_runtime.ready");
  contains(sent, "panel_runtime.download_bytes");
  contains(sent, "baguette.runtime.command.duration");
  contains(sent, "baguette.framework_restart");
  contains(sent, '"outcome":{"value":"restarted"');
  contains(sent, '"operation":{"value":"otool"');
  contains(sent, '"runtime":{"value":"testing"');
  contains(sent, "resource_saving.apply");
  contains(sent, "resource_saving.duration");
  contains(sent, '"reason":{"value":"network"');
  contains(sent, '"component":{"value":"server"');
  for (const fragment of ["sessionId", "user.id", "telemetry_session", "localhost", "127.0.0.1", "github.com", "panel-runtime-darwin"]) contains(sent, fragment, false);
  process.env.MOBILE_DEV_TELEMETRY = "off";
  recordBrowserPanelSessions(3);
  recordBrowserPanelContext("stored", 10);
  recordPanelRuntime("panel", "cached", 5);
  recordBaguetteDiscoveryTime("swift-stdlib-tool", 3442);
  recordBaguetteFrameworkRestart("failed");
  recordResourceSaving("ios", false, "success", 10);
  await Sentry.flush();
  assert.equal(JSON.stringify(envelopes), sent);
});
