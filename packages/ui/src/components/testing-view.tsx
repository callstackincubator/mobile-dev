import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BotIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CircleIcon, CircleXIcon, CopyIcon, FileCode2Icon, FilePlus2Icon, FlaskConicalIcon, FolderOpenIcon, GripVerticalIcon, HistoryIcon, LoaderCircleIcon, MoreHorizontalIcon, MousePointerClickIcon, PlayIcon, SaveIcon, SquareIcon, Trash2Icon, UserIcon, WandSparklesIcon, XIcon } from "lucide-react";
import type { TestingRuntimeProgress } from "@mobile-dev/shared/testing-runtime.ts";
import { TestingNote } from "./testing-note";
import { PHYSICAL_APPLE_TV_UNVERIFIED, physicalUnavailableHint } from "@mobile-dev/shared/ios-devices.ts";
import type { DeviceAppsStore } from "../device-apps.ts";
import { platformLabel } from "../testing-panel.ts";
import type { TestingPanel } from "../testing-panel.ts";
import { OPEN_STEP, formatRunDuration, testRecorder } from "../test-recorder.ts";
import type { DevicePlatform, TestRunView } from "../test-recorder.ts";
import type { AppleOs } from "@mobile-dev/shared/apple-os.ts";
import { deviceAppleOs, isRecordableDevice, recordablePlatform } from "@mobile-dev/shared/panel-target.ts";
import { allStepOffers, isAgentStep, isPinnedStep, testFileSlug } from "@mobile-dev/shared/test-recording.ts";
import { draftLabel } from "@mobile-dev/shared/test-drafts.ts";
import type { RecordedStep } from "@mobile-dev/shared/test-recording.ts";
import { MenuRow, OFFER_LABEL, OfferIcon, StepCommandList } from "./step-commands.tsx";
import { Branch } from "./cascading-menu.tsx";
import { CODE_TOKEN_CLASS, changedLines, highlightCode } from "../code-highlight.ts";
import { testSourceSuggestions } from "../test-source-suggestions.ts";
import { changeStoredStepCommand, duplicateStoredStep, moveStoredStep, removeStoredStep, storedStepCommands, storedTestSteps, storedTestUntilSource } from "@mobile-dev/shared/stored-test-steps.ts";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { TestingSetup } from "./testing-setup.tsx";
import { MatrixLanes } from "./testing-matrix.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./ui/resizable.tsx";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/base-select.tsx";

/**
 * The project selector: folders the panel has recorded against, plus the system folder picker for
 * any other one. The panel holds the choice and the server persists it.
 */
