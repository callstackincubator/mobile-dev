import { componentsAt } from "./screen-annotations.ts";
import type { ScreenBounds, ScreenComponent, ScreenPoint, ScreenSize } from "./screen-annotations.ts";
import type { AppleOs } from "./apple-os.ts";

/**
 * How a recorded step names the element it acted on. The ranks are tried in order and the first
 * one that resolves to exactly one element on screen wins, so a recorded test is pinned to
 * something stable rather than to a coordinate.
 *
 * `point` is the fallback: it always works and it is always brittle, so the emitter marks it.
 */
export type RecordedSelector =
  | { kind: "testId"; testId: string }
  | { kind: "role"; role: string; name: string }
  | { kind: "placeholder"; placeholder: string }
  | { kind: "text"; text: string }
  | { kind: "label"; label: string }
  | { kind: "point"; point: ScreenPoint }
  /**
   * A named selector narrowed to one of its matches by position.
   *
   * The last resort before a coordinate, and far better than one: when nothing on the screen names
   * the element uniquely — the same text on a heading and on a tab, with no distinguishing ancestor
   * to scope under and nothing to `filter({ hasText })` on — a bare selector matching two is a step
   * that fails with `LOCATOR_AMBIGUOUS`, while the same selector at `.nth(i)` is a step that runs.
   * `index` is the position of the element the user actually pointed at, so it is recorded, not
   * guessed. It is still positional, so the emitter says so and names the durable fix.
   */
  | { kind: "nth"; inner: NamedSelector; index: number; matches: number };

/** Every selector that names something, as opposed to a coordinate or a position among names. */
export type NamedSelector = Exclude<RecordedSelector, { kind: "point" } | { kind: "nth" }>;

/**
 * What a recorded step does to the element it named.
 *
 * Every one of these is an action or matcher the `e2e` runner actually has, which is the whole
 * constraint: the element menu offers rows from this list, so a row the runner cannot express is
 * a row that does not exist. `secondaryTap`, `selectOption`, `setInputFiles` and `scrollIntoView`
 * are deliberately absent — the runner declares them, and a device refuses them with
 * `UNSUPPORTED_CAPABILITY`. So are `check`/`uncheck` and `toBeChecked`: the runner has them, and
 * whether a device reports a `checked` state at all depends on the platform and the component, so
 * a row for them would emit a step that cannot be relied on to run.
 *
 * The menu shows the common few up front and the rest behind "All commands"; see `stepOffers` and
 * `allStepOffers`.
 */
export type PinnedStepKind =
  | "tap"
  | "doubleTap"
  | "longPress"
  | "fill"
  | "scrollUntilVisible"
  | "assertVisible"
  | "assertNotVisible"
  | "assertText"
  | "assertContainsText"
  | "assertValue"
  | "assertEnabled"
  | "assertDisabled"
  | "assertSelected"
  | "swipe"
  // Apple TV only: focus is the tvOS equivalent of visibility, and moving it is the equivalent of scrolling.
  | "assertFocused"
  | "pressUntilFocused";

/**
 * The Apple TV remote buttons agent-device's runner can press (`XCUIRemote.shared.press`). There is
 * no play/pause: the runner does not implement it, so a row for it would emit a step that fails.
 */
export type RemoteButton = "up" | "down" | "left" | "right" | "select" | "menu" | "home";
export const REMOTE_BUTTONS: readonly RemoteButton[] = ["up", "down", "left", "right", "select", "menu", "home"];

/** How many presses a `pressUntilFocused` step makes before it fails, unless the step says otherwise. */
export const DEFAULT_MAX_FOCUS_PRESSES = 10;

/** Which remote key the mirror's keyboard and on-screen buttons stand for; undefined for a key the remote lacks. */
export function remoteButtonForKey(code: string): RemoteButton | undefined {
  switch (code) {
    case "ArrowUp": return "up";
    case "ArrowDown": return "down";
    case "ArrowLeft": return "left";
    case "ArrowRight": return "right";
    case "Enter": return "select";
    case "Escape": return "menu";
    case "Home": return "home";
    default: return undefined;
  }
}

/**
 * The four directions `screen.swipe` and `locator.swipe` take, as `e2e`'s own `ScrollDirection`
 * declares them. `Momentum` is the other `SwipeOptions` key and the panel never writes it: its
 * default is `none`, and how hard a flick was thrown is not something a recorded step can observe.
 */
export type SwipeDirection = "up" | "down" | "left" | "right";
export const SWIPE_DIRECTIONS: readonly SwipeDirection[] = ["up", "down", "left", "right"];

/** A direction the runner understands, defaulting to the one the menu lists first. */
export function swipeDirection(value?: string): SwipeDirection {
  return value === "down" || value === "left" || value === "right" ? value : "up";
}

/**
 * The gesture a recorded swipe takes on the device, drawn inside the box it is scoped to.
 *
 * Taken over the middle 70% of the box, so the start and the end are both well inside it: a
 * gesture begun on the very edge of the screen is an edge gesture to the OS — back, the shade,
 * the app switcher — and not the swipe the step describes. The finger travels the way the step is
 * named, which is the direction `e2e` names too.
 *
 * It lives here rather than beside either driver because both take the step they record: the
 * panel sends it through the mirror's input stream, and an agent recording sends it through
 * agent-device. One arithmetic, so a swipe means the same gesture whoever asked for it.
 */
export function swipePath(box: ScreenBounds, direction: SwipeDirection): { from: ScreenPoint; to: ScreenPoint } {
  const midX = box.x + box.width / 2;
  const midY = box.y + box.height / 2;
  const reachX = box.width * 0.35;
  const reachY = box.height * 0.35;
  switch (direction) {
    case "up": return { from: { x: midX, y: midY + reachY }, to: { x: midX, y: midY - reachY } };
    case "down": return { from: { x: midX, y: midY - reachY }, to: { x: midX, y: midY + reachY } };
    case "left": return { from: { x: midX + reachX, y: midY }, to: { x: midX - reachX, y: midY } };
    case "right": return { from: { x: midX - reachX, y: midY }, to: { x: midX + reachX, y: midY } };
  }
}

/**
 * The two steps that are a sentence rather than a locator.
 *
 * `agent.act` and `agent.assert` take an instruction and nothing else — no locator, not even an
 * optional one — so an agent step is a different shape of step, not a pinned one with its selector
 * left out. That is the whole reason `RecordedStep` is a union: a pinned step without a selector
 * has never been a legal step and must stay impossible to write.
 */
export type AgentStepKind = "agentAct" | "agentAssert" | "agentWaitFor";

/** A remote press names no element, so like an agent step it is its own shape. */
export type RemoteStepKind = "press";

export type RecordedStepKind = PinnedStepKind | AgentStepKind | RemoteStepKind;

/**
 * What `agent.assert`'s judge is shown, as `e2e`'s own `VisionMode` declares it: the tree, the tree
 * with a masked screenshot, or the screenshot alone. `false` is the runner's default, which is why
 * the emitter leaves the options object off entirely rather than writing it out.
 */
export type VisionMode = boolean | "only";

