import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { errorMessage } from "@mobile-dev/shared/protocol.ts";
import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";
import { PANEL_HEARTBEAT_MS, deviceIdSchema } from "@mobile-dev/shared/panel-target.ts";
import {
  DEFAULT_MAX_FOCUS_PRESSES, REMOTE_BUTTONS, agentStepLabel, anchorSelector, emitE2eTest, pressLabel, resolveComponentSelector, selectorIsFocused, selectorSource, stepEffect, stepExpression,
  stepLabel, stepNeedsValue, swipeDirection, swipePath,
} from "@mobile-dev/shared/test-recording.ts";

import type {
  AgentStep, AgentStepKind, PinnedStep, PinnedStepKind, RecordedStep, RemoteButton, RemoteStep, StepTarget, SwipeDirection,
} from "@mobile-dev/shared/test-recording.ts";
import type { ScreenComponent, ScreenSize } from "@mobile-dev/shared/screen-annotations.ts";
import { TestingDevices } from "./testing-device.ts";
import { TestDraftStore } from "./testing-drafts.ts";
import type { TestingDeviceTarget } from "./testing-device.ts";
import { captureServerError, recordTestingAgentRead, recordTestingPressUntilFocused } from "./telemetry.ts";
import { LAUNCHER_APP } from "./testing-prepare.ts";
import type { DeviceOps } from "./testing-prepare.ts";
import { inspectProject, sameProjectPath, storedTestsChangeRevision, studioWorkspacePath, writeTestFile, writeTestTarget } from "./testing-projects.ts";

/**
 * Recording an e2e test from the user's own coding agent, into the Testing Studio panel the user is
 * looking at.
 *
 * The manual recorder lives entirely in the iframe — `testRecorder` is a singleton there and
 * `RecordedStep[]` exists nowhere else — and an agent talks to this process over MCP, not to that
 * object. The server is the only thing the two share, so an agent's recording lives here and the
 * panel reads it, which is the same shape as run progress and for the same reason: a tool call is
 * one request and one response, so anything live has to be polled.
 *
 * The reasoning stays with the agent. There is no model in this process, one step per tool call,
 * and nothing here decides what is worth recording — see `docs/agent-recording.md`.
 */

/** The ranks a screen read reports, in the order `resolveChain` tries them. */
const RANK_LABEL: Record<string, string> = {
  testId: "testId", role: "role + name", placeholder: "placeholder", text: "text", label: "name",
  nth: "position among matches", point: "coordinate",
};

/**
 * How many elements one screen read answers with.
 *
 * A screen of review rows runs to several hundred nodes and the agent only ever names one of them,
 * so the read is cut rather than left to fill a context window. It is a cut, not a filter: the
 * rows are in the snapshot's own depth-first order, so what is dropped is the end of the tree and
 * the read says how many it dropped.
 */
const MAX_ELEMENTS = 200;

/** How often the open Testing Studio tab re-sends its selection, and how long silence is believed (three beats). */
export { PANEL_HEARTBEAT_MS };
/**
 * A throttled background webview may beat only about once a minute, so a quiet panel is not a
 * closed one for a few minutes. A real close clears the context at once (unmount, pagehide); this
 * only catches a panel that crashed.
 */
export const PANEL_EXPIRY_MS = 3 * 60_000;
/** How long after an open a call waits for the panel's first report before calling the tab closed. */
export const PANEL_OPEN_GRACE_MS = 15_000;
/** How long an agent's project request stays pending for a panel document that loads late. */
export const PROJECT_REQUEST_TTL_MS = 60_000;

/** What the panel's selection is, as the panel reports it. Nothing here is inferred. */
export type TestingAgentContext = { projectPath: string; deviceId: string; platform: "ios" | "android"; kind?: "physical"; /** `tvos` for an Apple TV, which is driven with a remote instead of taps. */ appleOs?: "tvos"; bundleId: string };

export type TestingAgentStatus = "idle" | "recording" | "finished" | "aborted";

/** What the panel polls for, and the whole of what it draws the agent banner from. */
export type TestingAgentState = {
  active: boolean;
  status: TestingAgentStatus;
  /** Bumped by every change; the panel adopts the steps when it moves. */
  revision: number;
  title: string;
  goal: string;
  steps: RecordedStep[];
  note: string;
  error: string;
  /**
   * The unsaved recording the finished session was kept as, or "" while it is still in flight.
   *
   * The server writes the draft rather than the panel, because the panel may never have been
   * looking: the user asks their agent for a test in the chat, reads the answer there, and only
   * opens the Testing Studio tab later. The panel adopts this id so its own autosave keeps replacing the
   * same draft instead of leaving a second copy of the same flow in the list.
   */
  draftId: string;
  /**
   * Where the finished session was saved as a test, or "" when it was only kept as a draft.
   * Set in Testing Studio (bundled) mode, where finishing writes the test; the panel refreshes its list
   * from it instead of adopting a draft.
   */
  savedPath: string;
};

type Session = {
  target: TestingDeviceTarget;
  title: string;
  goal: string;
  steps: RecordedStep[];
  status: Exclude<TestingAgentStatus, "idle">;
  note: string;
  error: string;
  /**
   * Which read the live refs came from. Every action invalidates the tree, so a `ref` carries the
   * read it was minted by and one from an older read is refused rather than acted on — the
   * manual recorder makes the same assumption, it just has a pointer to re-hover with.
   */
  readId: number;
  refs: Map<string, { ref?: string; component: ScreenComponent }>;
  components: ScreenComponent[];
  screen?: ScreenSize;
  /** The rows of the last read, kept so a read the step path already paid for is not paid twice. */
  rows: ScreenRow[];
  /** How many elements that read left out, for the same reason. */
  truncated: number;
  /** When the last read happened, so a tree the app has since changed on its own is not served. */
  readAt: number;
  /** The last read's element identities; see `hasNavigated`. */
  identities: Set<string>;
  /** Set once the session ends and its steps are kept as an unsaved recording. */
  draftId: string;
  /** Set once a Testing Studio session's steps are written as a test, relative to its tests folder root. */
  savedPath: string;
};

