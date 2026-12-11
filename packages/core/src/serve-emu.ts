import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { access } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { bootAndroidEmulator, parseAvdName } from "./android-emulator.ts";
import { adbPath } from "./native-logs.ts";
import { systemCommands } from "./app-control/commands.ts";
import { errorMessage, parseBaseUrl } from "@mobile-dev/shared/protocol.ts";
import type { SimulatorDevice, Status } from "@mobile-dev/shared/protocol.ts";
import { annotateDeviceCommand, backendCommand } from "@mobile-dev/shared/device-command-diagnostics.ts";
import { SimulatorUnavailableError } from "./simulator-unavailable.ts";
import { isMissingFile, MissingRuntimeError } from "./install-integrity.ts";
import { recordAndroidEmulatorReconnect, recordAndroidBootWait, recordAndroidBackendStartup, recordAndroidStartupStages, recordAndroidStartupContext, recordAndroidStartupDeviceState, recordAndroidBackendStop } from "./telemetry.ts";
import { androidStartupMessageSchema, androidDeviceState, setAndroidStartupDiagnostic } from "@mobile-dev/shared/android-startup-diagnostics.ts";
import type { AndroidStartupContext, AndroidStartupFailure, AndroidStartupSummary } from "@mobile-dev/shared/android-startup-diagnostics.ts";
import { androidToolPath, missingAdbMessage, sdkToolPath } from "./android-sdk.ts";
import { panelRuntimePath } from "./panel-runtime.ts";
import type { ResourceSaving } from "./resource-saving.ts";
import { nodeExecutable } from "./node-runtime.ts";

const execute = promisify(execFile);
export const androidIdSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_.:\[\]%-]+$/);
// Route handlers send { ok: false, error: message }; the API boundary sends { ok: false, error: { code, message } }.
const serveEmuErrorSchema = z.object({ ok: z.literal(false), error: z.union([z.string(), z.object({ message: z.string() }).loose()]).optional() }).loose();
const healthSchema = z.object({ serial: androidIdSchema, codec: z.string(), size: z.object({ width: z.number().positive(), height: z.number().positive() }) });
type Backend = { url: URL; child?: ChildProcess };

export function androidDisplaySize(output: string, video: { width: number; height: number }) {
  const matches = [...output.matchAll(/(?:Physical|Override) size:\s*(\d+)x(\d+)/g)];
  const match = matches.at(-1);
  if (!match) throw new Error("Android did not return its display size.");
  let width = Number(match[1]), height = Number(match[2]);
  if (!width || !height || width > 16384 || height > 16384) throw new Error("Android returned an invalid display size.");
  if ((width > height) !== (video.width > video.height)) [width, height] = [height, width];
  return { width, height };
}

export class ServeEmu {
  resourceSaving?: ResourceSaving;
  private readonly avdNames = new Map<string, string>();
  private readonly reconnects = new Map<string, number>();
  private readonly backends = new Map<string, Backend>();
  private readonly booting = new Map<string, Promise<Status>>();
  private readonly lifetime = new AbortController();
  private readonly starting = new Map<string, Promise<Backend>>();
  private readonly stopping = new Set<ChildProcess>();
  private readonly backendContexts = new WeakMap<ChildProcess, AndroidStartupContext>();
  private disposed = false;
  private readonly external?: URL;
  private readonly startListeners = new Set<(id: string) => void>();

  constructor(baseUrl = process.env.SERVE_EMU_URL) {
    if (baseUrl) this.external = parseBaseUrl(baseUrl, "SERVE_EMU_URL");
  }