/** What every step carries, however it names what it acts on. */
type RecordedStepCommon = {
  id: string;
  /** What the step reads as in the panel's list, e.g. `Tap "Explore" (tab)`. */
  label: string;
};

/** A step pinned to one element, which is every step the mirror's command menu records. */
export type PinnedStep = RecordedStepCommon & {
  kind: PinnedStepKind;
  selector: RecordedSelector;
  /** The text a `fill` types. Only a `fill` has one. */
  value?: string;
  /** Assertion wait budget in milliseconds; absent uses e2e's default. */
  timeoutMs?: number;
  /**
   * Which way a `swipe` goes. Only a `swipe` has one, and it is its own field rather than `value`
   * because it is a choice from four, not text the user supplies — nothing asks for it through a
   * form, and nothing compares it with what is on screen.
   */
  direction?: SwipeDirection;
  /** A `pressUntilFocused` gives up after this many presses; absent means `DEFAULT_MAX_FOCUS_PRESSES`. */
  maxPresses?: number;
  /** Set when every rank matched more than one element, so the panel can flag the step. */
  ambiguous?: boolean;
  /**
   * For a coordinate tap only: something on the same screen the test can wait for first. A
   * coordinate is always actionable, so without this the tap fires before the screen exists.
   */
  anchor?: RecordedSelector;
  /**
   * What the element carried when the step was recorded, so the step list can offer the same
   * commands the mirror's menu did without the tree it resolved from. The screen the step was
   * recorded on is long gone by the time a user re-opens that list, and re-reading the device
   * would answer about a different screen; the fields a command row is gated on are few and they
   * belong to the step, so they are kept with it.
   */
  target?: StepTarget;
};

/**
 * A step the agent carries out, or judges, from a sentence.
 *
 * The element the user tapped to record it is a typing shortcut for that sentence and nothing
 * more: it is never stored here and never emitted, because the runner resolves the instruction
 * against the screen it finds at run time, not against the tree the panel read.
 */
export type AgentStep = RecordedStepCommon & (
  | { kind: "agentAct"; instruction: string; params?: AgentParams }
  | { kind: "agentAssert"; instruction: string; vision?: VisionMode }
  | { kind: "agentWaitFor"; instruction: string; vision?: VisionMode }
);

/**
 * The values an `act` instruction refers to, as the panel records them.
 *
 * Every value is held as the text the user typed and turned into a literal only on emit, because
 * the panel's editor is a key and a text field: there is no type picker, so the text is the only
 * thing there is to store, and storing a parsed value would mean deciding its type at the moment
 * of a keystroke rather than at the moment the file is written.
 *
 * A record rather than a list of pairs, which settles the duplicate key: `params` is an object in
 * the emitted file, so two rows with one key can only ever mean the later row, and keeping a list
 * would preserve a difference the runner cannot express. The editor writes the rows into this in
 * order, so the last row with a given key is the one that survives.
 *
 * `e2e`'s own `AgentParams` admits nested objects, arrays, `Secret` and `unique()`. The panel
 * records none of those: each is a decision with a runtime meaning — a secret is withheld from the
 * model, a unique value defeats the replay cache — and a key/value row is not where that is
 * chosen. Those stay something the user writes in the file.
 */
export type AgentParams = Record<string, string>;

/**
 * One press of an Apple TV remote button. It names no element — the remote acts on whatever holds
 * focus — so there is no selector for it to be ambiguous about, and `durationMs` makes it a long press.
 */
export type RemoteStep = RecordedStepCommon & { kind: "press"; button: RemoteButton; durationMs?: number };

export type RecordedStep = PinnedStep | AgentStep | RemoteStep;

/** e2e's default assertionTimeout when the project does not override it. */
export const DEFAULT_ASSERTION_TIMEOUT_MS = 5_000;

export function isAgentStepKind(kind: RecordedStepKind): kind is AgentStepKind {
  return kind === "agentAct" || kind === "agentAssert" || kind === "agentWaitFor";
}

export function isAgentStep(step: RecordedStep): step is AgentStep {
  return isAgentStepKind(step.kind);
}

export function isRemoteStep(step: RecordedStep): step is RemoteStep {
  return step.kind === "press";
}

/** A step pinned to an element: neither a sentence for the agent nor a remote press. */
export function isPinnedStep(step: RecordedStep): step is PinnedStep {
  return !isAgentStep(step) && !isRemoteStep(step);
}

/**
 * The part of an element a command row is gated on: only a text field can be filled or have a
 * value, and only an element with text of its own can be compared against text. It is a subset of
 * `ScreenComponent` so a live component can be passed straight through.
 */
export type StepTarget = Pick<ScreenComponent, "role" | "placeholder" | "label" | "text" | "value">;

/**
 * The roles `screen.getByRole` accepts, as `e2e`'s own `Role` union declares them.
 *
 * This is a *filter*, never a translation. The engine has already decided what each element's role
 * is — it projected the snapshot the recorder reads, and it will project the one the test runs
 * against — so nothing here renames a role; `tab` reaches the file because the engine said `tab`.
 * But the union is closed, so `getByRole("other", …)` or `getByRole("text", …)` is a type error in
 * the emitted file rather than a query that merely misses, and the engine deliberately keeps an
 * unmapped element type as its own role. Those fall through to the text and label ranks, which is
 * how the element gets named instead.
 */
const QUERYABLE_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox", "radio",
  "radiogroup", "switch", "slider", "spinbutton", "progressbar", "meter", "image", "heading", "tab",
  "tablist", "tabpanel", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio",
  "toolbar", "tooltip", "tree", "treeitem", "list", "listitem", "table", "grid", "row", "rowgroup",
  "rowheader", "cell", "gridcell", "columnheader", "separator", "group", "article", "figure",
  "form", "status", "alert", "dialog", "alertdialog", "main", "navigation", "banner", "contentinfo",
  "complementary", "region",
]);

/**
 * The runner compares text exactly, after collapsing whitespace, so both sides of a count have to
 * be normalised the same way. An accessibility label carries the line breaks of the rendered copy.
 */
const normalize = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

/**
 * The element's accessible *name*: what `getByRole(role, name)` and `getByLabel` match.
 *
 * It is the runner's own `name` field, carried through the read path untouched. A search field
 * whose only text is its placeholder has no name at all, which is why `getByRole("textbox",
 * "Search transactions")` used to be emitted and used to match nothing.
 */
function accessibleName(component: ScreenComponent): string {
  return normalize(component.label);
}

/** The element's own text, which `getByText` searches besides the name. */
function elementText(component: ScreenComponent): string {
  return normalize(component.text);
}

/** Parent links by node id, for the containment the runner's innermost-only rule needs. */
function ancestry(components: ScreenComponent[]): Map<string, string> {
  const parents = new Map<string, string>();
  for (const item of components) if (item.nodeId && item.parentId) parents.set(item.nodeId, item.parentId);
  return parents;
}

function isWithin(parents: Map<string, string>, entry: ScreenComponent, ancestor: ScreenComponent): boolean {
  if (!entry.nodeId || !ancestor.nodeId) return false;
  for (let id = parents.get(entry.nodeId); id !== undefined; id = parents.get(id)) {
    if (id === ancestor.nodeId) return true;
  }
  return false;
}