function TestingProjectPicker({ panel }: { panel: TestingPanel }) {
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const [open, setOpen] = useState(false);
  const selected = state.projects.find(project => project.path === state.projectPath);
  const noProject = panel.noProject;
  const label = noProject ? "No project" : state.projectPath
    ? selected?.name ?? state.projectPath.split("/").filter(Boolean).at(-1) ?? state.projectPath
    : "Choose a project";
  const choose = (projectPath: string) => { setOpen(false); void panel.chooseProject(projectPath); };
  return <div className="flex min-w-0 items-center gap-1">
    <Popover open={open} onOpenChange={value => { setOpen(value); if (value) void panel.refreshProjects(); }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-w-0 max-w-72 justify-between gap-1.5 font-normal" aria-label="Testing project" title={noProject ? "Recording without a project. Tests stay in Mobile Dev." : state.projectPath || "Choose an e2e project"}>
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDownIcon className="shrink-0 transition-transform" style={{ transform: open ? "rotate(180deg)" : undefined }} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex max-h-(--radix-popover-content-available-height) w-max min-w-[min(var(--radix-popover-trigger-width),var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col gap-1 overflow-y-auto p-1 [&_button:not(:disabled)]:cursor-pointer" aria-label="Testing project">
        <Button type="button" variant="ghost" data-testing-no-project aria-pressed={noProject}
          className="h-auto min-h-7 min-w-0 flex-1 justify-start rounded-md px-1.5 py-1 text-left font-normal" onClick={() => { setOpen(false); void panel.useNoProject(); }}>
          <span className="flex min-w-0 items-center gap-2">
            <CheckIcon className={`size-3.5 shrink-0 ${noProject ? "opacity-100" : "opacity-0"}`} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">No project</span>
              <span className="truncate text-xs text-muted-foreground">Tests stay in Mobile Dev</span>
            </span>
          </span>
        </Button>
        {state.projects.map(project => <Button key={project.path} type="button" variant="ghost" data-testing-project-option={project.path} aria-pressed={project.path === state.projectPath}
          className="h-auto min-h-7 min-w-0 flex-1 justify-start rounded-md px-1.5 py-1 text-left font-normal" onClick={() => choose(project.path)}>
          <span className="flex min-w-0 items-center gap-2">
            <CheckIcon className={`size-3.5 shrink-0 ${project.path === state.projectPath ? "opacity-100" : "opacity-0"}`} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{project.name}</span>
              <span className="truncate text-xs text-muted-foreground">{project.path}</span>
            </span>
          </span>
        </Button>)}
        <Button type="button" variant="ghost" data-testing-project-browse disabled={state.pickingProject} className="h-auto min-h-7 justify-start rounded-md px-1.5 py-1 text-left font-normal" onClick={() => { setOpen(false); void panel.pickProject(); }}>
          <FolderOpenIcon />Choose another folder…
        </Button>
      </PopoverContent>
    </Popover>
    {state.pickingProject && <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" role="status"><LoaderCircleIcon className="animate-spin" />Choose a folder…</span>}
  </div>;
}


/** How long ago a draft was last touched, short enough to sit under its name in a row. */
function sinceLabel(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** A group header in the tests list: a disclosure that says how many rows it is holding. */
function ListGroup({ label, count, open, onToggle, attributes, children }: {
  label: string; count: number; open: boolean; onToggle: () => void;
  attributes?: Record<string, string>; children: React.ReactNode;
}) {
  return <div className="flex min-w-0 flex-col">
    <button type="button" {...attributes} aria-expanded={open}
      className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[10px] font-medium uppercase tracking-wide text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      onClick={onToggle}>
      {open ? <ChevronDownIcon className="size-3.5 shrink-0" /> : <ChevronRightIcon className="size-3.5 shrink-0" />}
      <span className="min-w-0 truncate">{label}</span>
      <span className="shrink-0 tabular-nums">{count}</span>
    </button>
    {open && <div className="flex min-w-0 flex-col gap-1 pl-1">{children}</div>}
  </div>;
}

/**
 * The delete a row asks through: the trash icon, and the question in a popover beside it.
 *
 * Deleting a recording throws away steps nothing can replay, and deleting a stored test removes a
 * file from the user's repository; both used to happen on one click of an icon that sits beside
 * the row the user was reaching for. The question hangs off the icon rather than replacing the row
 * so the row it is about stays legible underneath it, and so the question has room to say what
 * will go and that it cannot be undone — which a row the width of a file name does not.
 */
function ConfirmDelete({ question, label, title, disabled, busy, attributes, onConfirm }: {
  /** What is about to go, as the sentence the popover opens with. */
  question: string;
  /** The trash button's own accessible name, e.g. `Delete flow.e2e.ts`. */
  label: string;
  title: string;
  disabled?: boolean;
  busy?: boolean;
  attributes?: Record<string, string>;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="sm" disabled={disabled || busy} {...attributes}
        className="size-7 shrink-0 p-0 text-muted-foreground hover:text-destructive"
        title={title} aria-label={label}>
        {busy ? <LoaderCircleIcon className="animate-spin" /> : <Trash2Icon />}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="flex w-64 flex-col gap-2 p-2.5 [&_button:not(:disabled)]:cursor-pointer"
      role="alertdialog" aria-label={question}>
      <p className="min-w-0 break-words text-xs">{question}</p>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        <Button type="button" size="sm" variant="destructive" data-confirm-delete=""
          onClick={() => { setOpen(false); onConfirm(); }}>Delete</Button>
      </div>
    </PopoverContent>
  </Popover>;
}

/**
 * The flows of this project: the ones that are not stored yet, and the tests the project holds.
 *
 * A flow lives in the panel document until Save writes it into the project, and the host rebuilds
 * that document whenever the user looks at another tool or another chat — so without the first
 * group, a flow they had not saved, or one their agent recorded while they were reading the chat,
 * was simply gone when they came back.
 *
 * The second group is here because saving used to have the same effect for the opposite reason:
 * the draft is deleted once the file exists, so the test the user had just saved left the list.
 * Now it moves — out of **Not stored** and into the project's own tests, which are read from the
 * folder so a test written by hand or by an agent is listed beside the recorded ones. That group
 * starts collapsed: it is the archive, and what is being worked on is above it.
 */
function TestingDraftPicker({ panel }: { panel: TestingPanel }) {
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const recorder = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const [open, setOpen] = useState(false);
  const [unstoredOpen, setUnstoredOpen] = useState(true);
  const [storedOpen, setStoredOpen] = useState(false);
  const agentRecording = state.agent?.active === true || state.agentRun;
  // The one on screen may not be in the list yet: the autosave is debounced, and the first keep of
  // a brand new flow lands a moment after the first step.
  if (state.drafts.length === 0 && !state.draftId && state.tests.length === 0) return null;
  const current = state.drafts.find(draft => draft.id === state.draftId);
  const selectedTest = state.tests.find(test => test.relativePath === state.selectedTestPath);
  const label = selectedTest ? selectedTest.name : current ? draftLabel(current) : recorder.steps.length > 0 ? draftLabel(recorder) : "Tests";
  return <Popover open={open} onOpenChange={value => {
    setOpen(value);
    if (value) { void panel.refreshDrafts(); void panel.refreshTests(); }
  }}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" size="sm" data-testing-drafts className="min-w-0 max-w-64 shrink-0 justify-between gap-1.5 font-normal"
        aria-label="Recordings and tests" title="What has not been stored yet, and the tests this project holds">
        <span className="flex min-w-0 items-center gap-1.5">
          {state.loadingDraft ? <LoaderCircleIcon className="shrink-0 animate-spin" /> : <HistoryIcon className="shrink-0" />}
          <span className="min-w-0 truncate">{label}</span>
        </span>
        <ChevronDownIcon className="shrink-0 transition-transform" style={{ transform: open ? "rotate(180deg)" : undefined }} />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="flex max-h-(--radix-popover-content-available-height) w-max min-w-[min(var(--radix-popover-trigger-width),var(--radix-popover-content-available-width))] max-w-(--radix-popover-content-available-width) flex-col gap-1 overflow-y-auto p-1 [&_button:not(:disabled)]:cursor-pointer" aria-label="Recordings and tests">
      <ListGroup label="Not stored" count={state.drafts.length} open={unstoredOpen}
        attributes={{ "data-testing-group": "unstored" }} onToggle={() => setUnstoredOpen(value => !value)}>
        {state.drafts.map(draft => {
          const selected = draft.id === state.draftId;
          return <span key={draft.id} className="flex min-w-0 items-center gap-1">
            <Button type="button" variant="ghost" data-testing-draft-option={draft.id} aria-pressed={selected} disabled={agentRecording}
              className="h-auto min-h-7 min-w-0 flex-1 justify-start rounded-md px-1.5 py-1 text-left font-normal"
              onClick={() => { setOpen(false); void panel.openDraft(draft.id); }}>
              <span className="flex min-w-0 items-center gap-2">
                <CheckIcon className={`size-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{draftLabel(draft)}</span>
                  <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                    {draft.origin === "agent" ? <BotIcon className="size-3 shrink-0" aria-label="Recorded by an agent" /> : <UserIcon className="size-3 shrink-0" aria-label="Recorded by you" />}
                    {draft.stepCount} step{draft.stepCount === 1 ? "" : "s"}
                    {sinceLabel(draft.updatedAt) ? ` · ${sinceLabel(draft.updatedAt)}` : ""}
                  </span>
                </span>
              </span>
            </Button>
            <ConfirmDelete attributes={{ "data-testing-draft-delete": draft.id }} disabled={agentRecording && selected}
              title={selected ? "Delete this recording and clear the panel" : "Delete this recording"}
              label={`Delete ${draftLabel(draft)}`}
              question={selected
                ? `Delete “${draftLabel(draft)}” and clear the panel? Its ${draft.stepCount} step${draft.stepCount === 1 ? "" : "s"} cannot be brought back.`
                : `Delete “${draftLabel(draft)}”? Its ${draft.stepCount} step${draft.stepCount === 1 ? "" : "s"} cannot be brought back.`}
              onConfirm={() => void panel.deleteDraft(draft.id)} />
          </span>;
        })}
        {state.drafts.length === 0 && <p className="px-1.5 py-1 text-xs text-muted-foreground">Everything recorded here has been saved into the project.</p>}
        <Button type="button" variant="ghost" data-testing-draft-new disabled={agentRecording}
          className="h-auto min-h-7 justify-start rounded-md px-1.5 py-1 text-left font-normal"
          title="Keep what is on screen and start an empty flow."
          onClick={() => { setOpen(false); void panel.newRecording(); }}><FilePlus2Icon />New recording</Button>
      </ListGroup>

      <div className="-mx-1 border-t" />

      <ListGroup label={state.runtimeMode === "bundled" ? "In Testing Studio" : "In the project"} count={state.tests.length} open={storedOpen}
        attributes={{ "data-testing-group": "stored" }} onToggle={() => setStoredOpen(value => !value)}>
        {state.tests.map(stored => {
          const selected = stored.relativePath === state.selectedTestPath;
          return <span key={stored.relativePath} className="flex min-w-0 items-center gap-1" data-testing-test={stored.relativePath}>
            <Button type="button" variant="ghost" data-testing-test-option={stored.relativePath} aria-pressed={selected} disabled={agentRecording}
              className="h-auto min-h-7 min-w-0 flex-1 justify-start gap-2 rounded-md px-1.5 py-1 text-left font-normal" title={stored.relativePath}
              onClick={() => { setOpen(false); void panel.openTest(stored.relativePath); }}>
              <CheckIcon className={`size-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`} />
              <FileCode2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{stored.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {stored.relativePath}{sinceLabel(stored.updatedAt) ? ` · ${sinceLabel(stored.updatedAt)}` : ""}
                </span>
              </span>
            </Button>
            <ConfirmDelete attributes={{ "data-testing-test-delete": stored.relativePath }}
              busy={state.deletingTest === stored.relativePath}
              title={state.runtimeMode === "bundled" ? "Delete this Testing Studio test" : "Delete this test from the project"} label={`Delete ${stored.name}`}
              question={state.runtimeMode === "bundled" ? `Delete ${stored.relativePath} from Testing Studio? It cannot be brought back from here.` : `Delete ${stored.relativePath} from the project? The file is removed and cannot be brought back from here.`}
              onConfirm={() => void panel.deleteTest(stored.relativePath)} />
          </span>;
        })}
        {state.tests.length === 0 && <p className="px-1.5 py-1 text-xs text-muted-foreground">{panel.noProject ? "No Testing Studio tests yet." : "No tests in this project's tests/ folder yet."}</p>}
      </ListGroup>
    </PopoverContent>
  </Popover>;
}

/**
 * The Testing tool: choose an e2e project, launch its app on the mirrored device, then record a
 * deterministic test by tapping the mirror.
 *
 * Recording is not implemented yet — this is the project-and-launch skeleton. The design, including
 * how a tap becomes a selector and when the file is written, is in `docs/testing-panel.md`.
 */
export function TestingView({ panel, deviceApps }: { panel: TestingPanel; deviceApps: DeviceAppsStore }) {
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const devices = useSyncExternalStore(deviceApps.subscribe, deviceApps.getSnapshot);
  const device = devices.device;
  // The Run button's "N devices" needs the device list before the setup popover is ever opened.
  useEffect(() => { if (state.available && state.projectPath) void panel.loadMatrixDevices(); }, [panel, state.available, state.projectPath, state.runtimeMode]);
  if (state.needsRuntime) return <section className="flex h-full flex-col gap-4 p-4" aria-label="Testing Studio">
    <TestingProjectPicker panel={panel} />
    <TestingRuntimeInstall key={state.projectPath} panel={panel} projectPath={state.projectPath} />
  </section>;
  const booted = device?.state === "Booted" || device?.state === "connected";
  const target = state.targets.find(entry => entry.name === state.targetName) ?? state.targets[0];
  const mismatch = panel.targetMismatch;
  // Record needs a target as well as a mirror. In No project mode the foreground app can arrive
  // after the device stream; without a target the recorder has no tree source and an empty fallback
  // looks like an app with no accessible elements.
  const recordable = Boolean(state.projectPath && !state.loadingProject && target?.bundleId
    && booted && isRecordableDevice(device) && !mismatch);
  const deviceId = device?.udid ?? "";
  const platform = device ? recordablePlatform(device) : "ios";
  // Why the recorder cannot start yet, in the order the user has to fix them.
  const appleTv = device !== undefined && device.kind === "physical" && deviceAppleOs(device) === "tvos" && "pairingState" in device ? device : undefined;
  const tvHint = appleTv ? physicalUnavailableHint(appleTv) : undefined;
  const blocker = !state.projectPath ? "Preparing Testing Studio…"
    : state.loadingProject ? ""
      : state.targets.length === 0 ? (panel.noProject ? "Open the app you want to record in the mirror. Testing Studio records against the app in the foreground." : "No mobile app identifier was found. Open the app in the mirror, or use E2E setup to enter one.")
        : !target?.bundleId ? `Target "${target?.name}" has no app identifier. Enter one in E2E setup.`
          : tvHint ? tvHint
          : !booted ? "Recording needs a booted simulator, emulator or connected phone in the mirror. If one is available, choose it from Add device."
            : !isRecordableDevice(device) ? "Pair and trust this iOS device, or authorize USB debugging on this Android phone, or choose a simulator or emulator."
              : mismatch;
  return <section className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 [&_button:not(:disabled)]:cursor-pointer" aria-label="Testing Studio">
    <header className="flex flex-wrap items-center gap-2 border-b pb-3">
      <TestingProjectPicker panel={panel} />
      {state.targets.length > 1 && <Select items={state.targets.map(entry => ({ value: entry.name, label: entry.name }))} value={state.targetName} onValueChange={value => { if (value) panel.selectTarget(value); }}>
        <SelectTrigger id="testing-target-select" size="sm" className="shrink-0 bg-background hover:bg-muted aria-expanded:bg-muted dark:bg-input/30 dark:hover:bg-input/50" aria-label="Target"><SelectValue>{state.targetName || "Target"}</SelectValue></SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false} className="w-max min-w-(--anchor-width) max-w-(--available-width)"><SelectGroup>
          {state.targets.map(entry => <SelectItem key={entry.name} value={entry.name}>{entry.name}{entry.platform && entry.platform !== entry.name ? ` · ${entry.platform}` : ""}</SelectItem>)}
        </SelectGroup></SelectContent>
      </Select>}
      <TestingDraftPicker panel={panel} />
      {state.projectPath && <TestingSetup key={`setup-${state.projectPath}`} panel={panel} />}
      {/* Before the controls, so the `ml-auto` below has one thing to push away from and the
          status does not end up marooned past the right edge of the group. */}
      {state.loadingProject && <span className="flex items-center gap-1 text-xs text-muted-foreground" role="status"><LoaderCircleIcon className="animate-spin" />Reading config…</span>}
      <TestingControls panel={panel} recordable={recordable} deviceId={deviceId} platform={platform} />
    </header>

    <SigningPrompt panel={panel} />
    {state.error && <Alert variant="destructive">
      <AlertTitle>Testing Studio</AlertTitle>
      <AlertDescription>
        <span className="min-w-0 break-words">{state.error}</span>
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => panel.dismissError()}>Dismiss</Button>
      </AlertDescription>
    </Alert>}

    {state.projectWarning && state.runtimeMode !== "bundled" && <Alert><AlertTitle>Testing Studio</AlertTitle><AlertDescription><span>{state.projectWarning}</span></AlertDescription></Alert>}

    {state.selectedTestPath && panel.storedRunHint && !state.agent?.active && <TestingNote tone="warning" data-testing-run-hint
      action={panel.canAddForegroundApp ? <Button type="button" size="xs" variant="outline" data-testing-add-app onClick={() => void panel.repinStoredTest()}>
        Add {platformLabel(panel.foregroundTarget!.platform)} app</Button> : undefined}>{panel.storedRunHint}</TestingNote>}

    {blocker && !state.agent?.active && !(state.selectedTestPath && panel.storedRunHint) && <TestingNote tone={blocker === "Preparing Testing Studio…" ? "info" : "warning"} data-testing-blocker>{blocker}</TestingNote>}

    {appleTv && <TestingNote tone="info" data-testing-apple-tv-unverified>{PHYSICAL_APPLE_TV_UNVERIFIED}</TestingNote>}

    <AgentRecordingBanner panel={panel} />

    <MatrixLanes panel={panel} deviceApps={deviceApps} />

    <TestingRecorder panel={panel} deviceId={deviceId} appleOs={device ? deviceAppleOs(device) : "ios"} />
  </section>;
}

function TestingRuntimeInstall({ panel, projectPath }: { panel: TestingPanel; projectPath: string }) {
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState<TestingRuntimeProgress>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let start: { retry: boolean } | undefined = { retry: attempt > 0 };
    async function poll() {
      if (document.hidden) {
        document.addEventListener("visibilitychange", poll, { once: true });
        return;
      }
      try {
        const next = await panel.runtimeProgress(projectPath, start);
        if (!active) return;
        start = undefined;
        setProgress(next);
        if (next.phase === "failed") setError(next.message ?? "The download failed.");
        else if (next.phase !== "ready") timer = setTimeout(poll, 500);
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : String(failure));
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [panel, projectPath, attempt]);

  if (error) return <Alert variant="destructive">
    <AlertTitle>Testing Studio setup failed</AlertTitle>
    <AlertDescription>{error}
      <Button variant="outline" size="sm" onClick={() => { setError(""); setProgress(undefined); setAttempt(attempt + 1); }}>Retry download</Button>
    </AlertDescription>
  </Alert>;
  const downloading = progress?.phase === "downloading";
  const installing = progress?.phase === "installing";
  const title = downloading ? "Downloading the Testing Studio runtime" : installing ? "Installing the Testing Studio runtime" : "Checking the Testing Studio runtime";
  return <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
    <span role="status" className="flex items-center gap-2 font-medium"><LoaderCircleIcon className="size-4 animate-spin" />{title}</span>
    {downloading && <><progress aria-label="Testing Studio runtime download" className="h-1.5 w-full accent-primary" max={progress.total} value={progress.received} />
      <span className="text-xs tabular-nums text-muted-foreground">{(progress.received / 1e6).toFixed(1)} of {(progress.total / 1e6).toFixed(1)} MB</span></>}
    {(downloading || installing) && <p className="text-xs text-muted-foreground">This version downloads once. Testing Studio opens automatically when it’s ready.</p>}
  </div>;
}

/**
 * What the panel says while the user's own coding agent is writing the flow.
 *
 * The recording lives in the server and the panel polls it, so this is the one thing on screen
 * that says who is driving — and the Stop button is the reason it has to be: the user asked for
 * the recording and must be able to take the mirror back without going via their agent.
 *
 * Once the agent stops, the banner says what was recorded and that nothing has been saved. From
 * there it is an ordinary unsaved recording: the same step list, the same preview, the same Save.
 */
function AgentRecordingBanner({ panel }: { panel: TestingPanel }) {
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const agent = state.agent;
  // An agent's run: the lanes below are live and the user's controls wait for them.
  if (state.agentRun) return <div data-testing-agent-run-banner className="flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-xs" role="status">
    <BotIcon className="size-4 shrink-0 text-primary" aria-hidden />
    <span className="min-w-0 flex-1 break-words"><span className="font-medium">Agent is running tests</span>{state.matrix ? ` — ${state.matrix.lanes.length} device${state.matrix.lanes.length === 1 ? "" : "s"}` : ""}</span>
    <Button type="button" size="sm" variant="outline" data-testing-agent-run-cancel className="shrink-0"
      title="Cancel every lane the agent has running."
      onClick={() => void panel.cancelMatrix()}><SquareIcon />Cancel</Button>
  </div>;
  if (!agent || agent.status === "idle") return null;
  if (agent.active) return <div data-testing-agent-banner className="flex flex-wrap items-center gap-2 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-xs" role="status">
    <BotIcon className="size-4 shrink-0 text-primary" aria-hidden />
    <span className="min-w-0 flex-1 break-words"><span className="font-medium">Agent is recording</span>{agent.goal ? ` — ${agent.goal}` : ""}</span>
    <span className="shrink-0 tabular-nums text-muted-foreground">{agent.steps} step{agent.steps === 1 ? "" : "s"}</span>
    <Button type="button" size="sm" variant="outline" data-testing-agent-stop className="shrink-0"
      title="Stop the agent's recording. The steps it has written stay here for you to adjust."
      onClick={() => void panel.stopAgent()}><SquareIcon />Stop</Button>
  </div>;
  // The handover. It says what is there and what has *not* happened, because "recorded" reads as
  // "saved" to anyone who did not watch it: nothing is in the project until the user saves it.
  return <p data-testing-agent-handover className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status">
    {agent.status === "aborted" ? "The agent stopped recording" : "The agent finished recording"}
    {` ${agent.steps} step${agent.steps === 1 ? "" : "s"}`}{agent.note ? ` — ${agent.note}` : ""}.
    {agent.savedPath ? ` Saved in Testing Studio as ${agent.savedPath}.` : " Nothing has been saved or run: adjust the steps below, then press Save."}
  </p>;
}

/**
 * Launch, Record and Run test: the three things done to the app, as one control group.
 *
 * They are one row, one gap and one button size because they are read as one sequence — launch the
 * app, record against it, run what was recorded. Launch used to sit outside this group and be
 * pushed to the far end of the header by `sm:ml-auto`, which put the first step of that sequence
 * furthest from the other two and left it to wrap on its own in a narrow panel. It keeps the solid
 * variant: it is the one step that has to happen before the rest mean anything, and that is a
 * difference worth seeing — the height, padding, gap and icon treatment are the primitive's own
 * and are now identical across all three.
 */
function TestingControls({ panel, recordable, deviceId, platform }: { panel: TestingPanel; recordable: boolean; deviceId: string; platform: DevicePlatform }) {
  const state = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const panelState = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const recording = state.recordingDeviceId === deviceId && deviceId !== "";
  // While an agent is recording, the device is its own: a launch would reset the app under the
  // flow, and Record would arm a second driver on one screen.
  const agentRecording = panelState.agent?.active === true || panelState.agentRun;
  // `ml-auto` on the group, not on any button in it: the header is one flex row, so the free
  // space between what names the project and what acts on it belongs to the gap between them.
  // The group keeps its own gap and sizes, and on a header too narrow to hold both it wraps whole
  // onto the next line rather than crowding or clipping the picker.
  return <div data-testing-controls className="flex min-w-0 flex-wrap items-center gap-2 ml-auto">
    <Button type="button" size="sm" data-testing-launch disabled={!panel.canLaunch || agentRecording} onClick={() => void panel.launchApp()}>
      {panelState.launching ? <LoaderCircleIcon className="animate-spin" /> : <PlayIcon />}
      {panelState.appLaunched ? "Relaunch app" : "Launch app"}
    </Button>
    {panelState.selectedTestPath ? <Button type="button" size="sm" variant="outline" data-testing-new-from-preview
      onClick={() => void panel.newRecording()}><FilePlus2Icon />New recording</Button> : agentRecording
      // The agent's own Stop is on the banner, where the goal it is recording for is: one Stop,
      // beside what it stops.
      ? null
      : state.sourceOverride !== undefined
        ? <Button type="button" size="sm" variant="outline" data-testing-new-from-source
            onClick={() => void panel.newRecording()}><FilePlus2Icon />New recording</Button>
      : recording
        ? <Button type="button" size="sm" variant="outline" data-testing-stop onClick={() => testRecorder.stop()}><SquareIcon />Stop</Button>
        : state.steps.length > 0
          ? <RecordMenu panel={panel} deviceId={deviceId} platform={platform} recordable={recordable} steps={state.steps.length} />
          : <Button type="button" size="sm" variant="outline" data-testing-record disabled={!recordable}
            onClick={() => void panel.startRecording(deviceId, platform)}><CircleIcon />Record</Button>}
    <Button type="button" size="sm" variant="outline" data-testing-run disabled={panelState.selectedTestPath ? !panel.canRunStored : !panel.canRun}
      title={panelState.selectedTestPath && panel.storedRunHint ? panel.storedRunHint : panel.runsOnMatrix ? `Run the current preview on ${panel.matrixRunCount === 1 ? panel.matrixSelection[0]!.name : `${panel.matrixRunCount} devices, up to ${panelState.matrixLimit} at once,`} without saving it.` : "Run the current preview without saving it. Recording stops because the runner needs the device to itself."}
      onClick={() => void (panelState.selectedTestPath ? panel.runStoredTest() : panel.runTest())}>
      {panelState.running ? <LoaderCircleIcon className="animate-spin" /> : <FlaskConicalIcon />}{panel.runsOnMatrix ? (panel.matrixRunCount === 1 ? `Run on ${panel.matrixSelection[0]!.name}` : `Run on ${panel.matrixRunCount} devices`) : "Run test"}
    </Button>
    {state.resolving && <span className="flex items-center gap-1 text-xs text-muted-foreground" role="status"><LoaderCircleIcon className="animate-spin" />Reading the screen…</span>}
  </div>;
}

/**
 * What Record does when there are already steps.
 *
 * It used to decide on its own, from whether the recording was dirty: steps survived while they
 * were unsaved and were wiped the moment they had been saved — and saving stops the recording, so
 * the very next Record threw away the flow the user had just written. The condition was sound and
 * invisible, which is the worst a destructive default can be. The question is small enough to ask.
 *
 * Escape dismisses it without recording: a popover that starts something on the way out is one
 * nobody can back out of.
 */
function RecordMenu({ panel, deviceId, platform, recordable, steps }: { panel: TestingPanel; deviceId: string; platform: DevicePlatform; recordable: boolean; steps: number }) {
  const [open, setOpen] = useState(false);
  const choose = (keepSteps: boolean) => { setOpen(false); void panel.startRecording(deviceId, platform, keepSteps); };
  const count = `${steps} step${steps === 1 ? "" : "s"}`;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" size="sm" variant="outline" data-testing-record disabled={!recordable}><CircleIcon />Record</Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="flex w-64 flex-col gap-1 p-1.5 [&_button:not(:disabled)]:cursor-pointer"
      role="menu" aria-label="Record">
      <p className="px-2.5 pb-0.5 pt-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        This flow has {count}
      </p>
      <MenuRow icon={<PlayIcon className="size-4 shrink-0 text-muted-foreground" />} attributes={{ "data-testing-record-resume": "" }}
        title={`Keep the ${count} and record the next one after them`} onClick={() => choose(true)}>Resume</MenuRow>
      <MenuRow icon={<Trash2Icon className="size-4 shrink-0 text-muted-foreground" />} attributes={{ "data-testing-record-new": "" }}
        title={`Clear the ${count} and start a new flow`} onClick={() => choose(false)}>New</MenuRow>
    </PopoverContent>
  </Popover>;
}

/**
 * The emitted test, with the lines a step just added called out.
 *
 * The whole file is re-emitted on every change, so what is new has to be recovered by comparing
 * with what was shown last. That is held in a ref rather than state: it is derived from the
 * source and recomputing it during the render that shows the source keeps the two in step, where
 * an effect would flash the new lines unmarked for a frame. `generation` remounts the marked
 * lines so their animation runs again for the next step, instead of only on the first.
 */
function TestPreview({ source, run, highlightedLines, playUntil, onPlayUntil }: {
  source: string; run?: TestRunView; highlightedLines?: { from: number; to: number };
  /** Which step each line belongs to, so a line can be run up to. Empty when nothing can be run. */
  playUntil?: ReadonlyMap<number, { stepId: string; label: string }>;
  onPlayUntil?: (stepId: string) => void;
}) {
  const shown = useRef({ source: "", range: [0, 0] as [number, number], generation: 0 });
  if (shown.current.source !== source) {
    const previous = shown.current.source;
    shown.current = {
      source,
      // Nothing was on screen before, so nothing arrived: opening the panel is not a change.
      range: previous ? changedLines(previous.split("\n"), source.split("\n")) : [0, 0],
      generation: shown.current.generation + 1,
    };
  }
  const { range: [from, to], generation } = shown.current;
  // The preview is a well the panel contains, not a card sitting on it. The muted surface reads
  // as recessed in light mode, but in dark mode it is *lighter* than the panel behind it, so the
  // well is cut deeper there instead of being lifted out of the pane.
  return <pre data-testing-preview className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed dark:bg-black/15"><code>
    {source.split("\n").map((line, index) => {
      const added = index >= from && index < to;
      // The report's lines are 1-based, as the file's own line numbers are.
      const mark = run?.lines[index + 1];
      const highlighted = highlightedLines && index + 1 >= highlightedLines.from && index + 1 <= highlightedLines.to;
      // Play until here. Only on a line the runner executes: the imports, the comments and the
      // closing brace are not somewhere a run can stop, so they are not offered as one.
      const play = onPlayUntil ? playUntil?.get(index + 1) : undefined;
      return <span key={added ? `new-${generation}-${index}` : `line-${index}`} data-testing-preview-line={index + 1}
        className={`testing-preview-line${added ? " is-new" : ""}${highlighted ? " is-step-highlighted" : ""}`}>
        {/* Two columns: a fixed gutter and the code. That is why the code does not move when a run
            starts, and why a mark stays level with the first row of a line that wraps — the mark is
            a sibling of the whole line, not a character at the front of it.
            The run's own state is announced once, above the preview; a mark per line would read the
            whole file out. So the gutter is decoration, and `aria-hidden` throughout. */}
        {/* Only a tick fades. A failing mark is what says where the run broke, so it stays. */}
        {/* The file's own line numbers. They are what the runner's report, an error and this panel
            all point at, so reading one off the preview should not mean counting rows. Decoration
            like the mark beside them — announced nowhere — and outside the selection, so copying
            the preview gives the code and not a column of numbers with it. */}
        <span className="testing-preview-number" aria-hidden>{index + 1}</span>
        <span className={`testing-run-mark${mark ? ` is-${mark}` : ""}${run?.fading && mark === "passed" ? " is-fading" : ""}`} aria-hidden>
          {mark === "running" ? <LoaderCircleIcon className="size-3 animate-spin" />
            : mark === "passed" ? <CheckIcon className="size-3" />
              : mark === "failed" ? <CircleXIcon className="size-3" /> : null}
        </span>
        {/* The gutter holds one thing at a time: hovering a line swaps its mark for the play that
            runs the flow up to it, and the mark comes back when the pointer leaves. It is a real
            button rather than a click target on the line, so it is reachable by keyboard and says
            what it does — the mark beside it is decoration, this is not. */}
        {play && <button type="button" data-testing-play-until={index + 1} className="testing-play-until"
          title={`Run the test up to and including ${play.label}, and no further`}
          aria-label={`Run the test up to ${play.label}, line ${index + 1}`}
          onClick={() => onPlayUntil?.(play.stepId)}><PlayIcon className="size-3" /></button>}
        <span className="testing-preview-code">
          {highlightCode(line).map((token, position) =>
            token.kind === "plain"
              ? <span key={position}>{token.text}</span>
              : <span key={position} className={CODE_TOKEN_CLASS[token.kind]}>{token.text}</span>)}
        </span>
      </span>;
    })}
  </code></pre>;
}

/** A code edit is local until Save; Cancel leaves the current test untouched. */
function PreviewEditor({ source, onCancel, onSave, saving }: {
  source: string; onCancel: () => void; onSave: (source: string) => void; saving: boolean;
}) {
  const [value, setValue] = useState(source);
  const highlighted = useRef<HTMLPreElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [completionOpen, setCompletionOpen] = useState(false);
  const [selectedSuggestion, setSelectedSuggestion] = useState(0);
  const [completionPosition, setCompletionPosition] = useState({ left: 8, top: 8 });
  const completion = completionOpen ? testSourceSuggestions(value, cursor) : undefined;
  const placeCompletion = (input: HTMLTextAreaElement, nextValue: string, position: number) => {
    const before = nextValue.slice(0, position);
    const lines = before.split("\n");
    const style = getComputedStyle(input);
    const fontSize = parseFloat(style.fontSize) || 11;
    const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.625;
    const characterWidth = fontSize * 0.6;
    const left = (parseFloat(style.paddingLeft) || 8) + (lines.at(-1)?.length ?? 0) * characterWidth - input.scrollLeft;
    const below = (parseFloat(style.paddingTop) || 8) + lines.length * lineHeight - input.scrollTop;
    setCompletionPosition({
      left: Math.max(6, Math.min(left, Math.max(6, input.clientWidth - 220))),
      top: Math.max(6, below + 174 > input.clientHeight ? below - 174 : below),
    });
  };
  const acceptCompletion = (item: NonNullable<typeof completion>["items"][number]) => {
    if (!completion || !inputRef.current) return;
    const next = value.slice(0, completion.from) + item.insert + value.slice(completion.to);
    const nextCursor = completion.from + item.insert.length - (item.cursorBack ?? 0);
    setValue(next);
    setCursor(nextCursor);
    setSelectedSuggestion(0);
    setCompletionOpen(Boolean(testSourceSuggestions(next, nextCursor)));
    placeCompletion(inputRef.current, next, nextCursor);
    inputRef.current.focus();
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(nextCursor, nextCursor));
  };
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-testing-source-editor>
    <div className="testing-source-editor-code bg-muted/40 dark:bg-black/15">
      <pre ref={highlighted} aria-hidden="true" data-testing-source-highlight><code>
        {value.split("\n").map((line, index) => <span key={index} className="testing-source-editor-line">
          <span className="testing-source-editor-number" data-testing-source-line-number>{index + 1}</span>
          {highlightCode(line).map((token, position) => <span key={position} className={CODE_TOKEN_CLASS[token.kind]}>{token.text}</span>)}
          {line.length === 0 ? "\u200b" : null}
        </span>)}
      </code></pre>
      <textarea ref={inputRef} autoFocus aria-label="Test source" data-testing-source-input spellCheck={false} wrap="off"
        aria-autocomplete="list" aria-controls={completion ? "testing-source-suggestions" : undefined}
        aria-activedescendant={completion ? `testing-source-suggestion-${selectedSuggestion}` : undefined}
        className="testing-source-editor-input" value={value} onChange={event => {
          const input = event.currentTarget;
          setValue(input.value);
          setCursor(input.selectionStart);
          setSelectedSuggestion(0);
          setCompletionOpen(input.selectionStart === input.selectionEnd);
          placeCompletion(input, input.value, input.selectionStart);
        }}
        onBlur={() => setCompletionOpen(false)} onClick={() => setCompletionOpen(false)}
        onScroll={event => {
          if (!highlighted.current) return;
          highlighted.current.scrollTop = event.currentTarget.scrollTop;
          highlighted.current.scrollLeft = event.currentTarget.scrollLeft;
          if (completionOpen) placeCompletion(event.currentTarget, value, cursor);
        }}
        onKeyDown={event => {
          if (completion && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setSelectedSuggestion(current => (current + (event.key === "ArrowDown" ? 1 : -1) + completion.items.length) % completion.items.length);
            return;
          }
          if (completion && (event.key === "Enter" || event.key === "Tab")) {
            event.preventDefault();
            acceptCompletion(completion.items[selectedSuggestion]);
            return;
          }
          if (event.key === "Escape" && completion) { event.preventDefault(); setCompletionOpen(false); return; }
          if (["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) setCompletionOpen(false);
          if (event.key !== "Tab" || event.shiftKey) return;
          event.preventDefault();
          const input = event.currentTarget;
          const start = input.selectionStart, end = input.selectionEnd;
          const next = `${value.slice(0, start)}  ${value.slice(end)}`;
          setValue(next);
          requestAnimationFrame(() => { input.selectionStart = input.selectionEnd = start + 2; });
        }} />
      {completion && <div id="testing-source-suggestions" role="listbox" aria-label="Test code suggestions"
        data-testing-source-suggestions className="testing-source-suggestions" style={completionPosition}>
        {completion.items.map((item, index) => <button key={item.label} type="button" role="option"
          id={`testing-source-suggestion-${index}`} aria-selected={index === selectedSuggestion}
          data-testing-source-suggestion={item.label} className="testing-source-suggestion"
          onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSelectedSuggestion(index)}
          onClick={() => acceptCompletion(item)}>{item.label}{item.detail
            ? <span className="block truncate text-[10px] text-muted-foreground">{item.detail}</span>
            : <span className="text-muted-foreground">{item.insert.startsWith(item.label) ? item.insert.slice(item.label.length) : ""}</span>}</button>)}
      </div>}
    </div>
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" data-testing-source-cancel onClick={onCancel}>Cancel</Button>
      <Button type="button" size="sm" data-testing-source-save disabled={saving || !value.trim()}
        onClick={() => onSave(value)}><SaveIcon />Save</Button>
    </div>
  </div>;
}

/** Source-backed drafts and project files have the same editable awaited-call rows. */
function SourceStepList({ source, mode, onEdit, onHoverLine }: {
  source: string; mode: "source" | "stored"; onEdit: (source: string) => void;
  onHoverLine?: (line: number | undefined) => void;
}) {
  const steps = storedTestSteps(source);
  const [draggingLine, setDraggingLine] = useState<number>();
  const [overLine, setOverLine] = useState<number>();
  const prefix = mode === "stored" ? "data-testing-stored" : "data-testing-source";
  return <ol className="flex flex-col gap-1 text-xs" {...{ [`${prefix}-steps`]: "" }}>
    {steps.map((step, index) => {
      const editable = Boolean(storedTestUntilSource(source, step.line));
      return <li key={step.line}>
        <div {...{ [`${prefix}-step`]: String(step.line) }} draggable={editable}
          className={`group/step flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs ${draggingLine === step.line ? "opacity-50" : ""} ${overLine === step.line && draggingLine !== step.line ? "border-primary" : ""}`}
          onMouseEnter={() => onHoverLine?.(step.line)} onMouseLeave={() => onHoverLine?.(undefined)}
          onDragStart={event => { if (!editable) return; setDraggingLine(step.line); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(step.line)); }}
          onDragEnd={() => { setDraggingLine(undefined); setOverLine(undefined); }}
          onDragOver={event => { if (draggingLine === undefined || !editable) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; setOverLine(step.line); }}
          onDrop={event => {
            event.preventDefault();
            if (draggingLine !== undefined && editable) onEdit(moveStoredStep(source, draggingLine, step.line));
            setDraggingLine(undefined); setOverLine(undefined);
          }}>
          <GripVerticalIcon aria-hidden className={`size-3.5 shrink-0 text-muted-foreground opacity-40 group-hover/step:opacity-100 ${editable ? "cursor-grab" : ""}`} />
          <span className="w-4 shrink-0 text-right text-muted-foreground">{index + 1}</span>
          <button type="button" className="min-w-0 flex-1 truncate text-left font-mono" title={step.label}
            onFocus={() => onHoverLine?.(step.line)} onBlur={() => onHoverLine?.(undefined)}>{step.label}</button>
          <SourceStepMenu source={source} step={step} index={index} mode={mode} onEdit={onEdit} editable={editable} />
          <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove step ${index + 1}`}
            {...{ [`${prefix}-remove`]: String(step.line) }} disabled={!editable}
            title={editable ? "Remove this step" : "Edit this multi-line call in Preview"}
            onClick={() => onEdit(removeStoredStep(source, step.line))}><XIcon /></Button>
        </div>
      </li>;
    })}
    {steps.length === 0 && <li className="rounded-lg border border-dashed px-3 py-5 text-center text-muted-foreground">No awaited calls found in this file.</li>}
  </ol>;
}

function SourceStepMenu({ source, step, index, mode, onEdit, editable }: {
  source: string; step: ReturnType<typeof storedTestSteps>[number]; index: number;
  mode: "source" | "stored"; onEdit: (source: string) => void; editable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const prefix = mode === "stored" ? "data-testing-stored" : "data-testing-source";
  const commands = editable ? storedStepCommands(step) : [];
  const hold = () => { if (leaving.current) clearTimeout(leaving.current); };
  const close = () => { hold(); setOpen(false); };
  const release = () => {
    hold();
    const closeWhenBranchLeaves = () => {
      if (document.querySelector(`[${prefix}-commands-panel="${step.line}"]`))
        leaving.current = setTimeout(closeWhenBranchLeaves, 120);
      else close();
    };
    leaving.current = setTimeout(closeWhenBranchLeaves, 120);
  };
  useEffect(() => () => hold(), []);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-xs"
      {...{ [`${prefix}-step-menu`]: String(step.line) }} aria-label={`Edit step ${index + 1}`}
      className="shrink-0"
      onMouseEnter={() => setOpen(true)}><MoreHorizontalIcon /></Button></PopoverTrigger>
    <PopoverContent align="end" className="flex w-60 max-h-(--radix-popover-content-available-height) flex-col gap-1 overflow-y-auto p-1.5 [&_button:not(:disabled)]:cursor-pointer"
      role="menu" aria-label={`Step ${index + 1}`} onMouseEnter={hold} onMouseLeave={release}>
      <MenuRow icon={<CopyIcon className="size-4 shrink-0 text-muted-foreground" />} title={editable ? "Duplicate this step" : "Edit this multi-line call in Preview"}
        attributes={{ [`${prefix}-duplicate`]: String(step.line) }} disabled={!editable}
        onClick={() => { close(); onEdit(duplicateStoredStep(source, step.line)); }}>Duplicate</MenuRow>
      <Branch label={`Change command for step ${index + 1}`} width={STEP_COMMANDS_WIDTH} align="top" side="left"
        attributes={{ [`${prefix}-commands-panel`]: String(step.line) }}
        renderRow={handlers => <MenuRow chevron icon={<OfferIcon kind="tap" />}
          attributes={{ [`${prefix}-commands`]: String(step.line) }}
          onOpen={handlers.onOpen} onClick={handlers.onClick}>Change command</MenuRow>}>
        {commands.length ? commands.map(command => <MenuRow key={command.id} title={`Change to ${command.label}`}
          attributes={{ [`${prefix}-command`]: command.id }}
          onClick={() => { close(); onEdit(changeStoredStepCommand(source, step.line, command.id)); }}>{command.label}</MenuRow>)
          : <p className="px-2 py-1 text-xs text-muted-foreground">No compatible commands for this call. Edit it in Preview.</p>}
      </Branch>
    </PopoverContent>
  </Popover>;
}

/** A project file's awaited calls can be edited in a temporary working copy. */
/**
 * The apps a Testing Studio test runs against, one per platform, with a way to take the app in front: on
 * the recorded platform it replaces that app, on the other it adds one so the test runs on both.
 */
/** One app a Testing Studio test runs: its platform as a tag, then its id, cut short with the whole id on hover. */
function AppBadge({ platform, bundleId, title, ...attributes }: { platform: "ios" | "android"; bundleId: string; title: string } & Record<`data-${string}`, string | undefined>) {
  return <span {...attributes} title={title} className="inline-flex h-6 min-w-0 max-w-64 items-center overflow-hidden rounded-md border text-[11px]">
    <span className="flex h-full shrink-0 items-center border-r bg-muted px-1.5 font-medium text-muted-foreground">{platformLabel(platform)}</span>
    <span className="truncate px-1.5 font-mono">{bundleId}</span>
  </span>;
}

function PinnedApp({ panel }: { panel: TestingPanel }) {
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const pinned = panel.storedTarget;
  const front = panel.foregroundTarget;
  const apps = panel.storedApps;
  const added = pinned ? (["ios", "android"] as const).filter(platform => platform !== pinned.platform && apps[platform]) : [];
  const current = front ? apps[front.platform] : undefined;
  // Adding the other platform's app is the run hint's action, beside the reason it is needed.
  const canRepin = Boolean(front) && !state.running && current !== front!.bundleId && !panel.canAddForegroundApp;
  const label = !pinned || !front ? "Pin current app"
    : front.platform === pinned.platform ? "Use current app"
    : current ? `Use current ${platformLabel(front.platform)} app` : `Add ${platformLabel(front.platform)} app`;
  return <span data-testing-pinned-app className="flex min-w-0 flex-wrap items-center gap-1.5">
    {pinned ? <AppBadge platform={pinned.platform} bundleId={pinned.bundleId} title={`Recorded on ${platformLabel(pinned.platform)} against ${pinned.bundleId}. Runs there always open it, whatever is in front.`} />
      : <Badge variant="outline" className="h-auto py-0.5 font-normal text-muted-foreground" title="Not pinned yet. The first run pins the app in front.">No app pinned</Badge>}
    {added.map(platform => <AppBadge key={platform} platform={platform} bundleId={apps[platform]!} data-testing-added-app={platform} title={`Added for ${platformLabel(platform)}, so this test also runs there.`} />)}
    {canRepin && <Button type="button" size="xs" variant="ghost" data-testing-repin title={pinned && front!.platform !== pinned.platform ? `Run this test on ${platformLabel(front!.platform)} with ${front!.bundleId}, the app in front. The ${platformLabel(pinned.platform)} app stays.` : `Pin this test to ${front!.bundleId}, the app in front`} onClick={() => void panel.repinStoredTest()}>{label}</Button>}
  </span>;
}

/** Why the run failed, as a chip under the verdict, so a long reason does not crowd the header. */
function RunFailureReason({ run }: { run: { state: string; error?: string } | null | undefined }) {
  if (run?.state !== "failed" || !run.error) return null;
  return <Badge variant="outline" data-testing-run-error role="alert" title={run.error}
    className="h-auto max-w-full self-start justify-start gap-1.5 whitespace-normal break-words border-destructive/30 bg-destructive/10 py-1 text-left font-normal text-destructive">
    <CircleXIcon className="size-3 shrink-0" /><span className="min-w-0">{run.error}</span>
  </Badge>;
}

/**
 * After a Testing Studio test fails on the platform it was not recorded on: offers to pick the failed
 * line's element on this platform, which keeps the recorded locator for the other one behind a
 * `platform` branch. While picking, says what to do on the mirror.
 */
function ReRecordLine({ panel }: { panel: TestingPanel }) {
  useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const recorder = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const mirrored = panel.mirroredPlatform;
  if (recorder.picking && mirrored) return <TestingNote data-testing-rerecord-picking
    icon={recorder.preparing ? <LoaderCircleIcon className="mt-px size-3.5 shrink-0 animate-spin" /> : <MousePointerClickIcon className="mt-px size-3.5 shrink-0" />}
    action={<Button type="button" size="xs" variant="ghost" onClick={() => panel.cancelReRecord()}>Cancel</Button>}>
    {recorder.preparing ? `Reading the ${platformLabel(mirrored)} screen…` : <>Right-click the element on the {platformLabel(mirrored)} mirror, then choose <span className="font-medium text-foreground">Insert</span>.</>}
  </TestingNote>;
  const target = panel.reRecord;
  if (!target) return null;
  const { line } = target;
  const label = platformLabel(target.platform);
  // The same note whichever mirror is active: the button brings the failing platform's mirror forward.
  return <TestingNote data-testing-rerecord icon={<WandSparklesIcon className="mt-px size-3.5 shrink-0" />}
    action={<Button type="button" size="xs" variant="outline" data-testing-rerecord-line={line} onClick={() => void panel.reRecordStoredLine(line)}
      title={`Pick the element on the ${label} mirror. Line ${line} keeps its current locator on the other platform.`}>Re-record on {label}</Button>}>
    <span className="font-medium text-foreground">Line {line}</span> may need a different locator on {label}. Pick the element there, and the other platform keeps its own.
  </TestingNote>;
}

function StoredTestPreview({ panel, source, path, loading }: { panel: TestingPanel; source: string; path: string; loading: boolean }) {
  const panelState = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const recorder = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const [highlightedLine, setHighlightedLine] = useState<number>();
  const [editing, setEditing] = useState(false);
  const steps = storedTestSteps(source);
  const playUntil = new Map<number, { stepId: string; label: string }>();
  if (recorder.run?.state !== "running") {
    for (const [index, line] of source.split("\n").entries()) {
      if (/^\s*await\s+.+;\s*$/.test(line)) playUntil.set(index + 1, { stepId: String(index + 1), label: `line ${index + 1}` });
    }
  }
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-testing-stored-preview>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{path}</span>
      {panelState.runtimeMode === "bundled" && <PinnedApp panel={panel} />}
      {panelState.selectedTestStaged && <>
        <span className="text-amber-600 dark:text-amber-400" role="status">Unsaved edits are temporary and may be lost until you Save.</span>
        <Button type="button" size="sm" variant="ghost" data-testing-stored-undo disabled={panelState.saving}
          onClick={() => void panel.undoStoredTest()}>Undo edits</Button>
        <Button type="button" size="sm" data-testing-stored-save disabled={panelState.saving}
          onClick={() => void panel.saveStoredTest()}><SaveIcon />Save</Button>
      </>}
    </div>
    {loading ? <p className="flex items-center gap-1 text-xs text-muted-foreground" role="status"><LoaderCircleIcon className="size-3 animate-spin" />Reading test…</p>
      : <ResizablePanelGroup id="testing-stored-panels" orientation="horizontal" className="min-h-0 flex-1 gap-3" aria-label="Saved test preview and steps">
        <ResizablePanel id="testing-stored-source" defaultSize="60%" minSize="20%" maxSize="85%">
          <section className="flex h-full min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg border p-3" aria-label="Preview">
            <p className="flex items-center gap-2 text-xs font-medium">Preview
              <Button type="button" size="sm" variant="ghost" className={editing ? "bg-accent text-accent-foreground" : undefined} data-testing-source-edit aria-pressed={editing}
                disabled={editing || panelState.running || panelState.saving} onClick={() => setEditing(true)}>Edit</Button>
              {recorder.run?.state === "running" && <span role="status" className="text-muted-foreground">Running…</span>}
              {recorder.run?.state === "passed" && <span role="status" className="text-emerald-600">Passed</span>}
              {recorder.run?.state === "failed" && <span role="status" className="text-red-600">Failed</span>}
            </p>
            <RunFailureReason run={recorder.run} />
            <ReRecordLine panel={panel} />
            {editing ? <PreviewEditor source={source} saving={panelState.saving}
              onCancel={() => setEditing(false)} onSave={value => { panel.editStoredTest(value); setEditing(false); void panel.saveStoredTest(); }} />
              : <TestPreview source={source} run={recorder.run}
              highlightedLines={highlightedLine === undefined ? undefined : { from: highlightedLine, to: highlightedLine }}
              playUntil={playUntil} onPlayUntil={panel.canRunStored ? line => void panel.runStoredTest(Number(line)) : undefined} />}
          </section>
        </ResizablePanel>
        <ResizableHandle withHandle aria-label="Resize the preview and the steps" />
        <ResizablePanel id="testing-stored-steps" defaultSize="40%" minSize="15%" maxSize="80%">
          <section className="flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden rounded-lg border p-3" aria-label="Steps">
            <p className="flex items-center gap-2 text-xs font-medium">Steps <span className="font-normal text-muted-foreground">{steps.length}</span></p>
            <div className="min-h-0 flex-1 overflow-y-auto pr-1"><SourceStepList source={source} mode="stored"
              onEdit={value => panel.editStoredTest(value)} onHoverLine={setHighlightedLine} /></div>
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>}
  </div>;
}

/**
 * The recorder: the steps taken so far and the test they emit. The taps themselves are captured on
 * the mirror canvas by the simulator panel, which holds the device connection; this is the readout
 * and the controls.
 */
function TestingRecorder({ panel, deviceId, appleOs }: { panel: TestingPanel; deviceId: string; appleOs: AppleOs }) {
  const state = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const panelState = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const recording = state.recordingDeviceId === deviceId && deviceId !== "";
  // Not while the agent is still writing the flow: saving half of one is a file the user did not
  // ask for, and the agent is told to hand over rather than to save.
  const saveable = Boolean(panelState.projectPath) && (state.steps.length > 0 || Boolean(state.sourceOverride)) && !panelState.saving && !panelState.agent?.active && !panelState.agentRun;
  const [editing, setEditing] = useState(false);
  const sourceSteps = state.sourceOverride === undefined ? undefined : storedTestSteps(state.sourceOverride);
  const [hoveredStep, setHoveredStep] = useState<string>();
  const [focusedStep, setFocusedStep] = useState<string>();
  /**
   * The highlight goes the moment the pointer leaves the row, and a row that has already been left
   * cannot take it from the one the pointer is on now.
   *
   * What made leaving a step *re-light* its lines was never the clearing — it was the preview's
   * own arrival animation being cancelled while the line was highlighted and restarted when it no
   * longer was; see `.is-step-highlighted` in `style.css`. With that gone, clearing on the row's
   * own leave is exactly right. The guard stays because the browser dispatches the leave of one
   * row and the enter of the next together, and the order is not guaranteed to be the one the eye
   * follows: clearing only when the id still matches means the row under the pointer wins
   * whichever event lands last.
   */
  const hoverStep = useCallback((stepId: string | undefined) => setHoveredStep(stepId), []);
  const unhoverStep = useCallback((stepId: string) =>
    setHoveredStep(current => current === stepId ? undefined : current), []);
  const highlightedStep = hoveredStep ?? focusedStep;
  const spans = testRecorder.emitted.spans;
  const highlightedLines = spans.find(span => span.stepId === highlightedStep);
  /**
   * Which step each line of the preview came from, so a line can offer to run the flow up to it.
   *
   * Only the awaited calls, which are the lines the runner reports a step for. A step can carry a
   * TODO comment above its call, and a comment is not somewhere a run can stop: a play beside one
   * would promise a line the runner never executes. The gutter marks exactly these lines too, so
   * what offers to be run and what comes back marked are the same set.
   *
   * Nothing is built while a run is in flight — the gutter is the run's own then, and a second run
   * cannot start anyway.
   *
   * Built on every render, like the spans it reads: both are one pass over the steps, and the
   * file is re-emitted whenever those change, so there is nothing a memo could hold on to.
   */
  const playUntil = new Map<number, { stepId: string; label: string }>();
  if (state.run?.state !== "running" && sourceSteps === undefined) {
    // The app opening is the first thing the runner does and the first thing a flow breaks on, so
    // it is somewhere a run can stop too — the one line of the header that is a call at all.
    const open = testRecorder.emitted.calls[0];
    if (open !== undefined) playUntil.set(open, { stepId: OPEN_STEP, label: "the app opening" });
    for (const [index, span] of spans.entries()) {
      const step = state.steps[index];
      const label = step ? `step ${index + 1} (${step.label})` : `step ${index + 1}`;
      for (const line of span.calls) playUntil.set(line, { stepId: span.stepId, label });
    }
  }
  const playUntilStep = useCallback((stepId: string) => { void panel.runTest({ untilStepId: stepId }); }, [panel]);
  if (panelState.selectedTestPath) return <StoredTestPreview key={panelState.selectedTestPath} panel={panel} source={panelState.selectedTestSource}
    path={panelState.selectedTestPath} loading={panelState.loadingTest} />;
  return <div className="flex min-h-0 flex-1 flex-col gap-3">
    {panelState.agent?.active && <p className="text-xs text-muted-foreground">
      The mirror is the agent's while it records, so clicking it does nothing. Press Stop to take it back.
    </p>}
    {recording && !panelState.agent?.active && <p className="text-xs text-muted-foreground">
      Click the mirror to drive the app; nothing is recorded. Right-click an element for the steps it
      supports, and scroll over the outline to pick the element around it.
    </p>}

    {state.error && <Alert variant="destructive">
      <AlertTitle>Recorder</AlertTitle>
      <AlertDescription>
        <span className="min-w-0 break-words">{state.error}</span>
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => testRecorder.dismissError()}>Dismiss</Button>
      </AlertDescription>
    </Alert>}

    {/* The preview and the step list are dragged apart rather than fixed at 3fr/2fr: how much of
        the pane each deserves depends on the flow being written — a long file to read, or a long
        list to reorder — and that changes while one test is being recorded. The defaults are the
        panel's own share of the workspace: with the mirror at 25%, these are the 45% and 30% the
        preview and the steps get.
        A row at every width, with no stacked form. Stacking gave each pane 60% and 40% of the
        *height* left over under the mirror, which is how the three panes ended up at 60/22/16
        instead of 25/45/30; the panes have their own minimum widths, and the workspace keeps the
        mirror beside them wherever there is width for a row. */}
    <ResizablePanelGroup id="testing-workspace-panels" orientation="horizontal"
      data-testing-recorder-workspace className="min-h-0 flex-1 gap-3"
      aria-label="Preview and steps">
      <ResizablePanel id="testing-preview-resizable" defaultSize="60%" minSize="20%" maxSize="85%">
        <section data-testing-preview-pane className="flex h-full min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden rounded-lg border p-3">
          <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <span>Preview</span>
            {!panelState.agent?.active && !panelState.agentRun && <Button type="button" size="sm" variant="ghost" className={editing ? "bg-accent text-accent-foreground" : undefined} data-testing-source-edit aria-pressed={editing}
              disabled={editing || panelState.running || panelState.saving} onClick={() => setEditing(true)}>Edit</Button>}
            {state.run?.state === "running" && <span className="flex items-center gap-1 font-normal text-muted-foreground" role="status">
              <LoaderCircleIcon className="size-3 animate-spin" />Running
            </span>}
            {state.run?.state === "passed" && <span className="flex items-center gap-1 font-normal text-emerald-600 dark:text-emerald-400" role="status"><CheckIcon className="size-3" />Passed</span>}
            {state.run?.state === "failed" && <span className="flex min-w-0 items-center gap-1 break-words font-normal text-red-600 dark:text-red-400" role="status">
              <CircleXIcon className="size-3 shrink-0" />Failed
            </span>}
            {/* The runner's own number, beside its verdict and on a failure too: how long a run took
                before it gave up is part of reading it. It is not the panel's `ui.testing.run`
                timing, which includes spawning the CLI. */}
            {state.run && state.run.state !== "running" && state.run.durationMs !== undefined
              && <span data-testing-run-duration className="font-normal tabular-nums text-muted-foreground"
                title="How long the runner reported the run taking.">{formatRunDuration(state.run.durationMs)}</span>}
            {/* A verdict about part of the flow must not read as a verdict about the test: the run
                was asked to stop at a step, so what it passed is everything up to that line. */}
            {state.run?.untilLine !== undefined && <span data-testing-run-until className="font-normal text-muted-foreground"
              title="This run stops at the step you played to; the steps below it are not run.">· to line {state.run.untilLine}</span>}
            {/* The verdict is still about a run that happened; the lines it marked have moved. */}
            {state.run?.stale && <span data-testing-run-stale className="font-normal text-muted-foreground"
              title="The steps changed after this run, so the line marks no longer point at the same steps.">· before your edits</span>}
          </p>
          <RunFailureReason run={state.run} />
          {editing ? <PreviewEditor source={testRecorder.source} saving={panelState.saving}
            onCancel={() => setEditing(false)} onSave={value => { testRecorder.editSource(value); setEditing(false); void panel.saveTest(); }} />
            : <TestPreview source={testRecorder.source} run={state.run} highlightedLines={sourceSteps ? undefined : highlightedLines}
              playUntil={playUntil} onPlayUntil={panel.canRun && !sourceSteps ? playUntilStep : undefined} />}
        </section>
      </ResizablePanel>

      <ResizableHandle withHandle aria-label="Resize the preview and the steps" />

      <ResizablePanel id="testing-steps-resizable" defaultSize="40%" minSize="15%" maxSize="80%">
        <div data-testing-editor-pane className="flex h-full min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-lg border p-3">
          <TestDescription panel={panel} saveable={saveable} />

          <div className="flex min-h-0 flex-1 flex-col gap-2 border-t pt-3">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-medium">Steps</h2>
              {(sourceSteps ?? state.steps).length > 0 && <span className="text-xs text-muted-foreground">{(sourceSteps ?? state.steps).length}</span>}
              <ClearStepsButton steps={(sourceSteps ?? state.steps).length} />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pr-1">{sourceSteps
              ? <SourceStepList source={testRecorder.source} mode="source" onEdit={value => testRecorder.editSource(value)} />
              : <StepList steps={state.steps} appleOs={appleOs} onHoverStep={hoverStep} onUnhoverStep={unhoverStep} onFocusStep={setFocusedStep} />}</div>
          </div>

          {panelState.overwritePath && <Alert>
            <AlertTitle>Replace the existing file?</AlertTitle>
            <AlertDescription>
              <span className="min-w-0 break-words">{panelState.overwritePath} already exists.</span>
              <span className="flex gap-2">
                <Button type="button" size="sm" data-testing-overwrite onClick={() => void panel.saveTest(true)}>Replace</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => panel.cancelOverwrite()}>Cancel</Button>
              </span>
            </AlertDescription>
          </Alert>}

          {panelState.savedPath && !panel.dirty && <p className="text-xs text-muted-foreground" role="status">Saved to {panelState.savedPath}</p>}
          {panelState.savedPath && panel.dirty && <p className="text-xs text-amber-600" role="status">Unsaved steps since {panelState.savedPath} was written.</p>}
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  </div>;
}

/**
 * What the test is called and where it is written, as one collapsible section.
 *
 * The two fields and Save used to sit permanently above the step list, taking a third of a pane
 * that is mostly used for the steps: they are touched once per recording — at the end — while the
 * list beside them is touched on every tap. Folded away they are one row, and the row says what is
 * inside it, so nothing is hidden from someone who has not opened it yet. It opens itself when
 * there is something to save and nothing has been written yet, which is exactly the moment the
 * fields are wanted.
 */
function TestDescription({ panel, saveable }: { panel: TestingPanel; saveable: boolean }) {
  const state = useSyncExternalStore(testRecorder.subscribe, testRecorder.getSnapshot);
  const panelState = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  const [open, setOpen] = useState(false);
  return <section className="flex min-w-0 flex-col" aria-label="Test Description">
    <button type="button" data-testing-description-toggle aria-expanded={open}
      className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs font-medium hover:bg-accent hover:text-accent-foreground"
      onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="shrink-0">Test Description</span>
      {/* Closed, the row is the readout: the name the flow will be saved under, clipped at a width
          of its own so it degrades the same way wherever the pane ends. The file name is *not*
          here — at the width this pane actually gets, a name and a path side by side were two
          truncated strings reading as neither. The path is one click away, in the File name field
          below, which is where it is edited anyway. */}
      <span data-testing-description-title className="ml-auto min-w-0 max-w-[24ch] truncate font-normal text-muted-foreground"
        title={state.title.trim() || "Untitled flow"}>
        {state.title.trim() || "Untitled flow"}
      </span>
    </button>
    {open && <div data-testing-description className="grid gap-3 pt-2 lg:grid-cols-[minmax(0,3fr)_minmax(0,5fr)]">
      <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium">
        <span>Test title</span>
        <input type="text" data-testing-title defaultValue={state.title} onBlur={event => testRecorder.setTitle(event.target.value)}
          className="min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-normal" aria-label="Test title" />
      </label>
      <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium">
        <span>File name</span>
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex min-w-0 flex-1 items-center overflow-hidden rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring/50">
            <code className="shrink-0 border-r bg-muted/50 px-2.5 py-1.5 font-normal text-muted-foreground">tests/</code>
            <input type="text" data-testing-filename defaultValue={panelState.fileName} placeholder={`${testFileSlug(state.title)}.e2e.ts`}
              onBlur={event => panel.setFileName(event.target.value)} className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 font-normal outline-none" aria-label="Test file name" />
          </span>
          <Button type="button" size="sm" data-testing-save disabled={!saveable} onClick={() => void panel.saveTest()}>
            {panelState.saving ? <LoaderCircleIcon className="animate-spin" /> : <SaveIcon />}Save
          </Button>
        </span>
      </label>
    </div>}
  </section>;
}

/**
 * Clear, as an icon that asks first.
 *
 * It throws away every step of the flow on screen, and there is no undo: the steps are the whole
 * of what was recorded. It used to be one unguarded click of a button labelled "Clear", sitting at
 * the end of the same row as the step count. Now it is the icon alone, tinted like the destructive
 * thing it is, and the question names how much is about to go.
 */
function ClearStepsButton({ steps }: { steps: number }) {
  const [open, setOpen] = useState(false);
  const count = `${steps} step${steps === 1 ? "" : "s"}`;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" size="icon-xs" variant="ghost" data-testing-clear disabled={steps === 0}
        className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
        aria-label="Clear test" title="Clear every step of this test"><Trash2Icon /></Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="flex w-60 flex-col gap-2 p-2.5" role="alertdialog" aria-label="Clear test">
      <p className="text-xs">Clear all {count}? The recording cannot be brought back.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
        <Button type="button" size="sm" variant="destructive" data-testing-clear-confirm
          onClick={() => { setOpen(false); testRecorder.clearSteps(); }}>Clear</Button>
      </div>
    </PopoverContent>
  </Popover>;
}

/**
 * The recorded steps, in the order the file emits them.
 *
 * Every row is editable in place: a step can be dragged to another position, copied, or pointed at
 * a different command while keeping the element it named. All three go through the recorder, so
 * the numbering, the ambiguous badge and the preview are recomputed from one list rather than kept
 * in step by hand.
 */
function StepList({ steps, appleOs, onHoverStep, onUnhoverStep, onFocusStep }: {
  steps: readonly RecordedStep[];
  /** Which commands a step can be changed to: an Apple TV has no tap and no scroll. */
  appleOs: AppleOs;
  onHoverStep: (stepId: string | undefined) => void;
  /** Clears the highlight, but only if this row is still the one holding it. */
  onUnhoverStep: (stepId: string) => void;
  onFocusStep: (stepId: string | undefined) => void;
}) {
  // The row being dragged and the gap it would land in. Held here rather than in the recorder:
  // a drag that is abandoned must leave the recorded flow exactly as it was.
  const [dragging, setDragging] = useState<string | undefined>();
  const [over, setOver] = useState<number | undefined>();
  const drop = (index: number) => {
    if (dragging) testRecorder.moveStep(dragging, index);
    setDragging(undefined); setOver(undefined);
  };
  // The rows own the highlight between them; the list adds nothing. An unconditional clear here
  // fires for the list *and* every ancestor leave, which is one more way for the highlight to be
  // taken from the row the pointer is actually on.
  return <ol className="flex flex-col gap-1 text-xs">
    {steps.map((step, index) => <li
      key={step.id}
      draggable
      data-testing-step={step.id}
      className={`group/step flex items-center gap-2 rounded-md border px-2 py-1.5 ${dragging === step.id ? "opacity-50" : ""} ${over === index && dragging !== step.id ? "border-primary" : ""}`}
      onMouseEnter={() => onHoverStep(step.id)}
      onMouseLeave={() => onUnhoverStep(step.id)}
      onFocus={() => onFocusStep(step.id)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onFocusStep(undefined); }}
      onDragStart={event => { setDragging(step.id); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", step.id); }}
      onDragEnd={() => { setDragging(undefined); setOver(undefined); }}
      onDragOver={event => { if (!dragging) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; setOver(index); }}
      onDrop={event => { event.preventDefault(); drop(index); }}
    >
      <GripVerticalIcon aria-hidden className="size-3.5 shrink-0 cursor-grab text-muted-foreground opacity-40 group-hover/step:opacity-100" />
      <span className="w-4 shrink-0 text-right text-muted-foreground">{index + 1}</span>
      <span className="min-w-0 flex-1 truncate" title={step.label}>{step.label}</span>
      {/* Both badges are about a locator, and an agent step has none: nothing was resolved, so
          nothing can be ambiguous or fall back to a coordinate. */}
      {isPinnedStep(step) && step.ambiguous && <span className="shrink-0 text-amber-600" title="This matched more than one element. Add a testID to pin it.">ambiguous</span>}
      {isPinnedStep(step) && step.selector.kind === "point" && <span className="shrink-0 text-amber-600" title="Nothing resolved here, so the test taps a coordinate.">coordinates</span>}
      {isAgentStep(step) && <span className="shrink-0 text-muted-foreground" title="Resolved by the agent at run time, not by a locator.">agent</span>}
      <StepMenu step={step} index={index} appleOs={appleOs} />
      <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove step ${index + 1}`} onClick={() => testRecorder.removeStep(step.id)}><XIcon /></Button>
    </li>)}
    {steps.length === 0 && <li className="rounded-lg border border-dashed px-3 py-5 text-center text-muted-foreground">No steps yet. Right-click an element in the mirror to add one.</li>}
  </ol>;
}

/** How wide the step's command branch is: a list of short command names. */
const STEP_COMMANDS_WIDTH = 230;

/**
 * One step's own menu, revealed by pointing at its row.
 *
 * "Change command" is the mirror's "All commands" list, offered against the element this step
 * already named: the commands are derived from what that element carried when it was recorded
 * (see `PinnedStep.target`), so a text field still offers `fill` and an element with text still
 * offers the text matchers, long after the screen has moved on.
 *
 * An agent step is offered Duplicate alone. It has no element to re-point — and converting it to a
 * pinned command would have to invent a locator, while converting a pinned step the other way
 * would throw away the one it was recorded for. Agentic is recorded over the mirror, where there
 * is a screen to describe.
 */
function StepMenu({ step, index, appleOs }: { step: RecordedStep; index: number; appleOs: AppleOs }) {
  const [open, setOpen] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const offers = isPinnedStep(step) ? allStepOffers(step.selector, step.target, appleOs) : [];
  const hold = () => { if (leaving.current) clearTimeout(leaving.current); };
  const close = () => { hold(); setOpen(false); };
  const release = () => {
    hold();
    const closeWhenBranchesLeave = () => {
      if (document.querySelector(`[data-testing-step-commands-panel="${step.id}"]`)) {
        leaving.current = setTimeout(closeWhenBranchesLeave, 120);
      } else close();
    };
    leaving.current = setTimeout(closeWhenBranchesLeave, 120);
  };
  useEffect(() => () => hold(), []);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="icon-xs" data-testing-step-menu={step.id}
        aria-label={`Edit step ${index + 1}`}
        // Revealed by the hover, but never hidden from the keyboard: `focus-visible` keeps it
        // reachable by tabbing, where opacity alone would make it a control nobody can find.
        className={`shrink-0 opacity-0 transition-opacity group-hover/step:opacity-100 focus-visible:opacity-100 ${open ? "opacity-100" : ""}`}
        onMouseEnter={() => setOpen(true)}><MoreHorizontalIcon /></Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="flex w-60 max-h-(--radix-popover-content-available-height) flex-col gap-1 overflow-y-auto p-1.5 [&_button:not(:disabled)]:cursor-pointer"
      role="menu" aria-label={`Step ${index + 1}`} onMouseEnter={hold} onMouseLeave={release}>
      <MenuRow icon={<CopyIcon className="size-4 shrink-0 text-muted-foreground" />} attributes={{ "data-testing-step-duplicate": step.id }}
        title="Add a copy of this step at the end of the list"
        onClick={() => { close(); testRecorder.duplicateStep(step.id); }}>Duplicate</MenuRow>
      {/* The command list hangs *beside* this menu rather than replacing it, as every other
          cascading menu in the panel does. Replacing it took the step away from under the user and
          needed a Back row to undo itself; the branch keeps the row it came from on screen, so the
          trail from the step to the command reads in one glance. It opens on the left because the
          step list is the rightmost pane in the workspace: to the right is the window's edge, and
          to the left is the preview, which is where there is room for it. */}
      {isPinnedStep(step) && <Branch
        label={`Change command for step ${index + 1}`} width={STEP_COMMANDS_WIDTH} align="top" side="left"
        attributes={{ "data-element": "testing-step-commands", "data-testing-step-commands-panel": step.id }}
        renderRow={handlers => <MenuRow chevron icon={<OfferIcon kind={step.kind} />}
          attributes={{ "data-testing-step-commands": step.id }}
          title={`Currently ${OFFER_LABEL[step.kind]}`}
          onOpen={handlers.onOpen} onClick={handlers.onClick}>Change command</MenuRow>}
      >
        <StepCommandList commands={offers} initialTimeoutMs={isPinnedStep(step) ? step.timeoutMs : undefined}
          onChoose={(kind, value, timeoutMs) => { close(); testRecorder.changeStepCommand(step.id, kind, value, timeoutMs); }} />
      </Branch>}
    </PopoverContent>
  </Popover>;
}

/**
 * Asks which team signs the test runner when Record or Run on a physical iPhone found none. Choosing
 * saves the team and lets the waiting action continue; closing it cancels that action.
 */
function SigningPrompt({ panel }: { panel: TestingPanel }) {
  const { signingPrompt } = useSyncExternalStore(panel.subscribe, panel.getSnapshot);
  if (!signingPrompt) return null;
  return <Alert data-testing-signing-prompt role="alertdialog" aria-label="Choose a signing team">
    <AlertTitle>Choose a signing team for your iPhone</AlertTitle>
    <AlertDescription>
      <span className="min-w-0">Mobile Dev signs its test runner with an Apple Developer team. Pick one to continue; you can change it later in E2E setup.</span>
      {signingPrompt.teams.length > 0
        ? <span className="flex flex-wrap gap-1.5">{signingPrompt.teams.map(team => <Button key={team.id} type="button" size="sm" variant="outline" data-signing-team={team.id} onClick={() => void panel.chooseIosTeam(team.id)}>{team.name ? `${team.name} (${team.id})` : team.id}</Button>)}</span>
        : <span className="min-w-0">No Apple Development identity was found. Sign in to Xcode with your Apple ID, or set MOBILE_DEV_IOS_TEAM_ID.</span>}
      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => panel.dismissSigningPrompt()}>Cancel</Button>
    </AlertDescription>
  </Alert>;
}
