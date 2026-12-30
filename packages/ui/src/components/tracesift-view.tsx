import { useEffect, useState, useSyncExternalStore, type DragEvent } from "react";
import { CheckIcon, ChevronRightIcon, CircleDotIcon, CopyIcon, FolderOpenIcon, HardDriveIcon, LoaderCircleIcon, MonitorSmartphoneIcon, PlayIcon, RocketIcon, SmartphoneIcon, Trash2Icon, UploadIcon } from "lucide-react";
import type { TraceSiftPanel } from "../tracesift-panel.ts";
import { traceSiftFrameworkName, type TraceSiftController, type TraceSiftRunTarget } from "../tracesift-controller.ts";
import type { TraceSiftFramework, TraceSiftProfileType, TraceSiftRnTarget } from "@mobile-dev/shared/tracesift.ts";
import { NITRO_UPDATE_REQUIRED_MESSAGE, TRACESIFT_VERSION } from "@mobile-dev/shared/tracesift-version.ts";
import { TraceSiftCards } from "./tracesift-cards.tsx";
import { Alert, AlertDescription } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";
import { Tabs, TabsList, TabsTrigger } from "./ui/base-tabs.tsx";
import { setUiTelemetryContext } from "../telemetry.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";

const options: { value: Extract<TraceSiftProfileType, "cpu" | "react">; title: string; drop: string }[] = [
  { value: "cpu", title: "JavaScript CPU", drop: "Chrome Performance .json" },
  { value: "react", title: "React components", drop: "React DevTools profiling .json" },
];

type WorkMode = "record" | "upload" | "profiles";
const modes: { value: WorkMode; title: string; detail: string }[] = [
  { value: "record", title: "Capture", detail: "Record a running app" },
  { value: "upload", title: "Import", detail: "Analyze a local profile" },
  { value: "profiles", title: "Profiles", detail: "Browse saved recordings" },
];

type CaptureState = ReturnType<TraceSiftController["getSnapshot"]>["capture"];

const FrameworkBadge = ({ framework }: { framework: TraceSiftFramework | undefined }) =>
  framework ? <span className="tracesift-rn-badge">{traceSiftFrameworkName(framework)}</span> : null;

function Warning({ children }: { children: string }) {
  return <Alert className="border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100"><AlertDescription className="text-xs wrap-anywhere text-inherit">{children}</AlertDescription></Alert>;
}