/**
 * Drops every match that contains another match, which is how the runner answers `getByText` and
 * `getByLabel`.
 *
 * A device tree echoes text upwards: iOS reports a React Native `Text` host view and the
 * `StaticText` inside it with the same label, so without this rule a screen's every piece of text
 * is "ambiguous" and every step records a TODO. The runner does not see it that way, and a
 * recorder that disagrees with the runner is the bug.
 */
function innermostOnly(components: ScreenComponent[], matches: ScreenComponent[]): ScreenComponent[] {
  if (matches.length < 2) return matches;
  const parents = ancestry(components);
  return matches.filter(entry => !matches.some(other => other !== entry && isWithin(parents, other, entry)));
}

/**
 * The elements a selector matches, in the order the runner enumerates them.
 *
 * Ordered, not counted, because `.nth(i)` needs the position of one particular element among them —
 * the one the user pointed at. The order is the snapshot's own: the projection flattens the tree
 * depth first, and the panel passes it through untouched, so the panel's index and the runner's
 * index are the same index.
 */
function matchesTestId(components: ScreenComponent[], testId: string): ScreenComponent[] {
  return components.filter(item => normalize(item.identifier) === normalize(testId));
}

/** A role query compares the role exactly and skips a hidden node, as the runner does. */
function matchesRole(components: ScreenComponent[], role: string, name: string): ScreenComponent[] {
  return components.filter(item => (item.role ?? "") === role && accessibleName(item) === name && item.hidden !== true);
}

function matchesPlaceholder(components: ScreenComponent[], placeholder: string): ScreenComponent[] {
  return components.filter(item => normalize(item.placeholder) === placeholder);
}

function matchesText(components: ScreenComponent[], text: string): ScreenComponent[] {
  return innermostOnly(components, components.filter(item => accessibleName(item) === text || elementText(item) === text));
}

function matchesLabel(components: ScreenComponent[], label: string): ScreenComponent[] {
  return innermostOnly(components, components.filter(item => accessibleName(item) === label));
}

/**
 * The single piece of text inside an element, when there is exactly one.
 *
 * More than one and there is nothing to choose between them, so the element stays unnamed and the
 * ladder moves outwards instead of guessing.
 */
function descendantText(components: ScreenComponent[], owner: ScreenComponent): string | undefined {
  if (!owner.nodeId) return;
  const inside = new Set([owner.nodeId]);
  const found = new Set<string>();
  // One ordered pass: a child always follows its parent in a tree flattened depth-first.
  for (const item of components) {
    if (!item.parentId || !inside.has(item.parentId)) continue;
    if (item.nodeId) inside.add(item.nodeId);
    const text = accessibleName(item) || elementText(item);
    if (text) found.add(text);
    if (found.size > 1) return;
  }
  return [...found][0];
}

export type ResolvedSelector = {
  selector: RecordedSelector;
  ambiguous: boolean;
  component?: ScreenComponent;
  /** How many elements the point sits inside, so the panel knows how far out it can still walk. */
  levels: number;
  /**
   * How many elements the chosen selector matches: 1 when it is pinned, more when every candidate
   * was ambiguous and the best one was kept and flagged. "Ambiguous" on its own is a verdict; the
   * count is the thing a user can act on, and it is what the panel shows them.
   */
  matches: number;
};

const area = ({ bounds }: ScreenComponent) => bounds.width * bounds.height;

/**
 * Whether the tree describes the app at all.
 *
 * The runner's snapshot is rooted at the application, so the simulator's own chrome — clock,
 * Dynamic Island, battery — is simply not in it, and there is no "only the status bar" state left
 * to detect. An empty tree still is one: nothing was attached, or the app has no accessible
 * content, and either way a recorded step would name nothing.
 */
export type TreeHealth = "ok" | "no-accessibility";
export function treeHealth(components: ScreenComponent[]): TreeHealth {
  return components.length > 0 ? "ok" : "no-accessibility";
}

function covers({ bounds }: ScreenComponent, point: ScreenPoint): boolean {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
}

/**
 * Every element the point sits inside, innermost first.
 *
 * The tree is the runner's own, so every element in it is one the runner can address — there is no
 * second tree of React Native fibers lying over the same pixels to choose between, and no
 * simulator chrome to filter out, because the snapshot is rooted at the application.
 *
 * `componentsAt` answers with one branch — an element plus its own ancestors — which is too narrow
 * here, since the point may sit inside siblings' bounds too. The ladder is every hit, ordered by
 * area, which is also the order "walk out to the parent" means on screen.
 */
export function hitLadder(components: ScreenComponent[], point: ScreenPoint, screen?: ScreenSize): ScreenComponent[] {
  const hits = components.filter(item => covers(item, point) && !isScreenSized(item, screen))
    .sort((a, b) => area(a) - area(b) || b.depth - a.depth);
  // The overlay's own pick leads when it is one of them, so the recorder starts on the element the
  // mirror highlights.
  const picked = componentsAt(components, point, screen)[0];
  return picked && hits.includes(picked) ? [picked, ...hits.filter(item => item !== picked)] : hits;
}

/**
 * Turns a point on the screen into the selector a test should use.
 *
 * The hit test is the same one the annotation overlay uses, so what the recorder names is what the
 * user sees highlighted. Uniqueness is checked against the whole tree: a selector that would match
 * two elements is not pinned, it is a flake, so the next rank is tried. If every rank is ambiguous
 * the best one is kept and flagged rather than silently emitting a selector that may hit the wrong
 * element.
 */
export function resolveSelector(components: ScreenComponent[], point: ScreenPoint, screen?: ScreenSize, level = 0): ResolvedSelector {
  // The innermost element under the point often carries nothing addressable — an unlabelled view,
  // a bare container — while something just outside it holds the name or the testID. Reading the
  // whole ladder names the thing the user meant rather than giving up on a coordinate. `level` is
  // the user walking outwards: it drops that many innermost elements.
  const ladder = hitLadder(components, point, screen);
  const levels = ladder.length;
  const chain = ladder.slice(Math.max(0, Math.min(level, levels - 1)));
  const component = chain[0];
  if (!component) return { selector: { kind: "point", point }, ambiguous: false, levels, matches: 1 };
  // A coordinate is what is left when nothing in the chain can be named — the one fallback a point
  // has and an element does not, which is why it lives here rather than in `resolveChain`.
  return resolveChain(components, chain, levels)
    ?? { selector: { kind: "point", point }, ambiguous: false, component, levels, matches: 1 };
}

/**
 * The element and its ancestors, innermost first: the element-shaped equivalent of the hit ladder.
 *
 * The point path reaches a chain by hit-testing; an agent that already named an element reaches
 * the same shape by walking `parentId` up. Both then go through `resolveChain`, so a step an agent
 * records and a step a tap records are resolved by one piece of code rather than two that agree
 * for a while.
 */