  async list(run: (file: string, args: string[], options: { timeout: number; maxBuffer?: number; windowsHide?: boolean }) => Promise<{ stdout: string }> = execute): Promise<Status> {
    try {
      const adb = await adbPath();
      const emulator = await sdkToolPath("emulator");
      const [devices, avds] = await Promise.all([
        run(adb, ["devices", "-l"], { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true }),
        run(emulator, ["-list-avds"], { timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true })
          .then(({ stdout }): { stdout: string; hint?: string } => ({ stdout }))
          .catch(error => ({
            stdout: "",
            hint: isMissingFile(error)
              ? "To use a virtual device, install Android Emulator in Android Studio’s SDK Manager, then create an AVD in Device Manager."
              : `Android Emulator could not list AVDs. Run emulator -list-avds to check the installation. ${errorMessage(error)}`,
          })),
      ]);
      const deviceLines = devices.stdout.split(/\r?\n/);
      const runningReads = deviceLines.flatMap(line => {
        const match = line.match(/^(\S+)\s+(device|offline|unauthorized)(?:\s|$)(.*)/);
        if (!match) return [];
        const parsedId = androidIdSchema.safeParse(match[1]);
        if (parsedId.success === false) return [];
        return [(async (): Promise<SimulatorDevice> => {
          const rawModel = match[3].match(/(?:^|\s)model:(\S+)/)?.[1];
          const model = rawModel?.replace(/_/g, " ");
          let name = model ?? match[1];
          const emulatorDevice = /^emulator-\d+$/.test(match[1]);
          // The emulator console names the AVD before adb authorizes the device.
          if (emulatorDevice) {
            const response = await run(adb, ["-s", match[1], "emu", "avd", "name"], { timeout: 3000, windowsHide: true }).catch(() => undefined);
            const avdName = parseAvdName(response?.stdout);
            if (avdName) this.avdNames.set(match[1], avdName);
            name = avdName ?? this.avdNames.get(match[1]) ?? name;
          }
          const identity = { udid: match[1], name, state: match[2] === "device" ? "Booted" : match[2], runtime: "Android", platform: "android" as const };
          if (emulatorDevice) return { ...identity, kind: "emulator" };
          const network = /:\d+$|\._adb(?:-tls-connect)?\._tcp\.?$/.test(match[1]);
          const transportType = network ? "localNetwork" : "wired";
          return { ...identity, kind: "physical", transportType, ...(model ? { model } : {}) };
        })()];
      });
      const running = await Promise.all(runningReads);
      for (const serials of [this.avdNames, this.reconnects]) for (const serial of serials.keys()) if (!running.some(device => device.udid === serial)) serials.delete(serial);
      const avdOutput = avds.stdout.trim();
      const avdLines = avdOutput.split(/\r?\n/);
      const stoppedNames = avdLines.filter(name => {
        if (!name) return false;
        const parsedId = androidIdSchema.safeParse(`avd:${name}`);
        const runningAvd = running.some(device => device.kind === "emulator" && device.name === name);
        return parsedId.success && !runningAvd;
      });
      const stopped = stoppedNames.map(name => ({ udid: `avd:${name}`, name, state: "Shutdown", runtime: "Android", platform: "android" as const, kind: "emulator" as const }));
      const discovered = [...running, ...stopped];
      const setupHint = discovered.length === 0
        ? `${avds.hint ?? "No Android virtual devices found. Create an AVD in Android Studio’s Device Manager."} Or connect an Android device with USB debugging enabled and authorize this computer.`
        : undefined;
      return { connected: true, managed: [...this.backends.values()].some(backend => !!backend.child), baseUrl: this.external?.origin ?? "", devices: discovered, ...(setupHint && { setupHint }) };
    } catch (error) {
      const message = isMissingFile(error)
        ? missingAdbMessage
        : `Cannot list Android devices. Run adb devices -l to check the connection. ${errorMessage(error)}`;
      return { connected: false, managed: false, baseUrl: "", devices: [], error: message };
    }
  }