function CopyCommand({ command, action }: { command: string; action: { label: string; disabled: boolean; running: boolean; run: () => void } }) {
  const [status, setStatus] = useState("");
  return <div className="tracesift-copy-command">
    <div className="tracesift-command-box">
    <button type="button" className="tracesift-command-copy" aria-label={`Copy command: ${command}`} title="Copy command" onClick={async () => {
      try { await navigator.clipboard.writeText(command); setStatus("Copied"); }
      catch { setStatus("Could not copy. Select the command to copy it manually."); }
    }}>
      <code>{command}</code>{status === "Copied" ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
    </button>
    <button type="button" className="tracesift-command-run" aria-label={action.label} title={action.running ? "Running…" : action.label} disabled={action.disabled} aria-busy={action.running} onClick={action.run}>
      {action.running ? <LoaderCircleIcon className="tracesift-command-spinner" aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
    </button>
    </div>
    <span className="tracesift-command-status" role="status">{status}</span>
  </div>;
}

// A dropped file arrives without a path and the local service reads from disk, so the pane asks the host for its own dialog.
function UploadPane({ controller, profileType, busy }: { controller: TraceSiftController; profileType: TraceSiftProfileType; busy: boolean }) {
  const [dragging, setDragging] = useState(false);
  const [dropNotice, setDropNotice] = useState("");
  const option = options.find(entry => entry.value === profileType) ?? options[0];

  const drop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    // Only some hosts expose a real path on the file; without one there is nothing to analyze.
    const path = (file as File & { path?: string }).path;
    if (typeof path === "string" && path !== "") { void controller.analyze(path, profileType); return; }
    setDropNotice(`${file.name} cannot be read from a drop here. Click to choose it from disk.`);
  };

  return <>
    <button
      type="button"
      className={`upload-pane${dragging && !busy ? " is-dragging" : ""}${busy ? " is-disabled" : ""}`}
      disabled={busy}
      onDragEnter={event => { event.preventDefault(); if (!busy) setDragging(true); }}
      onDragOver={event => event.preventDefault()}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      onClick={() => { setDropNotice(""); void controller.pickAndAnalyze(profileType); }}
    >
      <span className="upload-icon"><UploadIcon /></span>
      <span className="upload-title">Drop a {option.title} profile</span>
      <span className="upload-detail">{option.drop}</span>
      <span className="browse-button">Choose file</span>
    </button>
    {dropNotice && <p className="tracesift-notice" role="status">{dropNotice}</p>}
  </>;
}

/**
 * What the pane says a React Native target is, without claiming an engine the
 * inspector did not name.
 */
function targetLabel(target: TraceSiftRnTarget) {
  const kind = target.deviceKind === "simulator" ? "Simulator" : target.deviceKind === "device" ? "Device" : target.deviceKind === "emulator" ? "Emulator" : "";
  const where = [kind, target.deviceName].filter(Boolean).join(" ");
  return [target.title, where].filter(Boolean).join(" — ");
}

const DEVICE_KINDS: Record<string, string> = { simulator: "Simulator", device: "Device", emulator: "Emulator" };

/** The device is what a row is chosen by, so it leads; the app id is the detail under it. */
function deviceTitle(target: TraceSiftRnTarget) {
  const kind = target.deviceKind ? DEVICE_KINDS[target.deviceKind] : undefined;
  return [target.deviceName, kind].filter(Boolean).join(" · ") || target.title;
}

/** The app on that device, and which build it is: a release build and a Metro one record differently. */
function appLine(target: TraceSiftRnTarget, metro: string, framework: TraceSiftFramework | undefined) {
  // NitroUI has no Metro, and its debug runs dial in the same way release builds do.
  const build = framework === "nitro"
    ? target.port ? `profiler port ${target.port}` : "profiler"
    : target.transport === "release"
    ? target.port ? `release build on port ${target.port}` : "release build"
    : metro ? `Metro on ${metro}` : "Metro";
  return [target.appId ?? target.title, build].filter(Boolean).join(" · ");
}

/**
 * Record the React Native app that is already running.
 *
 * A running React Native app can be recorded directly. The setup flow above
 * handles preparing and launching a profiling build when none is connected.
 */
function ReactNativePane({ controller, capture, projectFramework, busy }: { controller: TraceSiftController; capture: CaptureState; projectFramework: TraceSiftFramework | undefined; busy: boolean }) {
  const { step, targets, targetId, metro, loadingTargets, framework, profilerPort } = capture;
  const recording = step === "recording" || step === "stopping";
  const working = step === "starting" || step === "stopping";
  const selected = targets.find(target => target.id === targetId) ?? targets[0];

  if (recording) {
    return <div className="capture-row">
      <p className="capture-status" role="status">
        Recording{selected ? ` ${targetLabel(selected)}` : ""}. Use the app, then stop.
      </p>
      <button type="button" className="capture-button is-recording" disabled={busy || step === "stopping"} onClick={() => void controller.stopCapture()}>
        {step === "stopping" ? "Writing the trace…" : "Stop and analyze"}
      </button>
    </div>;
  }

  if (!targets.length) {
    return <div className="capture-row capture-empty">
      <p className="capture-status" role="status">
        {loadingTargets
          ? "Looking for running apps…"
          : framework === "nitro"
            ? `No NitroUI app dialled in on profiler port ${profilerPort ?? 8089}. Check that the app's entry imports @callstack/tracesift-profiler-nitro, then refresh.`
            : "Build and launch a profiling app, then refresh."}
      </p>
      <button type="button" className="capture-close" disabled={busy || loadingTargets} onClick={() => void controller.loadReactNativeTargets()}>
        {loadingTargets ? "Looking…" : "Refresh"}
      </button>
    </div>;
  }

  return <div className="capture-pick">
    <label className="sr-only" htmlFor="tracesift-running-target">Running app</label>
    <select id="tracesift-running-target" className="capture-target" value={selected?.id ?? ""} disabled={busy || working}
      onChange={event => controller.setCaptureTarget(event.target.value)}>
      {targets.map(target => <option key={target.id} value={target.id}>{deviceTitle(target)} · {target.appId ?? target.title}</option>)}
    </select>
    {selected && <p className="tracesift-muted">{appLine(selected, metro, selected.framework ?? framework)}</p>}
    {selected?.framework && projectFramework && selected.framework !== projectFramework
      && <Warning>This app is {traceSiftFrameworkName(selected.framework)}, but the chosen project is {traceSiftFrameworkName(projectFramework)}. Choose the app's project so source maps resolve.</Warning>}
    <div className="capture-actions">
      <button type="button" className="capture-button" disabled={busy || working || !selected} onClick={() => void controller.startReactNativeCapture()}>
        <CircleDotIcon />{step === "starting" ? "Starting…" : "Start recording"}
      </button>
      <button type="button" className="capture-close" disabled={busy || working || loadingTargets} onClick={() => void controller.loadReactNativeTargets()}>
        {loadingTargets ? "Looking…" : "Refresh"}
      </button>
    </div>
  </div>;
}

/** Record a running React Native app. An already active browser session stays controllable until it ends. */
function CapturePane({ controller, busy }: { controller: TraceSiftController; busy: boolean }) {
  const { capture, run } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { step, source } = capture;
  const working = step === "launching" || step === "starting" || step === "stopping" || step === "closing";
  const legacyBrowserSession = source === "chrome" && step !== "idle";

  return <div className="capture-pane">
    {legacyBrowserSession
      ? <div className="capture-row">
        <p className="capture-status" role="status">{step === "recording" || step === "stopping"
          ? "Recording. Use the app, then stop."
          : "Chrome is open. Sign in or navigate, then start."}</p>
        {step === "recording" || step === "stopping"
          ? <button type="button" className="capture-button is-recording" disabled={busy || step === "stopping"} onClick={() => void controller.stopCapture()}>
            {step === "stopping" ? "Writing the trace…" : "Stop and analyze"}
          </button>
          : <button type="button" className="capture-button" disabled={busy || working} onClick={() => void controller.startCapture()}>
            {step === "starting" ? "Starting…" : "Start recording"}
          </button>}
        <button type="button" className="capture-close" disabled={busy || working || step === "recording"} onClick={() => void controller.closeCapture()}>
          {step === "closing" ? "Closing…" : "Close browser"}
        </button>
      </div>
      : <ReactNativePane controller={controller} capture={capture} projectFramework={run.setup?.framework} busy={busy} />}
    {capture.note && (step === "recording" || step === "stopping") && <Warning>{capture.note}</Warning>}
    {capture.error && <p className="tracesift-error" role="alert">{capture.error}</p>}
  </div>;
}

const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) || path;

// A real phone gets the phone; a simulator or emulator gets the screen. An
// Android row is either, so it is told apart by adb's own serial.
const runTargetIcon = (target: TraceSiftRunTarget) =>
  target.kind === "device" || (target.kind === "android" && target.id !== undefined && !target.id.startsWith("emulator-"))
    ? <SmartphoneIcon />
    : <MonitorSmartphoneIcon />;

/** Project setup stays actionable; the build target menu uses the existing build flow. */
function RunWithTraceSift({ controller, busy }: { controller: TraceSiftController; busy: boolean }) {
  const { run } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const { setup } = run;
  const working = run.checking || run.installing || run.pickingProject;
  return <div className="tracesift-run-steps">
    <div className="tracesift-run-step">
      <div className="tracesift-run-step-content"><strong>Project</strong></div>
      <FrameworkBadge framework={setup?.framework} />
      <Button type="button" variant="outline" size="sm" className="min-w-0 max-w-56 gap-1.5" data-project-picker
        aria-label="TraceSift project" title={run.projectPath || "Choose a React Native or NitroUI project"}
        disabled={busy || working || Boolean(run.building)} onClick={() => void controller.pickRunProject()}>
        {run.pickingProject ? <LoaderCircleIcon className="tracesift-command-spinner" /> : <FolderOpenIcon />}
        <span className="min-w-0 truncate">{run.projectPath ? folderName(run.projectPath) : "Choose project"}</span>
      </Button>
    </div>
    {run.checking && <p className="tracesift-run-progress" role="status"><LoaderCircleIcon className="tracesift-command-spinner" /> Checking the project…</p>}
    {setup?.entryImported === false && <Warning>The app's entry does not import @callstack/tracesift-profiler-nitro. Add that import before building.</Warning>}
    {setup && (!setup.installed || setup.outdated) && <div className="tracesift-run-step">
      <div className="tracesift-run-step-content"><strong>{setup.installed ? "Update TraceSift profiler" : "Install TraceSift profiler"}</strong>{setup.installed && <small>The installed package is older than the TraceSift CLI.</small>}<CopyCommand key={setup.command} command={setup.command} action={{ label: setup.installed ? "Update TraceSift profiler" : "Install TraceSift profiler", disabled: busy || working || Boolean(run.building), running: run.installing, run: () => { void controller.installRunProfiler(); } }} /></div>
    </div>}
    {run.projectPath && <div className="tracesift-run-step">
      <div className="tracesift-run-step-content"><small>{setup?.installed ? "✓ Profiler installed" : "Install the profiler to build"}</small></div>
      <Popover open={run.open} onOpenChange={open => { if (open) void controller.openRun(); else controller.closeRun(); }}>
        <PopoverTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy || working || !setup?.installed || Boolean(run.building)}>
            {run.building ? <LoaderCircleIcon className="tracesift-command-spinner" /> : <RocketIcon />}
            {run.building ? "Building…" : "Build & launch"}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="tracesift-run-popup flex w-96 max-w-(--radix-popover-content-available-width) flex-col gap-2 p-3" aria-label="Run with TraceSift">
          <p className="text-xs font-medium">Run on</p>
          {run.targets.length === 0 && <p className="text-xs text-muted-foreground">No iOS or Android target found. Connect a device or boot a simulator, then reopen this menu.</p>}
          {run.targets.map(target => <Button key={`${target.platform}:${target.id ?? target.kind}`} type="button" variant="ghost"
            className="h-auto min-h-7 justify-start gap-2 px-1.5 py-1 text-left font-normal" data-run-target={target.id ?? target.kind}
            disabled={Boolean(run.building)} onClick={() => void controller.buildForTarget(target)}>
            {runTargetIcon(target)}
            <span className="flex min-w-0 flex-col"><span className="truncate">{target.name}</span>
              <span className="truncate text-xs text-muted-foreground">{target.kind === "device" ? "Device" : target.kind === "simulator" ? "Simulator" : "Android"} · {target.note}</span></span>
          </Button>)}
          {setup?.platforms.includes("ios") && !run.targets.some(target => target.platform === "ios") && <p className="text-xs text-muted-foreground">No booted iOS simulator or connected iPhone.</p>}
        </PopoverContent>
      </Popover>
    </div>}
    {run.building && <p className="tracesift-run-progress" role="status"><LoaderCircleIcon className="tracesift-command-spinner" /> Building for {run.building.name}. This can take several minutes.</p>}
    {run.error && <p className="tracesift-error whitespace-pre-wrap break-words" role="alert">{run.error}</p>}
  </div>;
}

/** Saved recordings use the existing local store; importing never copies or deletes a user's source file. */
function SavedProfiles({ controller, recent = false, disabled, canDelete = false, onViewAll }: {
  controller: TraceSiftController; recent?: boolean; disabled: boolean; canDelete?: boolean; onViewAll?: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const profiles = recent ? state.recordedProfiles.slice(0, 3) : state.recordedProfiles;
  return <section className={recent ? "tracesift-recent" : "tracesift-library"} aria-label={recent ? "Recent profiles" : "Saved profiles"}>
    {recent && <div className="tracesift-section-heading"><h2>Recent profiles</h2><Button variant="ghost" size="sm" onClick={onViewAll}>View all →</Button></div>}
    {state.loadingProfiles && <p className="tracesift-muted" role="status">Loading profiles…</p>}
    {state.profilesError && <div role="status"><p>{state.profilesError}</p><Button variant="outline" size="sm" disabled={state.loadingProfiles} onClick={() => void controller.loadRecordedProfiles()}>Try again</Button></div>}
    {!state.loadingProfiles && !state.profilesError && profiles.length === 0 && <p className="tracesift-muted">No saved recordings yet. Record your app from Capture to save a profile here.</p>}
    {profiles.length > 0 && <ul className="tracesift-profile-list">
      {profiles.map(profile => <li key={profile.path}>
        <button type="button" className="tracesift-profile-open" disabled={disabled || Boolean(state.deletingProfile)} onClick={() => void controller.analyze(profile.path, "cpu")}>
          <span className="tracesift-profile-name">{profile.name}<small>{profile.projectName || "JavaScript CPU"}</small></span>
          {!recent && <span className="tracesift-profile-kind">JavaScript CPU</span>}
          <time dateTime={profile.recordedAt}>{new Date(profile.recordedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
          <ChevronRightIcon aria-hidden="true" />
        </button>
        {!recent && <Button type="button" size="icon-xs" variant="ghost" aria-label={`Delete ${profile.name}`} title={`Delete ${profile.name}`}
          disabled={!canDelete || state.loadingProfiles || Boolean(state.deletingProfile)} onClick={() => void controller.deleteRecordedProfile(profile.path)}>
          {state.deletingProfile === profile.path ? <LoaderCircleIcon className="animate-spin" /> : <Trash2Icon />}
        </Button>}
      </li>)}
    </ul>}
    {!recent && profiles.length > 0 && <p className="tracesift-muted tracesift-library-count">{state.recordedProfiles.length} {state.recordedProfiles.length === 1 ? "profile" : "profiles"} · stored locally</p>}
  </section>;
}

export function TraceSiftView({ panel }: { panel: TraceSiftPanel }) {
  const { controller } = panel;
  const [mode, setMode] = useState<WorkMode>("record");
  const [profileType, setProfileType] = useState<TraceSiftProfileType>("cpu");
  const { available } = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const projectFramework = state.run.setup?.framework;
  const appFramework = (state.capture.targets.find(target => target.id === state.capture.targetId) ?? state.capture.targets[0])?.framework;
  const framework = appFramework ?? projectFramework ?? state.capture.framework;
  const readiness = state.readiness;
  const updateState = readiness?.versionState === "update_available" || readiness?.versionState === "update_required" ? readiness.versionState : undefined;
  const targetVersion = readiness?.targetVersion ?? TRACESIFT_VERSION;
  const reading = Boolean(state.analysis || state.explorer);
  const ready = state.readiness?.status === "ready";
  const setup = state.readiness?.status === "setup_required" ? state.readiness : undefined;
  const capturing = state.capture.step !== "idle";
  const locked = Boolean(state.analyzing || state.setupAction) || capturing;
  const busy = !available || !ready || Boolean(state.analyzing);
  useEffect(() => {
    if (!available) return;
    void controller.loadRunProject().then(() => controller.checkRun());
    void controller.loadRecordedProfiles();
  }, [controller, available]);
  useEffect(() => {
    if (state.capture.source === "chrome" && state.capture.step === "idle") controller.setCaptureSource("rn");
  }, [controller, state.capture.source, state.capture.step]);
  // Keep the historical upload context for the landing flow so metrics remain comparable.
  useEffect(() => {
    if (!reading) setUiTelemetryContext({ tracesift_view: "upload", tracesift_profile: "none" });
  }, [reading]);
  const navigate = (next: WorkMode) => {
    if (locked) return;
    controller.closeRun();
    if (reading) controller.reset();
    setMode(next);
    if (next !== "record" && available) void controller.loadRecordedProfiles();
  };
  const controlsDisabled = Boolean(state.setupAction) || state.checkingReadiness || !available;
  const command = (title: string, text: string, action: "install" | "init") => <div className="tracesift-setup-command">
    <div><strong>{title}</strong><CopyCommand command={text} action={{ label: title, disabled: controlsDisabled, running: state.setupAction === action, run: () => { void controller.runSetup(action); } }} /></div>
  </div>;
  return <main className="tracesift-focus">
    <header className="tracesift-focus-header"><strong>TraceSift</strong>{state.run.projectPath && <><span aria-hidden="true">/</span><span className="tracesift-project-name" title={state.run.projectPath}>{folderName(state.run.projectPath)}</span></>}<span className="tracesift-local"><HardDriveIcon /> Processed locally</span></header>
    <Tabs value={reading ? "profiles" : mode} onValueChange={value => navigate(value as WorkMode)}>
      <TabsList variant="line" aria-label="TraceSift sections" className="tracesift-focus-tabs">
        {modes.map(option => <TabsTrigger key={option.value} value={option.value} disabled={locked} title={option.detail}>{option.title}</TabsTrigger>)}
      </TabsList>
    </Tabs>
    {available && updateState && <div className="tracesift-update-banner flex items-center justify-between gap-3 rounded-md border p-3 text-sm" role={updateState === "update_required" ? "alert" : "status"}>
      <p>{updateState === "update_required" ? NITRO_UPDATE_REQUIRED_MESSAGE
        : `TraceSift ${targetVersion} is available.`}{readiness?.installedVersion && ` Installed: ${readiness.installedVersion}.`}
        {state.error && <span className="tracesift-error block">{state.error}</span>}</p>
      <Button type="button" size="sm" disabled={controlsDisabled} onClick={() => void controller.runSetup("install")}>
        {state.setupAction === "install" ? <LoaderCircleIcon className="tracesift-command-spinner" /> : null}
        {state.setupAction === "install" ? "Updating…" : "Update"}
      </Button>
    </div>}
    {reading ? <div className="tracesift-focus-reading"><TraceSiftCards controller={controller} onReset={() => { controller.reset(); setMode("profiles"); }} /></div> : <div className={`tracesift-upload tracesift-focus-content${mode === "profiles" ? " is-library" : ""}`}>
      <div className="intro"><h1 className="results-title">{mode === "record" ? "Record a profile" : mode === "upload" ? "Import a profile" : "Profiles"}</h1><p>{mode === "record" ? "Capture JavaScript activity from your running app." : mode === "upload" ? "Open a profile from your machine to start analyzing." : "Your recorded profiles, saved on this machine."}</p></div>
      {!available && <p className="tracesift-error" role="status">This host cannot call the plugin's TraceSift tools.</p>}
      {available && state.checkingReadiness && <p className="tracesift-muted" role="status">Checking TraceSift setup…</p>}
      {available && setup && <section className="tracesift-focus-setup" aria-label="TraceSift setup">
        <h2>TraceSift setup</h2><p>{setup.reason === "missing_cli" ? "Install TraceSift, then initialize the service to start recording." : setup.message}</p>
        {setup.reason === "missing_cli" && command("Install TraceSift", `npm install -g @callstack/tracesift@${targetVersion}`, "install")}
        {(setup.reason === "missing_cli" || setup.reason === "needs_init") && command("Initialize service", "tracesift init", "init")}
        <div className="tracesift-setup-actions"><Button type="button" size="sm" variant="outline" disabled={controlsDisabled} onClick={() => void controller.checkReadiness()}>Check again</Button><a href="https://github.com/callstackincubator/tracesift#usage" target="_blank" rel="noreferrer">Installation guide ↗</a></div>
      </section>}
      {mode === "record" ? <>
        <div className="tracesift-record-intro"><FrameworkBadge framework={framework} /><span>{framework === "nitro" ? "JavaScript CPU Profile" : "Hermes CPU Profile"}</span></div>
        <RunWithTraceSift controller={controller} busy={busy || capturing} />
        <section className="tracesift-running" aria-label="Running app"><h2>Running app <FrameworkBadge framework={appFramework ?? projectFramework} /></h2>
          {state.run.notice && <p className="tracesift-muted" role="status">{state.run.notice}</p>}
          {state.analyzing ? <p className="upload-analyzing" role="status">Analyzing {state.analyzing.name} with TraceSift…</p> : <CapturePane controller={controller} busy={busy} />}
        </section>
        <details className="tracesift-build-details"><summary>Build & source maps</summary><p>Use a profiling build. Source maps are generated automatically on iOS. On Android they are only produced if the app is configured for it.</p><a href="https://github.com/callstackincubator/tracesift" target="_blank" rel="noreferrer">Read about TraceSift ↗</a></details>
      </> : mode === "upload" ? <>
        <div className="tracesift-type-field"><label htmlFor="tracesift-profile-type">Profile type</label><select id="tracesift-profile-type" value={profileType} disabled={busy} onChange={event => setProfileType(event.target.value as TraceSiftProfileType)}>{options.map(option => <option key={option.value} value={option.value}>{option.title}</option>)}</select></div>
        {state.analyzing ? <p className="upload-analyzing" role="status">Analyzing {state.analyzing.name} with TraceSift…</p> : <UploadPane controller={controller} profileType={profileType} busy={busy} />}
        <p className="tracesift-muted">Files stay on this machine.</p>
        <SavedProfiles controller={controller} recent disabled={busy} onViewAll={() => navigate("profiles")} />
      </> : <>
        {state.analyzing && <p className="upload-analyzing" role="status">Analyzing {state.analyzing.name} with TraceSift…</p>}
        <SavedProfiles controller={controller} disabled={busy} canDelete={available && !state.analyzing} />
      </>}
      {state.setupNotice && <p className="tracesift-notice" role="status">{state.setupNotice}</p>}
      {state.error && !(available && updateState) && <p className="tracesift-error" role="alert">{state.error}</p>}
    </div>}
  </main>;
}