export function ancestorChain(components: ScreenComponent[], component: ScreenComponent): ScreenComponent[] {
  const byId = new Map(components.flatMap(item => item.nodeId ? [[item.nodeId, item] as const] : []));
  const chain = [component];
  const seen = new Set(component.nodeId ? [component.nodeId] : []);
  for (let parent = component.parentId; parent !== undefined; ) {
    const next = byId.get(parent);
    // A cycle cannot happen in a tree and would hang the walk if it ever did.
    if (!next || seen.has(parent)) break;
    seen.add(parent);
    chain.push(next);
    parent = next.parentId;
  }
  return chain;
}

/**
 * How a test should name one element, or nothing when the screen offers no way to name it.
 *
 * This is the whole of the ranking — depth first, rank within a depth, the first candidate that
 * resolves to exactly one element winning whatever its rank, and a position among the matches as
 * the last resort. It takes a chain rather than a point because the two callers start from
 * different things: a tap starts from a coordinate and an agent starts from an element it read.
 */
export function resolveComponentSelector(components: ScreenComponent[], component: ScreenComponent, screen?: ScreenSize): ResolvedSelector | undefined {
  // A root spanning the whole screen names nothing; it is the screen. The point path never reaches
  // one because `hitLadder` drops it, and without the same rule here every unnameable element on
  // an app whose root carries a title resolves to that title — `screen.getByText("expoapp57")`,
  // reported as unique, for a scroll bar.
  const chain = ancestorChain(components, component).filter(item => !isScreenSized(item, screen));
  return chain.length > 0 ? resolveChain(components, chain, chain.length) : undefined;
}

function isScreenSized({ bounds }: ScreenComponent, screen?: ScreenSize): boolean {
  return screen !== undefined && bounds.width >= screen.width * .95 && bounds.height >= screen.height * .95;
}

/**
 * The ranks, tried over one chain of elements, innermost first.
 *
 * Returns nothing when no element in the chain carries anything a query could name. The point path
 * answers that with a coordinate; the agent path answers it by saying so, because an agent can
 * describe what it cannot name and a coordinate recorded from a `ref` would be a worse step than
 * the `agent.act` the agent would write instead.
 */
export function resolveChain(components: ScreenComponent[], chain: ScreenComponent[], levels: number): ResolvedSelector | undefined {
  // Only the named ranks; the point fallback is not a candidate, it is what is left when these fail.
  // Depth first, rank within a depth: the innermost element that can be named at all wins, because
  // that is the thing the user pointed at. An enclosing element is reached by pointing at it, or
  // by walking out — not by quietly outranking what is under the pointer.
  type Candidate = { selector: NamedSelector; owner: ScreenComponent };
  const candidates: Candidate[] = [];
  for (const owner of chain.slice(0, 8)) {
    // The role is the runner's own, passed through untouched. Translating it here is what this
    // path exists to stop: the engine already decided that a tab bar's button is a `tab`.
    const role = QUERYABLE_ROLES.has(owner.role ?? "") ? owner.role! : "";
    const name = accessibleName(owner);
    const placeholder = normalize(owner.placeholder);
    const text = elementText(owner);
    if (owner.identifier) candidates.push({ owner, selector: { kind: "testId", testId: owner.identifier } });
    // A role query with no name matches every element of that role, so the pair is the candidate
    // or there is none — which is exactly the search field whose only text is its placeholder.
    if (role && name) candidates.push({ owner, selector: { kind: "role", role, name } });
    if (placeholder) candidates.push({ owner, selector: { kind: "placeholder", placeholder } });
    // `getByText` searches the name and the element's own text, innermost match only.
    if (name || text) candidates.push({ owner, selector: { kind: "text", text: name || text } });
    if (name) candidates.push({ owner, selector: { kind: "label", label: name } });
    // An icon-only control carries nothing itself: a tab bar item is an unlabelled container with
    // the word "Explore" in a sibling of the icon, below the point that was tapped. The one text
    // inside it names it, and tapping that text lands inside the same control.
    if (!owner.identifier && !name) {
      const inside = descendantText(components, owner);
      if (inside) candidates.push({ owner, selector: { kind: "label", label: inside } });
    }
  }

  // The first candidate that resolves to exactly one element wins, whatever its rank: an ambiguous
  // preferred candidate never beats a unique later one, for this element or an enclosing one.
  for (const { selector, owner } of candidates) {
    if (selectorMatches(components, selector).length === 1) {
      return { selector, ambiguous: false, component: owner, levels, matches: 1 };
    }
  }
  // Nothing was unique, so the element is narrowed by position instead. A bare selector matching
  // two is a step that fails with `LOCATOR_AMBIGUOUS`; the same selector at `.nth(i)` is a step
  // that runs, and `i` is where the element the user pointed at actually sits among the matches.
  for (const { selector, owner } of candidates) {
    const found = selectorMatches(components, selector);
    const index = found.indexOf(owner);
    if (index < 0 || found.length < 2) continue;
    return {
      selector: { kind: "nth", inner: selector, index, matches: found.length },
      ambiguous: true, component: owner, levels, matches: found.length,
    };
  }
  // The element matched a candidate the runner would not count it among — a container the
  // innermost-only rule drops, say. The selector still describes it better than a coordinate, so
  // it is kept and flagged; with no candidate at all, there is nothing here to name.
  const fallback = candidates[0];
  return fallback
    ? { selector: fallback.selector, ambiguous: true, component: fallback.owner, levels, matches: selectorMatches(components, fallback.selector).length }
    : undefined;
}

/** The elements one selector matches, in the runner's own order. See the `matches*` helpers. */
function selectorMatches(components: ScreenComponent[], selector: RecordedSelector): ScreenComponent[] {
  switch (selector.kind) {
    case "testId": return matchesTestId(components, selector.testId);
    case "role": return matchesRole(components, selector.role, selector.name);
    case "placeholder": return matchesPlaceholder(components, selector.placeholder);
    case "label": return matchesLabel(components, selector.label);
    case "text": return matchesText(components, selector.text);
    // A point names no element, and an `nth` has already been narrowed to one.
    default: return [];
  }
}

/**
 * Something on this screen a test can wait for, nearest the point first.
 *
 * `screen.tapAt` is the one step with nothing to wait on: a locator action waits up to the action
 * timeout for its element, but a coordinate is always "ready", so a recorded coordinate tap fires
 * into a splash screen and misses. This picks a neighbour that does resolve uniquely, which the
 * emitter puts in front of the tap as a gate.
 */
export function anchorSelector(components: ScreenComponent[], point: ScreenPoint, screen?: ScreenSize): RecordedSelector | undefined {
  const distance = (item: ScreenComponent) =>
    Math.hypot(item.bounds.x + item.bounds.width / 2 - point.x, item.bounds.y + item.bounds.height / 2 - point.y);
  // The screen's own root is the nearest thing to any point and names nothing: gating a step on
  // `expect(screen.getByText("<the app>")).toBeVisible()` waits for the application to exist,
  // which it did before the test started.
  for (const item of components.filter(entry => !isScreenSized(entry, screen))
    .sort((a, b) => distance(a) - distance(b)).slice(0, 40)) {
    if (item.identifier && matchesTestId(components, item.identifier).length === 1) return { kind: "testId", testId: item.identifier };
    const placeholder = normalize(item.placeholder);
    if (placeholder && matchesPlaceholder(components, placeholder).length === 1) return { kind: "placeholder", placeholder };
    const text = accessibleName(item) || elementText(item);
    if (!text) continue;
    if (matchesText(components, text).length === 1) return { kind: "text", text };
    if (matchesLabel(components, text).length === 1) return { kind: "label", label: text };
  }
  return undefined;
}