/** One element of a screen read, as the agent sees it. */
type ScreenRow = {
  ref: string;
  role?: string; name?: string; text?: string; placeholder?: string; value?: string; testId?: string;
  enabled?: boolean; selected?: boolean; offScreen?: boolean;
  /** Apple TV only: the element holds focus, which is where the next remote press acts. */
  focused?: boolean;
  bounds: number[];
  selector?: string; rank?: string; unique?: boolean;
};

const PINNED_KINDS = [
  "tap", "doubleTap", "longPress", "fill", "scrollUntilVisible", "assertVisible", "assertNotVisible",
  "assertText", "assertContainsText", "assertValue", "assertEnabled", "assertDisabled",
  "assertSelected", "swipe", "assertFocused", "pressUntilFocused",
] as const satisfies readonly PinnedStepKind[];
/** What an Apple TV cannot do: it has no touch surface, so nothing there is tapped, swiped or scrolled to. */
const TVOS_REFUSED_KINDS: readonly string[] = ["tap", "doubleTap", "longPress", "swipe", "scrollUntilVisible"];
/** The steps only an Apple TV has. */
const TVOS_ONLY_KINDS: readonly string[] = ["press", "pressUntilFocused", "assertFocused"];
/** Said with every Apple TV read, so an agent that has never driven one still moves focus rather than looking for a tap. */
const TVOS_CONTEXT = "This is an Apple TV. The UI is focus-based: there is no tap or swipe. Move focus with step kind press (up/down/left/right), activate the focused element with press select, go back with press menu. Elements marked focused hold focus now; check it with assertFocused. To reach an element, use pressUntilFocused with its ref and a direction rather than counting presses.";
const AGENT_KINDS = ["agentAct", "agentAssert", "agentWaitFor"] as const satisfies readonly AgentStepKind[];

/**
 * How long a read stays usable without touching the device.
 *
 * An acting step reads the tree straight after its action — it has to, to tell the agent whether
 * the screen was replaced — and the agent's own next `agent_screen` would otherwise read the same
 * quiet screen again. This bounds the one thing that can still have changed: the app moving on by
 * itself, an animation finishing or data arriving. The manual recorder caches on the same rule.
 */
const TREE_TTL_MS = 1_500;

/**
 * What an element is, independently of the read it came from.
 *
 * Node ids are minted per read, so two reads of one unchanged screen share none of them. What a
 * test would name an element by — its role, its testID, its name, its text — is stable across
 * reads and is exactly what the agent is looking at.
 */
function identity(component: ScreenComponent): string {
  return [component.role, component.identifier, component.label, component.text, component.placeholder]
    .map(value => (value ?? "").replace(/\s+/g, " ").trim()).join("\u0000");
}

/**
 * Whether a step left the screen it was recorded on.
 *
 * Measured as the overlap between the two reads' element identities, because that is the thing
 * the rule is actually about: a step that *changes* a screen leaves most of it in place — a
 * disclosure adds a few rows, a filter rewrites a list under a heading, a fill re-labels one field
 * — while a step that *navigates* replaces it. Measured against a real app's Explore screens:
 * opening a disclosure kept every element the read had, switching tabs kept about two fifths of
 * them (the tab bar and the chrome around it), and tapping into a pushed screen kept about a
 * tenth. A third sits in the gap, with room on both sides.
 *
 * A tab switch therefore does not fire, which is the answer worth having: it is usually the
 * navigation *to* the screen the recording is for, so a boundary warning there would land exactly
 * as the agent arrives. And it is a hint either way — nothing refuses a step because of it.
 */
function hasNavigated(before: Set<string>, after: Set<string>): boolean {
  if (before.size === 0 || after.size === 0) return false;
  let kept = 0;
  for (const value of before) if (after.has(value)) kept += 1;
  return kept / before.size < 1 / 3;
}

/** The names of the elements that hold focus, which is what an Apple TV agent has to see after a press. */
function focusedNames(components: readonly ScreenComponent[]): string[] {
  const names = components.filter(component => component.focused).map(component => component.label || component.text || component.identifier || component.role || "");
  return [...new Set(names.filter(Boolean))];
}

function refused(message: string): never {
  throw new ExpectedOperationError("invalid_input", message);
}

/** Only the fields a command row is gated on; see `PinnedStep.target`. */
function stepTarget(component: ScreenComponent): StepTarget {
  return {
    ...(component.role === undefined ? {} : { role: component.role }),
    ...(component.placeholder === undefined ? {} : { placeholder: component.placeholder }),
    ...(component.label === undefined ? {} : { label: component.label }),
    ...(component.text === undefined ? {} : { text: component.text }),
    ...(component.value === undefined ? {} : { value: component.value }),
  };
}

/**
 * The one agent recording, and the panel selection it records against.
 *
 * One at a time, for the same reason the manual recorder is a singleton: a test is one flow on one
 * device, and two sessions would interleave two screens into one file. A second `begin` is refused
 * rather than allowed to stomp on the first.
 */
export class TestingAgentRecordings {
  private readonly devices: TestingDevices;
  private readonly drafts: TestDraftStore;
  private context?: TestingAgentContext;
  /** The project the Testing Studio panel reports, whether or not a device is selected: proof the tab is open. */
  private panelProject = "";
  private session?: Session;
  /** `Date.now()` until which a silent panel is believed to be loading rather than closed. */
  private expectUntil = 0;
  private revision = 0;
  /** The project an agent asked the panel to show when it opened it: a folder, or Testing Studio's workspace. */
  private projectRequest?: { id: number; path: string; at: number };
  private projectRequests = 0;

  /** When the panel last reported, on `now`'s clock; 0 before the first report. */
  private reportedAt = 0;
  private readonly now: () => number;
  private readonly expiryMs: number;
  private readonly options: { ops?: DeviceOps };

  /**
   * `expiryMs` is how long the server believes a panel that has stopped reporting: a few minutes,
   * longer than a throttled background panel's heartbeat interval. Both it and the clock are injectable so tests
   * need not sleep.
   */
  constructor(devices: TestingDevices, drafts = new TestDraftStore(), options: { now?: () => number; expiryMs?: number; ops?: DeviceOps } = {}) {
    this.devices = devices; this.drafts = drafts; this.options = options;
    this.now = options.now ?? Date.now;
    this.expiryMs = options.expiryMs ?? PANEL_EXPIRY_MS;
  }