  async device(id: string, booted = false) {
    androidIdSchema.parse(id);
    const status = await this.list();
    if (!status.connected) throw new Error(status.error);
    const device = status.devices.find(device => device.udid === id);
    if (!device) throw new SimulatorUnavailableError("This Android device is no longer available. Refresh the device list.");
    if (booted && device.state !== "Booted") throw new SimulatorUnavailableError("The Android device is stopped or offline. Press Start or reconnect it.");
    return device;
  }

  async boot(id: string): Promise<Status> {
    if (this.disposed) throw new Error("The plugin server has closed.");
    androidIdSchema.parse(id);
    let pending = this.booting.get(id);
    if (!pending) {
      pending = this.ensureBooted(id).finally(() => this.booting.delete(id));
      this.booting.set(id, pending);
    }
    return pending;
  }

  private async ensureBooted(id: string): Promise<Status> {
    const device = await this.device(id);
    if (device.state === "Booted") return this.list();
    if (device.kind === "emulator" && device.state === "unauthorized") return this.awaitRunningEmulator(id);
    if (!id.startsWith("avd:")) throw new SimulatorUnavailableError("Reconnect and authorize this Android device through adb.");
    // Launch separately from serve-emu so closing the panel never stops the AVD.
    const target = { platform: "android" as const, id, key: device.name, state: device.state };
    const resourceSaving = await this.resourceSaving?.enabled(target);
    const status = await bootAndroidEmulator({
      name: device.name, executable: await sdkToolPath("emulator"), signal: this.lifetime.signal,
      ready: () => this.emulatorReady(item => item.name === device.name, "boot"),
      resourceSaving,
    });
    const running = status.devices.find(item => item.kind === "emulator" && item.name === device.name && item.state === "Booted");
    if (running === undefined) throw new Error("The started Android emulator is no longer available.");
    await this.resourceSaving?.apply({ ...target, id: running.udid, state: running.state }, this.lifetime.signal, resourceSaving);
    return status;
  }

  // Ready means adb authorized the emulator and Android finished booting.
  private async emulatorReady(matches: (device: SimulatorDevice) => boolean, trigger: "boot" | "selection"): Promise<Status | undefined> {
    const status = await this.list();
    if (!status.connected) throw new Error(status.error);
    const running = status.devices.find(item => item.kind === "emulator" && matches(item));
    if (running?.state === "unauthorized") await this.reconnectEmulator(running.udid, trigger);
    if (running?.state !== "Booted") return;
    const response = await systemCommands.run(await adbPath(), ["-s", running.udid, "shell", "getprop", "sys.boot_completed"], { timeout: 3000 }).catch(() => undefined);
    if (response?.trim() === "1") return status;
  }

  // A quick-boot snapshot can restore an emulator after adb has marked it unauthorized, and adb
  // never checks again. Reconnecting the transport repeats the key exchange, at most every 5 s.
  private async reconnectEmulator(serial: string, trigger: "boot" | "selection") {
    if (Date.now() - (this.reconnects.get(serial) ?? -Infinity) < 5000) return;
    this.reconnects.set(serial, Date.now());
    recordAndroidEmulatorReconnect(trigger);
    await execute(await adbPath(), ["-s", serial, "reconnect"], { timeout: 5000 }).catch(() => {});
  }