/**
 * Whether the element a selector names holds focus, which is what `toBeFocused` waits for.
 *
 * `pressUntilFocused` is taken in the panel by pressing and re-reading, and this is how it knows
 * it has arrived. A selector that matches several elements is focused when any of them is: the
 * runner would have refused the step as ambiguous, and a recorded one is already `nth`-narrowed.
 */
export function selectorIsFocused(components: ScreenComponent[], selector: RecordedSelector): boolean {
  if (selector.kind === "point") return false;
  return selectorMatches(components, selector).some(item => item.focused === true);
}

const quote = (value: string) => JSON.stringify(value);

/** A key that can be written bare in an object literal, as opposed to one that has to be quoted. */
const BARE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * A JSON number, exactly. Deliberately not `Number(value)`, which also accepts `0x10`, `1_000`,
 * `Infinity` and a leading `+` — each of which would reach the file as a different number than the
 * text the user typed, or as an identifier.
 */
const JSON_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * One param value as a literal: a number, `true`, `false` or `null` unquoted, anything else as a
 * string.
 *
 * The editor has no type picker, so the text is the type: a user typing `3` into a field called
 * `attempts` means the number, and one typing `a@b.com` means the string. Surrounding whitespace
 * is not part of a number or a keyword, so it is dropped when deciding and when writing one; a
 * string keeps every character it was given, since a trailing space may be exactly what the
 * instruction is about.
 */
function paramValueSource(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "true" || trimmed === "false" || trimmed === "null") return trimmed;
  if (JSON_NUMBER.test(trimmed)) return trimmed;
  return quote(value);
}

/**
 * The `{ params: … }` options argument, or nothing at all.
 *
 * Nothing at all is the point: `params` is the only `ActOptions` key the panel records, so with no
 * params there is no options object to write, and `agent.act("…")` stays the line it always was.
 * A row with a blank key is not a param — it is a row the user has started and not finished — so
 * it is dropped rather than emitted as `"": …`.
 */
function paramsSource(params?: AgentParams): string {
  const entries = Object.entries(params ?? {}).filter(([key]) => key.trim() !== "");
  if (entries.length === 0) return "";
  const body = entries.map(([key, value]) =>
    `${BARE_KEY.test(key) ? key : quote(key)}: ${paramValueSource(value)}`).join(", ");
  return `, { params: { ${body} } }`;
}

/** The locator expression a step emits, e.g. `screen.getByRole("tab", "Explore")`. */
export function selectorSource(selector: RecordedSelector): string {
  switch (selector.kind) {
    case "testId": return `screen.getByTestId(${quote(selector.testId)})`;
    case "role": return `screen.getByRole(${quote(selector.role)}, ${quote(selector.name)})`;
    case "placeholder": return `screen.getByPlaceholder(${quote(selector.placeholder)})`;
    case "text": return `screen.getByText(${quote(selector.text)})`;
    case "label": return `screen.getByLabel(${quote(selector.label)})`;
    case "point": return `screen.tapAt({ x: ${Math.round(selector.point.x)}, y: ${Math.round(selector.point.y)} })`;
    // Chained on the locator, as the runner's own narrowing is.
    case "nth": return `${selectorSource(selector.inner)}.nth(${selector.index})`;
  }
}

/**
 * The expression a step emits, without the `await` or the semicolon the file needs.
 *
 * The element menu keeps this on each action as a tooltip, while its compact row uses the action's
 * plain-language label. The emitter wraps it; nothing else formats steps.
 */
export function stepExpression(step:
  | { kind: PinnedStepKind; selector: RecordedSelector; value?: string; direction?: SwipeDirection; timeoutMs?: number; maxPresses?: number }
  | { kind: "press"; button: RemoteButton; durationMs?: number }
  | { kind: "agentAct"; instruction: string; params?: AgentParams }
  | { kind: "agentAssert"; instruction: string; vision?: VisionMode }
  | { kind: "agentWaitFor"; instruction: string; vision?: VisionMode }
): string {
  // Neither agent call takes a locator, so neither reads a selector: the instruction is the step.
  // `act` has no `vision` at all — the act model pulls pixels itself when the tree lacks what it
  // needs — and `assert`'s defaults to `false`, so an options object is emitted only when the user
  // asked for something other than the default.
  if (step.kind === "agentAct") return `agent.act(${quote(step.instruction)}${paramsSource(step.params)})`;
  if (step.kind === "agentAssert" || step.kind === "agentWaitFor") {
    // `waitFor` judges the same way `assert` does, on a loop, so it takes the same `vision` and
    // leaves it out for the same reason: `false` is what the runner does anyway.
    const call = step.kind === "agentAssert" ? "assert" : "waitFor";
    const vision = step.vision === "only" ? quote("only") : step.vision === true ? "true" : undefined;
    return vision
      ? `agent.${call}(${quote(step.instruction)}, { vision: ${vision} })`
      : `agent.${call}(${quote(step.instruction)})`;
  }
  if (step.kind === "press") return `press(device, ${quote(step.button)}${step.durationMs === undefined ? "" : `, ${step.durationMs}`})`;
  const locator = selectorSource(step.selector);
  const timeout = step.timeoutMs === undefined ? "" : `{ timeout: ${step.timeoutMs} }`;
  switch (step.kind) {
    // A point is already a whole action — `screen.tapAt(...)` — so there is nothing to call on it.
    case "tap": return step.selector.kind === "point" ? locator : `${locator}.tap()`;
    case "doubleTap": return `${locator}.doubleTap()`;
    case "longPress": return `${locator}.longPress()`;
    case "fill": return `${locator}.fill(${quote(step.value ?? "")})`;
    case "scrollUntilVisible": return `screen.scrollUntilVisible(${locator})`;
    case "assertVisible": return `expect(${locator}).toBeVisible(${timeout})`;
    // The runner's own negation, which waits for the element to stay gone rather than catching it
    // mid-transition. `toBeHidden` is the other spelling and means something else on a device:
    // an element that has gone is absent from the tree, not hidden in it.
    case "assertNotVisible": return `expect(${locator}).not.toBeVisible(${timeout})`;
    case "assertText": return `expect(${locator}).toHaveText(${quote(step.value ?? "")}${timeout ? `, ${timeout}` : ""})`;
    case "assertContainsText": return `expect(${locator}).toContainText(${quote(step.value ?? "")}${timeout ? `, ${timeout}` : ""})`;
    case "assertValue": return `expect(${locator}).toHaveValue(${quote(step.value ?? "")}${timeout ? `, ${timeout}` : ""})`;
    case "assertEnabled": return `expect(${locator}).toBeEnabled(${timeout})`;
    case "assertDisabled": return `expect(${locator}).toBeDisabled(${timeout})`;
    case "assertSelected": return `expect(${locator}).toBeSelected(${timeout})`;
    case "assertFocused": return `expect(${locator}).toBeFocused(${timeout})`;
    case "pressUntilFocused": return `pressUntilFocused(device, ${locator}, ${quote(step.direction ?? "down")}${step.maxPresses === undefined ? "" : `, ${step.maxPresses}`})`;
    // The one command with two forms. A point names no element, so there is nothing to scope the
    // gesture to and the viewport is swiped; a selector scopes it to the element it names, which
    // is the difference between flicking the screen and flicking one carousel on it. `momentum`
    // is left at its default, so `direction` is the whole of the options object.
    case "swipe": return `${step.selector.kind === "point" ? "screen" : locator}.swipe({ direction: ${quote(step.direction ?? "up")} })`;
  }
}