  /** Forgets a panel that has gone quiet: a closed tab or window reports nothing, and nothing else marks it closed. */
  private expire() {
    if (this.reportedAt !== 0 && this.now() - this.reportedAt > this.expiryMs) {
      this.reportedAt = 0;
      this.panelProject = "";
      this.context = undefined;
    }
  }

  /** The panel's current project, device and bundle id. The only thing that knows the selection. */
  setContext(context: TestingAgentContext) { this.context = context; }
  clearContext() { this.context = undefined; }

  /** The panel reports its project on every selection change, even with no device; empty means it has none. */
  setPanelProject(projectPath: string) { this.panelProject = projectPath; this.reportedAt = projectPath ? this.now() : 0; }
  /** The project the Testing Studio panel has selected, or undefined when the tab has not reported one. */
  panelProjectPath(): string | undefined { this.expire(); return this.panelProject || undefined; }
  /**
   * Notes that the panel was just opened, so a call that finds the tab silent waits for its first
   * report instead of refusing: a tool call returns before the iframe has loaded and beat once.
   */
  expectPanel(graceMs = PANEL_OPEN_GRACE_MS) { this.expectUntil = Date.now() + graceMs; }

  private panelOpens = 0;
  /** Counts a call that asked the host for a panel. Each one makes the host draw another view. */
  noteOpenCall() { this.panelOpens += 1; }
  /**
   * What an agent that opens the panel again should be told. Hosts draw a new Mobile Dev view for
   * every call to an opening tool and the server cannot stop that, so the only protection is to say
   * the panel is already there: while the Testing Studio tab reports in, or after this server was already
   * asked for one (the tab may then be hidden or on another tab, which also silences it).
   */
  panelReopenNotice(): string | undefined {
    if (this.panelProjectPath() !== undefined) return "The Mobile Dev panel was already open in this chat and the Testing Studio tab is reporting, so this call made the host draw an extra panel. Do not call mobile_open_simulator or mobile_open_workspace again in this chat: boot, run and record with the other tools, and the open panel follows.";
    if (this.panelOpens > 0) return "A Mobile Dev panel was already opened in this chat, so this call made the host draw another. Do not open more: if a tool says the Testing Studio tab is not open, it may be hidden or on another tab, so ask the user to show the existing panel and its Testing Studio tab.";
    return undefined;
  }
  /**
   * An agent opened the Testing Studio tab for a chat: the panel selects this project once, however it was
   * last used. `undefined` asks for No project. Only an agent's open sets it, so a project the user
   * picks afterwards is theirs.
   */
  requestPanelProject(projectPath?: string) {
    this.projectRequest = { id: ++this.projectRequests, path: projectPath ?? studioWorkspacePath(), at: this.now() };
    this.expectPanel();
  }
  /** The pending request for the panel to apply, while it is fresh. */
  panelProjectRequest(): { id: number; path: string } | null {
    const request = this.projectRequest;
    if (!request || this.now() - request.at > PROJECT_REQUEST_TTL_MS) return null;
    return { id: request.id, path: request.path };
  }
  /** The requested project when the panel has not switched to it yet. */
  unmetProjectRequest(): string | undefined {
    const request = this.panelProjectRequest();
    return request && !(this.panelProject && sameProjectPath(this.panelProject, request.path)) ? request.path : undefined;
  }
  /** The panel's project, waiting up to the grace period when the panel was just opened and has not reported yet. */
  async awaitPanelProject(): Promise<string | undefined> {
    for (;;) {
      const project = this.panelProjectPath();
      if (project && !this.unmetProjectRequest() || Date.now() >= this.expectUntil) return project;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  /** The panel's full selection, when it has a device and an app selected. */
  panelContext(): TestingAgentContext | undefined { this.expire(); return this.context; }

  state(): TestingAgentState {
    const session = this.session;
    return {
      active: session?.status === "recording",
      status: session?.status ?? "idle",
      revision: this.revision,
      title: session?.title ?? "",
      goal: session?.goal ?? "",
      steps: session?.steps ?? [],
      note: session?.note ?? "",
      error: session?.error ?? "",
      draftId: session?.draftId ?? "",
      savedPath: session?.savedPath ?? "",
    };
  }

  private changed() { this.revision += 1; }

  private recording(): Session {
    const session = this.session;
    if (session?.status !== "recording") {
      refused("No agent recording is in flight. Call mobile_testing_agent_begin first.");
    }
    return session;
  }

  /**
   * Starts a recording against what the panel has selected, filling in only what is unambiguous.
   *
   * The Testing Studio tab has to be open (it is the proof the user is looking, and its heartbeat is the
   * only thing that says so). Past that, nothing is asked that the machine can answer: the device is
   * the mirrored one, or the only one booted; in Testing Studio the app is whichever is in the foreground;
   * in a project it is the config target the foreground app matches, or the only target for the
   * platform. A real ambiguity or a missing piece comes back as one refusal that names only what is
   * missing, with one action each. The project is never picked here — choosing it is an explicit act
   * and the panel's picker is an OS folder dialog, which must not open inside an agent's turn.
   */
  async begin(input: { title: string; goal: string }) {
    if (this.session?.status === "recording") {
      refused(`An agent recording is already in flight: "${this.session.title}". Finish it with mobile_testing_agent_finish, or drop it with mobile_testing_agent_abort.`);
    }
    const projectPath = await this.awaitPanelProject() ?? this.context?.projectPath ?? "";
    if (!projectPath) refused("The Testing Studio tab is not open. If no Mobile Dev panel is showing in this chat, call mobile_open_simulator with workspaceTool \"testing\" once to open it, then begin again; if you already opened one, do not open another (each call adds a panel): ask the user to show the existing panel and its Testing Studio tab.");
    const unmet = this.unmetProjectRequest();
    if (unmet) refused(`The Testing Studio tab has not switched to ${sameProjectPath(unmet, studioWorkspacePath()) ? "No project" : unmet} yet. Try again in a moment; do not open the panel again, it is already open.`);
    const context = await this.resolveTarget(projectPath);
    this.session = {
      target: { deviceId: context.deviceId, platform: context.platform, ...(context.appleOs ? { appleOs: context.appleOs } : {}), projectPath: context.projectPath, bundleId: context.bundleId },
      title: input.title.trim() || "a recorded flow",
      goal: input.goal.trim(),
      steps: [], status: "recording", note: "", error: "", draftId: "", savedPath: "",
      readId: 0, refs: new Map(), components: [], rows: [], truncated: 0, readAt: 0, identities: new Set(),
    };
    this.changed();
    return {
      ok: true,
      title: this.session.title,
      projectPath: context.projectPath,
      deviceId: context.deviceId,
      platform: context.platform,
      bundleId: context.bundleId,
      ...(context.picked.length ? { picked: context.picked, report: `Recording on ${context.picked.join(" with ")} (chosen automatically); tell the user.` } : {}),
      next: context.appleOs === "tvos"
        ? `${TVOS_CONTEXT} Call mobile_testing_agent_screen to read the screen. Every press returns the focused element.`
        : "Call mobile_testing_agent_screen to read the screen, then mobile_testing_agent_step with one of its refs. Re-read after every step that acts.",
    };
  }

  /** The device and app to record against, from the panel's selection and then the machine. Refuses with what is missing. */
  private async resolveTarget(projectPath: string): Promise<TestingAgentContext & { picked: string[] }> {
    const reported = this.context;
    const ops = this.options.ops;
    const picked: string[] = [];
    const bundled = (await inspectProject(projectPath).catch(() => undefined))?.runtimeMode === "bundled";
    // A selection the panel reported whole is the user's own choice; nothing second-guesses it. In
    // Testing Studio the app in front is the target, so only a project's complete selection is final.
    if (reported?.deviceId && reported.bundleId && !bundled) return { ...reported, projectPath, picked };
    const problems: string[] = [];

    let device: { deviceId: string; platform: "ios" | "android"; name?: string } | undefined;
    if (reported?.deviceId) {
      if (reported.kind === "physical") {
        const physical = reported.platform === "ios" ? ops?.physicalIos : ops?.physicalAndroid;
        if (!physical) refused("Physical device recording is unavailable on this server.");
        await physical.ready(reported.deviceId);
      }
      device = { deviceId: reported.deviceId, platform: reported.platform };
    }
    else if (ops?.bootedDevices) {
      const found = (await Promise.all((["ios", "android"] as const).map(async platform =>
        (await ops.bootedDevices!(platform).catch(() => [])).map(entry => ({ ...entry, platform }))))).flat();
      if (found.length === 1) { device = found[0]; picked.push(`the booted ${found[0]!.name}`); }
      else if (found.length > 1) problems.push(`Say which device to record on: ${found.map(entry => entry.name).join(", ")}.`);
      else problems.push("Boot an iOS simulator or Android emulator and mirror it in Mobile Dev.");
    } else problems.push("Boot an iOS simulator or Android emulator and mirror it in Mobile Dev.");

    let bundleId = "";
    if (device) {
      const front = reported?.kind === "physical" && device.platform === "ios" ? null : ops?.foregroundApp ? await ops.foregroundApp(device.platform, device.deviceId).catch(() => null) : null;
      const foreground = front && !LAUNCHER_APP.test(front) ? front : "";
      if (bundled) {
        bundleId = foreground || reported?.bundleId || "";
        if (!bundleId) problems.push("Open the app to record in the foreground on the device (or ask the user to open or install it).");
        else if (foreground) picked.push(`${foreground}, the app in the foreground`);
      } else {
        const targets = ((await inspectProject(projectPath).catch(() => undefined))?.targets ?? [])
          .filter(target => target.bundleId && (!target.platform || target.platform === device!.platform));
        const match = targets.find(target => target.bundleId === foreground);
        if (reported?.bundleId) bundleId = reported.bundleId;
        else if (match) { bundleId = match.bundleId!; picked.push(`${bundleId}, the config target open in the foreground`); }
        else if (targets.length === 1) { bundleId = targets[0]!.bundleId!; picked.push(`${bundleId}, the project's only ${device.platform} target`); }
        else if (targets.length > 1) problems.push(`Say which target to record: ${targets.map(target => target.name).join(", ")}, or open one of them in the foreground.`);
        else problems.push("Add a target with a bundle id for this platform to the project's e2e config.");
      }
    } else if (bundled) problems.push("Open the app to record in the foreground on the device (or ask the user to open or install it).");
    if (problems.length > 0 || !device) {
      refused(`Cannot start recording yet. ${problems.join(" ")} Then begin again.`);
    }
    return { projectPath, deviceId: device.deviceId, platform: device.platform, ...(reported?.kind === "physical" ? { kind: "physical" as const } : {}), ...(reported?.deviceId === device.deviceId && reported.appleOs ? { appleOs: reported.appleOs } : {}), bundleId, picked };
  }

  /**
   * The runner's element tree as the agent's eyes.
   *
   * One row per element, carrying what it is and — the part that matters — **the selector the
   * recorder would emit for it**, with its rank and whether it is unique. The agent never writes a
   * locator: it names a `ref` and the selector is resolved here, by the same `resolveChain` a tap
   * on the mirror runs, so an agent-recorded step and a hand-recorded one are the same step.
   */
  async screen() {
    const session = this.recording();
    // A read the step path already paid for answers this one, while it is still describing the
    // screen it was taken of. The agent is told to re-read after every acting step and that read
    // has already happened, so the loop costs one snapshot per step rather than two.
    if (session.rows.length === 0 || performance.now() - session.readAt > TREE_TTL_MS) await this.refresh(session);
    return {
      readId: session.readId,
      ...(session.target.appleOs === "tvos" ? { context: TVOS_CONTEXT, focused: focusedNames(session.components) } : {}),
      ...(session.screen ? { screen: session.screen } : {}),
      elements: session.rows,
      ...(session.truncated > 0
        ? { truncated: session.truncated, note: `${session.truncated} further elements were left out of this read. Scroll with a swipe step if what you need is not here.` }
        : {}),
    };
  }

  /** Reads the device and makes that read the session's current tree, refs and rows. */
  private async refresh(session: Session): Promise<void> {
    const startedAt = performance.now();
    let tree: Awaited<ReturnType<TestingDevices["read"]>>;
    try {
      tree = await this.devices.read(session.target);
    } catch (error) {
      // The refs the agent holds described a screen this read failed to replace; none of them can
      // be trusted now, so a step on one is refused rather than acted on.
      session.refs = new Map();
      session.rows = [];
      recordTestingAgentRead("failed", performance.now() - startedAt, 0, session.target.platform);
      throw error;
    }
    session.readId += 1;
    session.components = tree.tree;
    session.screen = tree.screen;
    session.refs = new Map();
    session.identities = new Set(tree.tree.map(identity));
    // Off-screen elements stay in the read, flagged. The manual recorder never had to think about
    // them — the user points at what they can see — but an agent asserting the *result* of a
    // filter is often asserting a row below the fold, and `getByText` resolves it whether or not
    // it is on screen. Dropping them hid exactly what the test was being written about.
    session.rows = tree.tree.slice(0, MAX_ELEMENTS).map(component => {
      const ref = `${session.readId}-${component.nodeId ?? ""}`;
      session.refs.set(ref, { component, ...(component.nodeId && tree.refs[component.nodeId] ? { ref: tree.refs[component.nodeId] } : {}) });
      const resolved = resolveComponentSelector(tree.tree, component, tree.screen);
      return {
        ref,
        ...(component.role ? { role: component.role } : {}),
        ...(component.label ? { name: component.label } : {}),
        ...(component.text && component.text !== component.label ? { text: component.text } : {}),
        ...(component.placeholder ? { placeholder: component.placeholder } : {}),
        ...(component.value ? { value: component.value } : {}),
        ...(component.identifier ? { testId: component.identifier } : {}),
        ...(component.disabled ? { enabled: false } : {}),
        ...(component.selected ? { selected: true } : {}),
        ...(component.focused ? { focused: true } : {}),
        // A role query skips it and a tap cannot land on it; text and label queries still resolve
        // it, so it is an element to assert about or to scroll to, not one to act on.
        ...(component.hidden ? { offScreen: true } : {}),
        bounds: [Math.round(component.bounds.x), Math.round(component.bounds.y), Math.round(component.bounds.width), Math.round(component.bounds.height)],
        // Nothing here means nothing on this screen names the element: record it with
        // `instruction` instead of a `ref`, which is the only time an agent step is the right step.
        ...(resolved ? {
          selector: selectorSource(resolved.selector),
          rank: RANK_LABEL[resolved.selector.kind] ?? resolved.selector.kind,
          unique: !resolved.ambiguous,
        } : {}),
      };
    });
    session.truncated = tree.tree.length - session.rows.length;
    session.readAt = performance.now();
    recordTestingAgentRead("success", performance.now() - startedAt, tree.tree.length, session.target.platform);
  }

  /**
   * Records one step, and takes it when it is an action.
   *
   * A step recorded but never taken leaves the app on the screen before it, so the next step would
   * be resolved against a screen the test will never reach — the rule the mirror's command menu
   * already follows. An assertion reads and changes nothing, so it records without touching the
   * device.
   */
  async step(input: { ref?: string; kind?: string; value?: string; direction?: string; instruction?: string; button?: string; durationMs?: number }) {
    const session = this.recording();
    const tvos = session.target.appleOs === "tvos";
    const kind = (input.kind ?? (input.instruction ? "agentAct" : tvos ? "press" : "tap")) as PinnedStepKind | AgentStepKind | "press";
    // Offers follow the device, as the mirror's menu does: an Apple TV has no touch, and a phone has no remote.
    if (tvos && TVOS_REFUSED_KINDS.includes(kind)) {
      refused(`${kind} needs a touch screen and this is an Apple TV. Move focus with kind press (button up/down/left/right) or pressUntilFocused (a ref and a direction), activate with press select, and check focus with assertFocused.`);
    }
    if (!tvos && TVOS_ONLY_KINDS.includes(kind)) refused(`${kind} drives an Apple TV remote and this device is not an Apple TV.`);
    if (kind === "press") return this.recordPress(session, input);
    const instruction = input.instruction?.trim();
    if ((AGENT_KINDS as readonly string[]).includes(kind)) {
      if (!instruction) refused(`${kind} is a sentence the runner resolves at run time, so it needs an instruction.`);
      return this.recordAgentStep(session, kind as AgentStepKind, instruction);
    }
    if (!(PINNED_KINDS as readonly string[]).includes(kind)) {
      refused(`"${kind}" is not a step the runner has. Use one of: ${PINNED_KINDS.filter(entry => tvos ? !TVOS_REFUSED_KINDS.includes(entry) : !TVOS_ONLY_KINDS.includes(entry)).join(", ")}${tvos ? ", press" : ""}, or an instruction with agentAct/agentAssert/agentWaitFor.`);
    }
    if (instruction && !input.ref) return this.recordAgentStep(session, "agentAct", instruction);
    return this.recordPinnedStep(session, kind as PinnedStepKind, input);
  }

  /**
   * Records one remote press and takes it, then reports where focus went.
   *
   * The focused element is returned because a press is otherwise blind: nothing says whether focus
   * moved, and an agent that cannot see the result of a press repeats it or gives up.
   */
  private async recordPress(session: Session, input: { button?: string; durationMs?: number }) {
    const button = input.button as RemoteButton | undefined;
    if (!button || !REMOTE_BUTTONS.includes(button)) refused(`press needs a button: ${REMOTE_BUTTONS.join(", ")}.`);
    const durationMs = input.durationMs === undefined ? undefined : Math.round(input.durationMs);
    if (durationMs !== undefined && !(durationMs > 0 && durationMs <= 10_000)) refused("durationMs is a long press in milliseconds, up to 10000.");
    const step: RemoteStep = { id: crypto.randomUUID(), kind: "press", button, label: pressLabel(button, durationMs), ...(durationMs === undefined ? {} : { durationMs }) };
    return this.takePress(session, step, { kind: "press", button, ...(durationMs === undefined ? {} : { durationMs }) });
  }

  private async takePress(session: Session, step: RemoteStep, action: Parameters<TestingDevices["perform"]>[1]) {
    const taken = await this.addStep(session, step, action);
    return { ...taken, focused: focusedNames(session.components), next: "Focus is reported in `focused`. Call mobile_testing_agent_screen for the full screen before a step that names an element." };
  }

  /** Presses a direction until the element holds focus, giving up after the step's bound. */
  private async pressUntilFocused(session: Session, step: PinnedStep, direction: SwipeDirection) {
    session.steps.push(step);
    this.changed();
    let presses = 0;
    try {
      while (!selectorIsFocused(session.components, step.selector) && presses < DEFAULT_MAX_FOCUS_PRESSES) {
        await this.devices.perform(session.target, { kind: "press", button: direction });
        presses += 1;
        await this.refresh(session);
      }
    } catch (error) {
      session.error = errorMessage(error); this.changed(); session.refs = new Map(); session.rows = [];
      throw error;
    }
    const arrived = selectorIsFocused(session.components, step.selector);
    recordTestingPressUntilFocused(arrived ? "found" : "exhausted", presses);
    return {
      ok: true, index: session.steps.length, label: step.label, source: stepExpression(step), acted: true, presses, arrived,
      focused: focusedNames(session.components),
      next: arrived ? "Focus is on the element. Call mobile_testing_agent_screen before the next step."
        : `Focus did not reach the element in ${presses} presses ${direction}. It is on ${focusedNames(session.components).join(", ") || "nothing"}. Try another direction, or drop the step with mobile_testing_agent_abort.`,
    };
  }

  private recordAgentStep(session: Session, kind: AgentStepKind, instruction: string) {
    // No locator to resolve, so the tree is never read and nothing is sent to the device: taking
    // an agent step would mean running a model against the live app mid-recording, which is a run.
    const step: AgentStep = { kind, instruction, id: crypto.randomUUID(), label: agentStepLabel(kind, instruction) };
    session.steps.push(step);
    this.changed();
    return { ok: true, index: session.steps.length, label: step.label, source: stepExpression(step), acted: false };
  }

  private async recordPinnedStep(session: Session, kind: PinnedStepKind, input: { ref?: string; value?: string; direction?: string }) {
    const value = input.value;
    if (stepNeedsValue(kind) && (value === undefined || value === "")) {
      refused(`${kind} compares or types text, so it needs a value.`);
    }
    const direction = swipeDirection(input.direction);
    // A swipe with no element is a swipe of the viewport, which is how a flow scrolls to something
    // that is not on screen yet. It is the one pinned step that names nothing and still emits.
    if (!input.ref) {
      if (kind !== "swipe") refused(`${kind} acts on an element, so it needs a ref from mobile_testing_agent_screen. Only swipe can be taken without one, and it then swipes the viewport.`);
      const centre = { x: (session.screen?.width ?? 0) / 2, y: (session.screen?.height ?? 0) / 2 };
      const anchor = anchorSelector(session.components, centre, session.screen);
      return this.addStep(session, {
        kind, selector: { kind: "point", point: centre }, direction,
        // A swipe is as actionable as a tap: the viewport is ready from the first frame, so
        // without something on the screen to wait for it fires into whatever is still loading.
        ...(anchor && anchor.kind !== "point" ? { anchor } : {}),
        id: crypto.randomUUID(), label: stepLabel("swipe", { kind: "point", point: centre }, direction),
        // The runner performs `screen.swipe` as agent-device's own `scroll`, so this does too —
        // same call, same direction, no trajectory of our own to fall outside a viewport that the
        // keyboard has shrunk.
      }, { kind: "scroll", direction });
    }
    const entry = session.refs.get(input.ref);
    if (!entry) {
      refused(`${input.ref} is not from the latest screen read. Every action changes the screen, so call mobile_testing_agent_screen again and use a ref from that read.`);
    }
    const resolved = resolveComponentSelector(session.components, entry.component, session.screen);
    if (!resolved) {
      refused(`Nothing on this screen names ${input.ref} — no testID, no role with a name, no text of its own. Record it as a sentence instead: mobile_testing_agent_step with an instruction and no ref.`);
    }
    const step: PinnedStep = {
      id: crypto.randomUUID(),
      kind,
      selector: resolved.selector,
      label: stepLabel(kind, resolved.selector, kind === "swipe" || kind === "pressUntilFocused" ? direction : value),
      ...(kind === "swipe" || kind === "pressUntilFocused" ? { direction } : value === undefined ? {} : { value }),
      ...(resolved.ambiguous ? { ambiguous: true as const } : {}),
      // Kept so the panel's step list can offer the same commands long after this screen has gone.
      target: stepTarget(resolved.component ?? entry.component),
    };
    const effect = stepEffect(kind);
    if (effect === "focus") {
      if (!input.direction) refused("pressUntilFocused needs a direction: the way focus has to move to reach the element.");
      return this.pressUntilFocused(session, step, direction);
    }
    // A swipe is scoped by the element's own box rather than placed on it, so it is the one acting
    // step that does not need a handle. The rest are placed on the element, which is what makes
    // the tap land where the runner's locator action will land.
    if (effect === "swipe") return this.addStep(session, step, { kind: "swipe", ...swipePath(entry.component.bounds, direction) });
    if (effect === "none") return this.addStep(session, step);
    const deviceRef = entry.ref;
    if (!deviceRef) {
      refused(`${input.ref} has no handle the device can act on, so this step cannot be taken. Record it as an assertion, or use a sentence with an instruction.`);
    }
    return this.addStep(session, step, effect === "type"
      ? { kind: "type", ref: deviceRef, text: value ?? "" }
      : { kind: effect === "doubleTap" ? "doubleTap" : "tap", ref: deviceRef });
  }

  private async addStep(session: Session, step: PinnedStep | RemoteStep, action?: Parameters<TestingDevices["perform"]>[1]) {
    session.steps.push(step);
    this.changed();
    const result = { ok: true, index: session.steps.length, label: step.label, source: stepExpression(step) };
    if (!action) return { ...result, acted: false };
    const before = session.identities;
    try {
      await this.devices.perform(session.target, action);
    } catch (error) {
      // The step is recorded and the screen is not where the step says it is, which is worse than
      // either on its own: say so rather than letting the next read be about a screen the flow
      // never reached.
      session.error = errorMessage(error);
      this.changed();
      // Every action invalidates the tree, so the refs from the last read go with it.
      session.refs = new Map();
      session.rows = [];
      throw error;
    }
    // Reading here rather than leaving it to the agent's next `agent_screen` is what makes the
    // navigation hint possible at all — the comparison needs both sides — and it costs nothing,
    // because that read is the one `agent_screen` then serves.
    await this.refresh(session);
    const navigated = hasNavigated(before, session.identities);
    return {
      ...result, acted: true,
      // Advisory, never enforcement. Plenty of real flows cross screens on purpose — a checkout, a
      // sign-in — and a recorder that refused them would be worse than one that occasionally
      // records a step too many. So this says what happened and what the recording was for, and
      // leaves the judgement where the reasoning is.
      ...(navigated ? {
        navigated: true,
        goal: session.goal,
        next: `That step replaced the screen. This recording is for: ${session.goal || session.title}. If the screen you have arrived at is outside that, assert that you arrived and call mobile_testing_agent_finish; only keep recording if the flow the user asked for genuinely crosses screens.`,
      } : { next: "The screen has changed. Call mobile_testing_agent_screen before the next step." }),
    };
  }

  /**
   * Ends the recording.
   *
   * In Testing Studio (bundled) mode the test is written into Testing Studio, pinned to the recorded platform and
   * app, and its path is returned: there is no project file for a user to review, and the agent
   * runs the test next. In a project the steps stay unsaved in the panel for the user to adjust,
   * name and save themselves. Nothing is run either way — a run resets the app and takes the
   * device session.
   */
  async finish(input: { note?: string }) {
    const session = this.recording();
    session.status = "finished";
    session.note = input.note?.trim() ?? "";
    const source = emitE2eTest(session.steps, { title: session.title });
    const saved = await this.saveToStudio(session, source);
    if (!saved.relativePath) await this.keep(session);
    this.changed();
    const count = `${session.steps.length} step${session.steps.length === 1 ? "" : "s"}`;
    return {
      ok: true,
      steps: session.steps.length,
      source,
      ...(saved.relativePath ? {
        saved: true, relativePath: saved.relativePath, path: `Testing Studio/${saved.relativePath}`,
        platform: session.target.platform, bundleId: session.target.bundleId,
        next: `${count} saved in Testing Studio as ${saved.relativePath}, pinned to ${session.target.platform} ${session.target.bundleId}. Run it with mobile_testing_run_test or mobile_testing_run_matrix, passing that relativePath.`,
      } : {
        saved: false,
        ...(saved.error ? { saveError: saved.error } : {}),
        next: `${count} are waiting in Mobile Dev's Testing Studio panel, unsaved. Tell the user to review them there and press Save; nothing has been written to the project and nothing has been run.${saved.error ? ` Saving to Testing Studio failed: ${saved.error}` : ""}`,
      }),
    };
  }

  /** Writes a Testing Studio session's test and its app pin. Never throws: a failed save falls back to the draft. */
  private async saveToStudio(session: Session, source: string): Promise<{ relativePath?: string; error?: string }> {
    if (session.steps.length === 0) return {};
    // A project that cannot be read is not Testing Studio; the draft path handles it as it always did.
    const project = await inspectProject(session.target.projectPath).catch(() => undefined);
    if (project?.runtimeMode !== "bundled") return {};
    try {
      const base = session.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "recorded-flow";
      for (let attempt = 1; attempt <= 50; attempt++) {
        const relativePath = `tests/${base}${attempt === 1 ? "" : `-${attempt}`}.e2e.ts`;
        // Never replaces: a name that is taken is a test the user or an earlier run already made.
        const written = await writeTestFile(session.target.projectPath, relativePath, source, false);
        if (!written.written) continue;
        await writeTestTarget(session.target.projectPath, relativePath, { platform: session.target.platform, ...(session.target.appleOs === "tvos" ? { appleOs: "tvos" as const } : {}), bundleId: session.target.bundleId });
        session.savedPath = relativePath;
        return { relativePath };
      }
      return { error: "Every test name this recording could take is already used." };
    } catch (error) {
      captureServerError(error, "testing.agent.save");
      return { error: errorMessage(error) };
    }
  }

  /** Drops the session. Whatever was recorded stays in the panel, which is the user's to keep. */
  async abort(input: { reason: string }) {
    const session = this.session;
    if (!session || session.status !== "recording") return { ok: true, steps: session?.steps.length ?? 0, wasRecording: false };
    session.status = "aborted";
    session.note = input.reason.trim();
    await this.keep(session);
    this.changed();
    return { ok: true, steps: session.steps.length, wasRecording: true };
  }

  /**
   * Keeps a finished session's steps as an unsaved recording.
   *
   * Best effort on purpose: the agent's turn ends with the flow in the panel, and a draft that
   * could not be written must not turn a recording that worked into a tool error. The panel still
   * has the steps either way — it polls `state()` — and its own autosave is the second chance.
   */
  private async keep(session: Session): Promise<void> {
    if (session.steps.length === 0) return;
    try {
      const draft = await this.drafts.save({
        projectPath: session.target.projectPath,
        title: session.title,
        origin: "agent",
        steps: session.steps,
      });
      session.draftId = draft.id;
    } catch (error) {
      captureServerError(error, "testing.agent.draft");
    }
  }
}

const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
/** The panel's own plumbing; the model drives the recording through the five tools below. */
const appVisibility = { ui: { visibility: ["app"] as ("app" | "model")[] } };
/**
 * Visible to the model *and* to the panel, which is the whole point of this file: the agent drives
 * the recording and the panel shows it. The run, progress, cancel, target, read and list tools in
 * `testing-tools.ts` are shared the same way; the rest stay app-only.
 */
const sharedVisibility = { ui: { visibility: ["app", "model"] as ("app" | "model")[] } };

function safe<T>(handler: (input: T) => Promise<CallToolResult> | CallToolResult) {
  return async (input: T): Promise<CallToolResult> => {
    try {
      return await handler(input);
    } catch (error) {
      captureServerError(error, "testing.agent");
      return { isError: true, content: [{ type: "text", text: errorMessage(error) }] };
    }
  };
}

function dataResult(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

/** Registers the agent recording tools beside `registerTestingTools`, on the same device session. */
export function registerTestingAgentTools(server: McpServer, devices: TestingDevices, recordings = new TestingAgentRecordings(devices)): TestingAgentRecordings {
  registerAppTool(server, "mobile_testing_agent_begin", {
    title: "Begin recording an e2e test",
    description:
      "Start recording an e2e test into Mobile Dev's Testing Studio panel, against the project the panel has selected. The Testing Studio tab must be open. The device and app are picked automatically when unambiguous (the mirrored or only booted device; in Testing Studio the app in the foreground, in a project the matching config target) and reported back in `picked`, so tell the user. Otherwise it refuses naming only what is missing and the one action for each; do that (boot a device, open the app) or ask the user only when they really must open or install the app, then begin again. The steps appear in the panel as you record them. In No project (Testing Studio) mode mobile_testing_agent_finish saves the test pinned to the recorded app and returns its relativePath for mobile_testing_run_test / mobile_testing_run_matrix; in a project the steps stay unsaved for the user.",
    inputSchema: {
      title: z.string().min(1).max(200).describe("The test's title, e.g. \"the explore details screen\"."),
      goal: z.string().min(1).max(500).describe("What this flow covers, in one sentence. Shown to the user in the panel's banner."),
    },
    annotations: write,
    _meta: sharedVisibility,
  }, safe(async (input: { title: string; goal: string }) => dataResult(await recordings.begin(input))));

  registerAppTool(server, "mobile_testing_agent_screen", {
    title: "Read the screen being recorded",
    description:
      "Read the element tree of the screen the recording is on: one row per element with its role, name, text, placeholder, value, testId, state and bounds, and the selector a step on it would emit, its rank, and whether it is unique. Name a ref from this read in mobile_testing_agent_step; never write a locator yourself. Every acting step changes the screen, so read again after each one.",
    inputSchema: {},
    annotations: read,
    _meta: sharedVisibility,
  }, safe(async () => dataResult(await recordings.screen())));

  registerAppTool(server, "mobile_testing_agent_step", {
    title: "Record one step",
    description:
      "Record one step of the flow and, when it acts, take it on the device so the next step is read from the screen the test will be on. Pass a ref from the last screen read; assertions record without touching the device. Pass an instruction and no ref only for an element the screen read reported no selector for. The result says navigated: true when the step replaced the screen, with the recording's goal as a reminder of its scope.",
    inputSchema: {
      ref: z.string().min(1).max(64).optional().describe("An element ref from the latest mobile_testing_agent_screen."),
      kind: z.enum([...PINNED_KINDS, ...AGENT_KINDS, "press"]).optional().describe("The step; defaults to tap, or agentAct with an instruction. On an Apple TV it defaults to press, and tap, swipe and scrollUntilVisible are refused: use press, pressUntilFocused and assertFocused."),
      button: z.enum(REMOTE_BUTTONS as unknown as [RemoteButton, ...RemoteButton[]]).optional().describe("Apple TV only: the remote button a press step presses."),
      durationMs: z.number().int().min(1).max(10_000).optional().describe("Apple TV only: hold the button this long, in milliseconds, for a long press."),
      value: z.string().max(2048).optional().describe("The text fill types, or the text an assertion compares with."),
      direction: z.enum(["up", "down", "left", "right"]).optional().describe("Which way a swipe goes (a swipe with no ref swipes the viewport), or which way pressUntilFocused moves focus."),
      instruction: z.string().max(1000).optional().describe("A sentence for agent.act/agent.assert, for an element nothing can name."),
    },
    annotations: write,
    _meta: sharedVisibility,
  }, safe(async (input: { ref?: string; kind?: string; value?: string; direction?: string; instruction?: string; button?: string; durationMs?: number }) =>
    dataResult(await recordings.step(input))));

  registerAppTool(server, "mobile_testing_agent_finish", {
    title: "Finish the recording",
    description:
      "End the recording. In No project (Testing Studio) mode the test is saved into Testing Studio, pinned to the recorded platform and app, and its relativePath is returned so you can run it. In a project the steps are left unsaved in the Testing Studio panel for the user to adjust and save, and nothing is written. Nothing is run either way.",
    inputSchema: { note: z.string().max(500).optional().describe("One line on what was recorded, for the user.") },
    annotations: write,
    _meta: sharedVisibility,
  }, safe(async (input: { note?: string }) => dataResult(await recordings.finish(input))));

  registerAppTool(server, "mobile_testing_agent_abort", {
    title: "Abandon the recording",
    description: "Drop the recording. Whatever was recorded stays in the Testing Studio panel for the user.",
    inputSchema: { reason: z.string().min(1).max(500).describe("Why the recording stopped.") },
    annotations: write,
    _meta: sharedVisibility,
  }, safe(async (input: { reason: string }) => dataResult(await recordings.abort(input))));

  registerAppTool(server, "mobile_testing_agent_state", {
    title: "Read the agent recording",
    description: "Read the agent recording's status and steps. The Testing Studio panel polls this and adopts the steps as they arrive.",
    inputSchema: {},
    annotations: read,
    _meta: appVisibility,
  }, safe(() => dataResult({ ...recordings.state(), storedTestsRevision: storedTestsChangeRevision(), projectRequest: recordings.panelProjectRequest() })));

  registerAppTool(server, "mobile_testing_set_context", {
    title: "Report the Testing Studio panel's selection",
    description:
      "Tell the server which project, device and bundle id the Testing Studio panel has selected, so an agent recording has something to record against. The panel calls this whenever the selection changes; nothing is ever inferred from the server's own working directory.",
    inputSchema: {
      projectPath: z.string().max(4096),
      deviceId: deviceIdSchema.or(z.literal("")),
      platform: z.enum(["ios", "android"]).optional(),
      kind: z.literal("physical").optional(),
      appleOs: z.literal("tvos").optional(),
      bundleId: z.string().max(512),
    },
    annotations: write,
    _meta: appVisibility,
  }, safe((input: Omit<TestingAgentContext, "platform"> & { platform?: "ios" | "android" }) => {
    // Called on every change and again on the panel's heartbeat; an empty project is the panel leaving.
    recordings.setPanelProject(input.projectPath);
    if (input.projectPath && input.deviceId && input.platform && input.bundleId) recordings.setContext({ ...input, platform: input.platform });
    else recordings.clearContext();
    return dataResult({ ok: true });
  }));

  return recordings;
}