  private async awaitRunningEmulator(serial: string): Promise<Status> {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]);
    while (!signal.aborted) {
      const status = await this.emulatorReady(device => device.udid === serial, "selection");
      if (status) return status;
      await delay(500, undefined, { signal }).catch(() => {});
    }
    throw new SimulatorUnavailableError("The Android emulator is still unauthorized. Restart it with a cold boot, or run adb kill-server and try again.");
  }

  // adb lists a device as soon as adbd runs, seconds before Android starts its system services.
  // A scrcpy server started in that window crashes in Controller.<init> (KeyCharacterMap finds no
  // input service), so serve-emu starts only once Android reports that it finished booting.
  private async awaitAndroidBoot(serial: string) {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(120000)]);
    const startedAt = performance.now();
    let waited = false;
    while (!signal.aborted) {
      const response = await systemCommands.run(await adbPath(), ["-s", serial, "shell", "getprop", "sys.boot_completed"], { timeout: 3000 }).catch((error: unknown) => {
        const stderr = String((error as { stderr?: unknown }).stderr ?? "");
        if (/\b(?:not found|no devices|offline|unauthorized)\b/.test(stderr)) throw new SimulatorUnavailableError("The Android device is stopped or offline. Press Start or reconnect it.");
        return undefined;
      });
      if (response?.trim() === "1") {
        if (waited) recordAndroidBootWait(performance.now() - startedAt, "booted");
        return;
      }
      waited = true;
      await delay(500, undefined, { signal }).catch(() => {});
    }
    if (this.disposed) throw new Error("The plugin server has closed.");
    recordAndroidBootWait(performance.now() - startedAt, "timeout");
    throw new SimulatorUnavailableError("The Android device is still booting. Try again when its home screen appears.");
  }

  async shutdown(id: string) {
    androidIdSchema.parse(id);
    if (!/^emulator-\d+$/.test(id)) throw new Error("Only Android emulators can be shut down from this panel.");
    const before = await this.list();
    if (!before.connected) throw new Error(before.error);
    if (!before.devices.some(device => device.udid === id)) return before;
    const adb = await adbPath();
    await execute(adb, ["-s", id, "emu", "kill"], { timeout: 5000 });
    const backend = this.backends.get(id);
    if (backend) this.stopBackend(backend);
    this.backends.delete(id);
    // On Windows Quick Boot can keep the serial listed as offline while saving the snapshot.
    // The AVD is available to boot again only after that transport has gone away.
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(120_000)]);
    while (!signal.aborted) {
      const { stdout } = await execute(adb, ["devices"], { timeout: 5000, signal: this.lifetime.signal, windowsHide: true });
      if (!stdout.split(/\r?\n/).some(line => line.split(/\s+/, 1)[0] === id)) return this.list();
      await delay(500, undefined, { signal }).catch(() => {});
    }
    this.lifetime.signal.throwIfAborted();
    throw new SimulatorUnavailableError("The Android emulator is still shutting down after two minutes. Check its status in Android Studio’s Device Manager.");
  }

  async json(url: URL, path: string, options: RequestInit = {}) {
    const command = backendCommand("serve_emu", path);
    const response = await fetch(new URL(path, url), { ...options, redirect: "error", signal: AbortSignal.timeout(10000) })
      .catch(error => { throw annotateDeviceCommand(error, command); });
    const payload = response.ok ? await response.json().catch(error => { throw annotateDeviceCommand(error, command); }) : await response.json().catch(() => undefined);
    const rejection = serveEmuErrorSchema.safeParse(payload);
    if (response.ok && !rejection.success) return payload;
    const error = rejection.data?.error;
    const message = (typeof error === "string" ? error : error?.message) || (response.ok ? "serve-emu rejected the request." : `serve-emu returned HTTP ${response.status} for ${path}.`);
    throw annotateDeviceCommand(new Error(message), command, response.ok ? { failure: "rejected" } : { failure: "http_status", status: response.status });
  }

  private async health(url: URL) {
    const response = await fetch(new URL("/health", url), { redirect: "error", signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error(`serve-emu health returned HTTP ${response.status}.`);
    return healthSchema.parse(await response.json());
  }

  async assertDevice(id: string, url: URL) {
    if ((await this.health(url)).serial !== id) throw new SimulatorUnavailableError("The Android backend switched to another device. Refresh and reconnect the selected device.");
  }

  // Listeners run after each successful start and must handle their own failures.
  onStart(listener: (id: string) => void) {
    this.startListeners.add(listener);
    return () => { this.startListeners.delete(listener); };
  }

  async start(id: string): Promise<Backend> {
    if (this.disposed) throw new Error("The plugin server has closed.");
    let pending = this.starting.get(id);
    if (!pending) {
      pending = this.ensureStarted(id).then(backend => {
        for (const listener of this.startListeners) listener(id);
        return backend;
      }).finally(() => this.starting.delete(id));
      this.starting.set(id, pending);
    }
    return pending;
  }

  private async ensureStarted(id: string): Promise<Backend> {
    const device = await this.device(id, true);
    const existing = this.backends.get(id);
    if (existing) {
      try { if ((await this.health(existing.url)).serial === id) return existing; } catch { /* Restart our failed backend. */ }
      this.stopBackend(existing); this.backends.delete(id);
    }
    const candidate = this.external ?? new URL("http://127.0.0.1:3300");
    try {
      const health = await this.health(candidate);
      if (health.serial === id) { const backend = { url: candidate }; this.backends.set(id, backend); return backend; }
      if (this.external) throw new SimulatorUnavailableError(`SERVE_EMU_URL streams ${health.serial}, not the selected device ${id}.`);
    } catch (error) { if (this.external) throw error; }
    await this.awaitAndroidBoot(id);
    const cli = await panelRuntimePath("serve-emu/src/cli.mjs");
    await access(cli).catch(error => {
      if (isMissingFile(error)) throw new MissingRuntimeError("serve-emu");
      throw new Error("Mobile Dev cannot read its bundled Android streaming backend. Reinstall Mobile Dev, then restart the app running it.");
    });
    const listener = createServer();
    await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
    const address = listener.address();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("Cannot allocate an Android stream port.");
    if (this.disposed) throw new Error("The plugin server has closed.");
    const url = new URL(`http://127.0.0.1:${address.port}`);
    const startedAt = performance.now();
    const context: AndroidStartupContext = {
      deviceKind: device.kind === "physical" ? "physical" : "emulator",
      transport: device.kind !== "physical" ? "emulator" : device.platform === "android" ? device.transportType : "unknown",
      stateBefore: "online", activeBackends: 0, stoppingBackends: this.stopping.size,
      startingBackends: this.starting.size,
    };
    for (const backend of this.backends.values()) if (backend.child) context.activeBackends++;
    recordAndroidStartupContext(context);
    const adb = await adbPath();
    const child = spawn(nodeExecutable(), [cli, "--host", "127.0.0.1", "--port", url.port, "--serial", id, "--max-fps", "30"], {
      stdio: ["ignore", "pipe", "pipe", "ipc"], shell: false, windowsHide: true,
      env: { ...process.env, PATH: androidToolPath([adb, await sdkToolPath("emulator")]), SERVE_EMU_UPDATE_CHECK: "0" },
    });
    this.backendContexts.set(child, context);
    let stage: AndroidStartupFailure["stage"] = "process-launch";
    let summary: AndroidStartupSummary | undefined;
    let observedFailure: AndroidStartupFailure | undefined;
    let parentOutcome: AndroidStartupFailure["outcome"] = "unknown";
    const onDiagnostic = (message: unknown) => {
      if (process.env.MOBILE_DEV_TELEMETRY === "off" || summary) return;
      const parsed = androidStartupMessageSchema.safeParse(message);
      if (parsed.success === false) return;
      if (parsed.data.type === "mobile-dev/android-startup") stage = parsed.data.stage;
      else if (parsed.data.type === "mobile-dev/android-startup-failure") observedFailure = { stage: parsed.data.stage, outcome: parsed.data.outcome };
      else {
        summary = parsed.data;
        if (summary.outcome === "ready") stage = "health-readiness";
        recordAndroidStartupStages(summary, context);
        child.off("message", onDiagnostic);
      }
    };
    child.on("message", onDiagnostic);
    child.once("close", () => child.off("message", onDiagnostic));
    const backend = { url, child };
    this.backends.set(id, backend);
    let launchError: Error | undefined;
    let diagnostics = "";
    child.on("error", error => { launchError = error; });
    child.on("exit", () => { if (this.backends.get(id) === backend) this.backends.delete(id); });
    for (const output of [child.stdout, child.stderr]) output?.on("data", chunk => {
      diagnostics = (diagnostics + chunk).slice(-4000); process.stderr.write(chunk);
    });
    try {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline && !this.disposed) {
        if (launchError) {
          parentOutcome = "spawn-error";
          throw new Error(`Cannot start the bundled Node.js serve-emu runtime. ${launchError.message}`);
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          parentOutcome = "error";
          throw new Error(`serve-emu exited before it became ready. ${diagnostics.trim()}`);
        }
        try {
          const health = await this.health(url);
          if (health.serial === id) {
            const duration = performance.now() - startedAt;
            recordAndroidBackendStartup(duration, "ready");
            return backend;
          }
        } catch { /* Wait for scrcpy startup. */ }
        await delay(250);
      }
      parentOutcome = this.disposed ? "aborted" : "timeout";
      throw new Error(`serve-emu did not become ready within 30 seconds. ${diagnostics.trim()}`);
    } catch (error) {
      const duration = performance.now() - startedAt;
      recordAndroidBackendStartup(duration, "failed");
      const failure: AndroidStartupFailure = {
        stage: summary?.failedStage ?? observedFailure?.stage ?? stage,
        outcome: summary?.failure ?? observedFailure?.outcome ?? parentOutcome,
      };
      setAndroidStartupDiagnostic(error, failure, context);
      this.stopBackend(backend);
      this.backends.delete(id);
      if (this.disposed === false && process.env.MOBILE_DEV_TELEMETRY !== "off") {
        const checkedAt = performance.now();
        void execute(adb, ["devices"], { timeout: 2000, maxBuffer: 1024 * 1024, signal: this.lifetime.signal }).then(response => {
          const state = androidDeviceState(response.stdout, id);
          const elapsed = performance.now() - checkedAt;
          recordAndroidStartupDeviceState(state, elapsed, context, failure);
        }, () => {
          const elapsed = performance.now() - checkedAt;
          recordAndroidStartupDeviceState("unknown", elapsed, context, failure);
        });
      }
      throw error;
    }
  }

  async definition(id: string) {
    const backend = await this.start(id);
    const health = await this.health(backend.url);
    return { identity: { udid: id, name: (await this.device(id)).name, model: "Android" }, screen: { rect: health.size } };
  }

  async accessibility(id: string) {
    const backend = await this.start(id);
    const adb = await adbPath();
    const [tree, health, display] = await Promise.all([
      // The tree must line up with the current screen even immediately after an input.
      this.json(backend.url, "/api/accessibility", { headers: { "Cache-Control": "no-cache" } }),
      this.health(backend.url),
      systemCommands.run(adb, ["-s", id, "shell", "wm", "size"], { timeout: 3000, maxBuffer: 4096 }),
    ]);
    return { tree, screen: androidDisplaySize(display, health.size) };
  }

  dispose() {
    this.disposed = true;
    this.lifetime.abort();
    for (const backend of this.backends.values()) this.stopBackend(backend);
    this.backends.clear();
  }

  private stopBackend(backend: Backend) {
    const child = backend.child;
    if (!child || this.stopping.has(child) || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const context = this.backendContexts.get(child);
    const started = performance.now();
    this.stopping.add(child);
    // On Windows SIGTERM terminates the child immediately. Closing its IPC channel gives
    // serve-emu time to release the adb forward and stop its device-side scrcpy session.
    const deadline = setTimeout(() => child.kill("SIGKILL"), 15000).unref();
    child.once("exit", () => {
      clearTimeout(deadline);
      this.stopping.delete(child);
      if (context && process.env.MOBILE_DEV_TELEMETRY !== "off") recordAndroidBackendStop(performance.now() - started, context);
    });
    if (process.platform === "win32" && child.connected) child.disconnect();
    else child.kill("SIGTERM");
  }
}