/** The verb each kind reads as in the panel's step list. */
const STEP_VERB: Record<RecordedStepKind, string> = {
  tap: "Tap",
  doubleTap: "Double tap",
  longPress: "Long press",
  fill: "Type into",
  scrollUntilVisible: "Scroll to",
  assertVisible: "Expect visible",
  assertNotVisible: "Expect not visible",
  assertText: "Expect text of",
  assertContainsText: "Expect text in",
  assertValue: "Expect value of",
  assertEnabled: "Expect enabled",
  assertDisabled: "Expect disabled",
  assertSelected: "Expect selected",
  swipe: "Swipe",
  assertFocused: "Expect focused",
  pressUntilFocused: "Press until focused",
  press: "Press",
  // An agent step reads as what the agent was told, so the verb says who is acting and the
  // instruction says the rest.
  agentAct: "Agent",
  agentAssert: "Agent check",
  agentWaitFor: "Agent wait",
};

/** Whether the step carries text the user has to supply: one types it, the rest compare with it. */
export function stepNeedsValue(kind: RecordedStepKind): boolean {
  return kind === "fill" || kind === "assertText" || kind === "assertContainsText" || kind === "assertValue";
}

/** How a remote press reads in the panel's step list: `Press down`, or `Long press select (1000 ms)`. */
export function pressLabel(button: RemoteButton, durationMs?: number): string {
  return durationMs === undefined ? `Press ${button}` : `Long press ${button} (${durationMs} ms)`;
}

/** How an agent step reads in the panel's step list: the verb, then the sentence it was given. */
export function agentStepLabel(kind: AgentStepKind, instruction: string): string {
  return `${STEP_VERB[kind]} ${JSON.stringify(instruction)}`;
}

/** How a step reads in the panel's step list. */
export function stepLabel(kind: PinnedStepKind, selector: RecordedSelector, value?: string): string {
  if (kind === "pressUntilFocused") return `Press ${value ?? "down"} until ${stepLabel("tap", selector).replace(/^Tap /, "")} is focused`;
  // Which way it went is the step, so it belongs in the verb rather than trailing the element.
  if (kind === "swipe") {
    const way = `Swipe ${value ?? "up"}`;
    return selector.kind === "point" ? `${way} (viewport)` : `${way} on ${stepLabel("tap", selector).replace(/^Tap /, "")}`;
  }
  const verb = STEP_VERB[kind];
  const suffix = stepNeedsValue(kind) ? ` → ${JSON.stringify(value ?? "")}` : "";
  switch (selector.kind) {
    case "testId": return `${verb} #${selector.testId}${suffix}`;
    case "role": return `${verb} "${selector.name}" (${selector.role})${suffix}`;
    case "placeholder": return `${verb} "${selector.placeholder}"${suffix}`;
    case "text": return `${verb} "${selector.text}"${suffix}`;
    case "label": return `${verb} "${selector.label}"${suffix}`;
    case "point": return `${verb} at ${Math.round(selector.point.x)}, ${Math.round(selector.point.y)}`;
    // The position is the whole point of the step, so the list says which of the matches it is.
    case "nth": return `${stepLabel(kind, selector.inner, value)} (${selector.index + 1} of ${selector.matches})`;
  }
}

/**
 * One row of the element menu: a step the element supports and the code it would add.
 *
 * `needsValue` rows carry text the user has to supply — `fill` types it, `toHaveText` compares it —
 * so the menu asks before the step is recorded rather than emitting an empty string literal.
 */
export type StepOffer = {
  /**
   * Pinned only. An agentic step is never a row here: it names no element, so it cannot be gated
   * on what one carries, and converting a recorded step to one would throw away the locator that
   * step exists for. The mirror offers Agentic from a branch of its own.
   */
  kind: PinnedStepKind;
  /** The code the row exposes as a tooltip, e.g. `screen.getByText("Explore").tap()`. */
  source: string;
  needsValue?: boolean;
  /** What a `needsValue` row starts from: the field's current value, or the element's own text. */
  suggestedValue?: string;
};

/**
 * Whether `fill` is offered on an Apple TV. It is: agent-device's runner types into a focused
 * tvOS text field (checked on the tvOS Settings "Apple TV Name" field with the e2e runner:
 * `getByRole("textbox").fill()` then `toHaveValue`). The field has to be focused first, which on a
 * TV means a `press select`, so a recorded flow presses before it fills.
 */
export const TVOS_SUPPORTS_FILL = true;

/** The roles whose elements take typed text, as `e2e`'s `Role` union names them. */
const TEXT_INPUT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/**
 * What the panel does to the device when a row is chosen.
 *
 * The menu is how a step is recorded, and a step that is recorded but never taken leaves the flow
 * on the wrong screen — the next row would be resolved against a screen the test will not be on.
 * So a row that acts, acts. `none` is for the rows that genuinely change nothing: an assertion
 * reads the screen, and `scrollUntilVisible` is only ever offered for an element the user just
 * pointed at, which is on screen already, so its search loop has nothing to do here.
 */
export type StepEffect = "tap" | "doubleTap" | "type" | "swipe" | "focus" | "none";

export function stepEffect(kind: RecordedStepKind): StepEffect {
  switch (kind) {
    case "tap": return "tap";
    // Two taps, which is the closest the panel's one-shot tap can come to the gesture the step
    // emits. It is what keeps the app on the screen the next step is resolved against; whether
    // the device coalesces them into a real double tap is the app's business, not the step's.
    case "doubleTap": return "doubleTap";
    case "fill": return "type";
    // A swipe moves the screen under the rest of the flow, so it is taken as well as recorded.
    case "swipe": return "swipe";
    // Moving focus changes what is on screen, so it is taken as well as recorded: by pressing and re-reading.
    case "pressUntilFocused": return "focus";
    // `longPress` has no equivalent in the panel's input path, so the step is recorded and the app
    // stays where it is — the same as every assertion, which reads the screen and changes nothing.
    default: return "none";
  }
}

/**
 * What the runner can do with this element, as menu rows.
 *
 * Derived from the element's role and what it carries, never from the app: a role in
 * `TEXT_INPUT_ROLES`, or a placeholder — which only a text field has — is what makes a row a
 * `fill`, and an element with its own text is what makes `toHaveText` a comparison with something
 * rather than with nothing.
 *
 * A coordinate gets the tap alone. There is no element behind it to be visible, to hold text or to
 * be scrolled to, which is the same refusal the recorder makes for a point assertion.
 */
export function stepOffers(selector: RecordedSelector, component?: StepTarget, appleOs: AppleOs = "ios"): StepOffer[] {
  // A narrowed selector supports whatever its inner one does: the narrowing is on the locator, and
  // every action and matcher chains after it.
  const offer = (kind: PinnedStepKind, value?: string, needsValue?: boolean): StepOffer => ({
    kind,
    source: stepExpression({ kind, selector, ...(value === undefined ? {} : { value }) }),
    ...(needsValue ? { needsValue: true } : {}),
    ...(value === undefined ? {} : { suggestedValue: value }),
  });
  // An Apple TV has no touch surface: nothing there is tapped, scrolled to or named by a coordinate.
  if (appleOs === "tvos") return selector.kind === "point" ? [] : [offer("assertFocused"), offer("assertVisible")];
  if (selector.kind === "point") return [offer("tap")];
  const role = component?.role ?? "";
  const placeholder = normalize(component?.placeholder);
  const typeable = TEXT_INPUT_ROLES.has(role) || placeholder !== "";
  // One row per kind, not one per variant. Enumerating `longPress` beside `tap` and `toHaveText`
  // beside `toBeVisible` made the menu a list of near-duplicates of the same selector, which is
  // harder to read than the three choices it is actually offering.
  return [
    offer("tap"),
    ...(typeable ? [offer("fill", normalize(component?.value), true)] : []),
    offer("assertVisible"),
    offer("scrollUntilVisible"),
  ];
}

/**
 * Every step the runner can express for this element, for the menu's "all commands" list.
 *
 * `stepOffers` is the short list — the four things most steps are — and it stays short on purpose.
 * This is the rest of what the runner has, which is the difference between a recorder that can
 * assert an element is *gone* and one whose user has to leave the panel and write that line by
 * hand. Each row is still gated on what the element carries: only a text field can be filled or
 * have a value, and only an element with text of its own can be compared against text.
 *
 * A coordinate still gets the tap alone: there is no element behind it to be visible, to hold
 * text, to be enabled or to be scrolled to.
 */
export function allStepOffers(selector: RecordedSelector, component?: StepTarget, appleOs: AppleOs = "ios"): StepOffer[] {
  const offer = (kind: PinnedStepKind, value?: string): StepOffer => ({
    kind,
    source: stepExpression({ kind, selector, ...(value === undefined ? {} : { value }) }),
    ...(stepNeedsValue(kind) ? { needsValue: true } : {}),
    ...(value === undefined ? {} : { suggestedValue: value }),
  });
  // One row per direction, carrying its own exact code; the menu gathers them into one branch.
  // The direction travels in `suggestedValue` because it is what the chosen row stands for, not
  // text the row asks for — `stepNeedsValue("swipe")` is false, so no form opens.
  const swipes = SWIPE_DIRECTIONS.map(direction => ({
    kind: "swipe" as const,
    source: stepExpression({ kind: "swipe", selector, direction }),
    suggestedValue: direction,
  }));
  // A coordinate still has no element to assert about, fill or scroll to — but it does have a
  // viewport, and `screen.swipe` is about the viewport rather than about anything on it.
  if (selector.kind === "point" && appleOs !== "tvos") return [offer("tap"), ...swipes];
  const role = component?.role ?? "";
  const placeholder = normalize(component?.placeholder);
  const typeable = TEXT_INPUT_ROLES.has(role) || placeholder !== "";
  const text = normalize(component?.label) || normalize(component?.text);
  if (appleOs === "tvos") {
    if (selector.kind === "point") return [];
    // Focus moves by pressing a direction until the element holds it, one row per direction as a swipe has.
    const presses = SWIPE_DIRECTIONS.map(direction => ({
      kind: "pressUntilFocused" as const,
      source: stepExpression({ kind: "pressUntilFocused", selector, direction }),
      suggestedValue: direction,
    }));
    return [
      ...presses,
      ...(typeable && TVOS_SUPPORTS_FILL ? [offer("fill", normalize(component?.value))] : []),
      offer("assertFocused"),
      offer("assertVisible"),
      offer("assertNotVisible"),
      ...(text ? [offer("assertText", text), offer("assertContainsText", text)] : []),
      ...(typeable ? [offer("assertValue", normalize(component?.value))] : []),
      offer("assertEnabled"),
      offer("assertDisabled"),
      offer("assertSelected"),
    ];
  }
  return [
    offer("tap"),
    offer("doubleTap"),
    offer("longPress"),
    ...(typeable ? [offer("fill", normalize(component?.value))] : []),
    ...swipes,
    offer("scrollUntilVisible"),
    offer("assertVisible"),
    offer("assertNotVisible"),
    ...(text ? [offer("assertText", text), offer("assertContainsText", text)] : []),
    ...(typeable ? [offer("assertValue", normalize(component?.value))] : []),
    offer("assertEnabled"),
    offer("assertDisabled"),
    offer("assertSelected"),
  ];
}

/** Whether a command acts on the app or only reads it, for the menu's two groups. */
export function stepIsAssertion(kind: RecordedStepKind): boolean {
  // `agentAssert` is judged by a model rather than matched by a locator, and it still reads the
  // screen without changing it, which is the only distinction this answers.
  return kind.startsWith("assert") || kind === "agentAssert";
}

/** A test title turned into a file name, e.g. `the tab bar works` → `the-tab-bar-works`. */
export function testFileSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return slug || "recorded";
}

/** Whether a recording drives an Apple TV remote, which is when the file needs the remote helpers. */
export function usesRemote(steps: readonly RecordedStep[]): boolean {
  return steps.some(step => step.kind === "press" || step.kind === "pressUntilFocused");
}

/**
 * The helpers a remote recording emits. `press` is the only place the file names e2e's unstable
 * `tvRemote` call (the runner has no TV platform, so tvOS is `platform: "ios"` plus this), so an API
 * change touches one function. `pressUntilFocused` is built on it and bounded.
 */
const REMOTE_HELPER_LINES: EmittedLine[] = [
  `// e2e has no TV platform: the remote is the unstable tvRemote call, wrapped once here.`,
  `const press = (device: any, button: string, durationMs?: number) =>`,
  `  device.unstable_raw.client.command.tvRemote({ ...device.unstable_raw.selection, button, ...(durationMs === undefined ? {} : { durationMs }) });`,
  `const pressUntilFocused = async (device: any, target: any, button: string, maxPresses = ${DEFAULT_MAX_FOCUS_PRESSES}) => {`,
  `  for (let presses = 0; ; presses += 1) {`,
  `    try { return await expect(target).toBeFocused({ timeout: 500 }); }`,
  `    catch (error) { if (presses >= maxPresses) throw error; }`,
  `    await press(device, button);`,
  `  }`,
  `};`,
  ``,
].map(text => ({ text }));

/** One emitted line, and whether the runner will report a step for it. */
type EmittedLine = { text: string; call?: true; loop?: true };

function stepSource(step: RecordedStep): EmittedLine[] {
  // An agent step names no element: there is no selector to be ambiguous, no `nth` to explain and
  // no coordinate to gate behind an anchor, so the instruction is the whole of it.
  if (isAgentStep(step)) return [{ text: `  await ${stepExpression(step)};`, call: true }];
  // A remote press goes straight to the device session, which the runner does not report as a step.
  if (isRemoteStep(step)) return [{ text: `  await ${stepExpression(step)};` }];
  const lines: EmittedLine[] = [];
  // A positional step runs, which a bare ambiguous one does not, so this is a note and not a TODO:
  // nothing has to be edited for the test to work, and the durable fix is still named.
  if (step.selector.kind === "nth") {
    lines.push({ text: `  // ${step.selector.matches} elements match this selector; this is the one that was recorded. A testID would pin it by name.` });
  } else if (step.ambiguous) {
    lines.push({ text: `  // TODO: this matched more than one element. Add a testID to pin it.` });
  }
  if (step.selector.kind === "point") {
    // A swipe of the viewport is the one step a point *means*: `screen.swipe({ direction })` names
    // no coordinate, so nothing in it can break on a layout change and the TODO was simply untrue
    // of it. The anchor below still applies — a swipe is as actionable as a tap and will fire into
    // a splash screen just the same.
    if (step.kind !== "swipe") {
      lines.push({ text: `  // TODO: nothing resolved here. A coordinate tap breaks on any layout change.` });
    }
    // A locator action waits for its element; a coordinate does not, so it would fire into a
    // splash screen. The anchor is the wait the tap itself cannot express — and the runner reports
    // it as a step of its own, which is why it counts as a call.
    if (step.anchor && step.anchor.kind !== "point") {
      lines.push({ text: `  await expect(${selectorSource(step.anchor)}).toBeVisible();`, call: true });
    }
    // A tap at the coordinate, and a swipe of the viewport the coordinate is in: neither needs an
    // element, which is the whole of what a point lacks.
    if (step.kind === "tap" || step.kind === "swipe") { lines.push({ text: `  await ${stepExpression(step)};`, call: true }); return lines; }
    // There is nothing to assert about, type into, or scroll to a bare coordinate.
    lines.push({ text: `  // Skipped a step on a point with no element.` });
    return lines;
  }
  lines.push({ text: `  await ${stepExpression(step)};`, call: true, ...(step.kind === "pressUntilFocused" ? { loop: true as const } : {}) });
  return lines;
}

/**
 * Where one step's lines sit in the emitted file, as 1-based line numbers.
 *
 * `calls` are the lines the runner will report a step for; the rest are the TODO comments a step
 * carries with it. A run marks the calls and leaves the comments alone.
 */
export type EmittedStepSpan = { stepId: string; from: number; to: number; calls: number[] };
export type EmittedTest = {
  source: string;
  spans: EmittedStepSpan[];
  /**
   * Every awaited line in file order, `await app.open()` first.
   *
   * This is what maps the runner's live progress to a line. A `step` event carries
   * `identity.stepIndex` and no source position — only the finished report has one — and the runner
   * reports one step per awaited call, in order, so the index *is* the position in this list.
   * The report reconciles it at the end, so a mismatch corrects itself rather than persisting.
   */
  calls: number[];
  /** The calls that are focus loops: one line, but a runner step per attempt. */
  loops: number[];
};

/**
 * Emits the whole test from the steps, and says which lines each step produced.
 *
 * It is a full re-emit every time, so deleting a step or renaming the test just re-renders —
 * nothing is ever patched in place, and the preview and the saved file are always the same text.
 *
 * The spans are what lets a run report land on the right line. A step is not one line: an
 * ambiguous one carries a TODO above its call, and a coordinate tap carries a TODO and an anchor
 * gate as well. Recovering that by diffing emitted sources, as the preview's new-line animation
 * does, is good enough to flash a line and far too weak to attribute a pass or a failure, so the
 * emitter reports it instead of the reader guessing.
 *
 * A recording is pinned locators by default — that is what makes a recorded test repeatable — so
 * the fixtures and the header comment follow the steps: `agent` is destructured, and the comment
 * says what the file is, only once a recording actually contains an agentic step. A recording
 * without one emits exactly what it always did.
 */
export function emitE2eTestLines(steps: readonly RecordedStep[], options: { title: string; remote?: boolean }): EmittedTest {
  const agentic = steps.some(isAgentStep);
  const remote = options.remote ?? usesRemote(steps);
  const lines: EmittedLine[] = [
    { text: `import { test } from "@e2e-dev/mobile";` },
    { text: `import { expect } from "e2e";` },
    { text: `` },
    ...(remote ? REMOTE_HELPER_LINES : []),
    { text: agentic
      ? `// Recorded from the Testing Studio panel. Pinned locators where an element was named, and agent steps where it was described.`
      : `// Recorded from the Testing Studio panel. Every step is a pinned locator, driven by no agent.` },
    { text: `test(${quote(options.title)}, async ({ ${[agentic ? "agent" : "", "app", "screen", remote ? "device" : ""].filter(Boolean).join(", ")} }) => {` },
    // The runner reports `app.open` as a step like any other, so it counts as a call.
    { text: `  await app.open();`, call: true },
    { text: `` },
  ];
  const spans: EmittedStepSpan[] = [];
  if (steps.length === 0) lines.push({ text: "  // Tap the mirror to record steps." });
  for (const step of steps) {
    const from = lines.length + 1;
    const emitted = stepSource(step);
    lines.push(...emitted);
    spans.push({
      stepId: step.id, from, to: lines.length,
      calls: emitted.flatMap((line, index) => line.call ? [from + index] : []),
    });
  }
  lines.push({ text: `});` }, { text: `` });
  return {
    source: lines.map(line => line.text).join("\n"),
    spans,
    calls: lines.flatMap((line, index) => line.call ? [index + 1] : []),
    loops: lines.flatMap((line, index) => line.loop ? [index + 1] : []),
  };
}

export function emitE2eTest(steps: readonly RecordedStep[], options: { title: string; remote?: boolean }): string {
  return emitE2eTestLines(steps, options).source;
}

/**
 * The sentence an `agent.act` row starts from, written out of the element the user right-clicked.
 *
 * It is a typing shortcut and nothing else: the element is not stored on the step and never
 * reaches the file, because the runner resolves the instruction against the screen it finds at run
 * time. Starting from `tap the "Explore" tab` is the difference between a row the user edits and a
 * blank box they have to compose in, and both end up as the same free text.
 *
 * Empty when the element carries no name at all — there is nothing to call it, so the user says
 * what they mean rather than being handed a sentence about nothing.
 */
export function agentActSuggestion(target?: StepTarget): string {
  const name = normalize(target?.label) || normalize(target?.text) || normalize(target?.placeholder);
  if (!name) return "";
  const role = QUERYABLE_ROLES.has(target?.role ?? "") ? target!.role! : "";
  return role ? `tap the ${JSON.stringify(name)} ${role}` : `tap ${JSON.stringify(name)}`;
}
