import { createHash, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { lstat, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { appKeyOf, nativeSourceTargetsTvOS, type AppleOs } from "@mobile-dev/shared/apple-os.ts";
import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";
import { chooseProjectFolder } from "./project-folder-dialog.ts";
import { recordProjectDialog } from "./telemetry.ts";
import { bundledRuntimeDescriptor, projectRuntimeDescriptor } from "./e2e-runtime.ts";
import type { TestingRuntimeDescriptor } from "./e2e-runtime.ts";
import { discoverTestingTargets } from "./testing-target-discovery.ts";
import type { ForegroundTestingTarget } from "./testing-target-discovery.ts";

/**
 * The projects the Testing Studio panel can record against: folders holding an `e2e.config.ts`. The user
 * always picks one explicitly — the server's own cwd is never assumed to be a project, because the
 * host launches the server from wherever it likes and a wrong guess would write a test file into a
 * folder the user never chose.
 *
 * The list lives on the server, like App Flow's, because the panel document is rebuilt for each
 * host session and only the server can open the system folder picker.
 */
export const TESTING_DIRECTORY = join(homedir(), "Library/Application Support/mobile-dev/testing");

const REGISTRY_FILE = "projects.json";
const MAX_PROJECTS = 12;
const CONFIG_FILES = ["e2e.config.ts", "e2e.config.mts", "e2e.config.js", "e2e.config.mjs"] as const;

export interface TestingProjectChoice {
  path: string;
  name: string;
  lastPickedAt: string;
}

/** One target read out of the project's e2e config, as far as a static read can see it. */
export interface TestingTarget {
  name: string;
  platform?: string;
  /** `tvos` for an Apple TV target. The engine platform stays `ios`: the runner has no TV platform. */
  appleOs?: AppleOs;
  bundleId?: string;
}

export interface TestingProjectConfig {
  path: string;
  name: string;
  /** Absolute path of the config file that was read. */
  configPath: string;
  targets: TestingTarget[];
  /** The Apple OS families the project's native sources build for; empty when there is no native Apple project. */
  appleOs: AppleOs[];
  runtimeMode: "project" | "bundled";
  runtime: TestingRuntimeDescriptor;
  setupState: "configured" | "available";
  targetSource: "project" | "expo-cli" | "static-expo" | "foreground" | "none";
  warning?: string;
}

interface Choice { path: string; lastPickedAt: string }
interface Registry { version: 1; projects: Choice[] }

function normalize(projectPath: string): string {
  const trimmed = projectPath.length > 1 ? projectPath.replace(/\/+$/, "") : projectPath;
  return trimmed.normalize("NFC");
}

function same(left: string, right: string): boolean {
  return normalize(left).localeCompare(normalize(right), "en", { sensitivity: "base" }) === 0;
}

async function isDirectory(path: string): Promise<boolean> {
  return await stat(path).then(entry => entry.isDirectory(), () => false);
}

async function isFile(path: string): Promise<boolean> {
  return await stat(path).then(entry => entry.isFile(), () => false);
}

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, "utf-8")); }
  catch { return null; }
}

function timestamp(value: unknown): string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : "";
}

/**
 * The workspace Testing Studio records against when no project is open: an empty folder in Mobile Dev's
 * private state. It has no e2e config, so the bundled runtime owns it and its tests stay in Mobile
 * Dev. Only the host can name it, so the panel asks the server instead of guessing a path.
 */
export function studioWorkspacePath(): string {
  const stateRoot = process.env.MOBILE_DEV_TESTING_DIRECTORY?.trim() || TESTING_DIRECTORY;
  return normalize(join(stateRoot, "studio-workspace"));
}

/**
 * Whether a chat's working directory is a mobile project the Testing Studio panel can work in: a project
 * the panel already lists, or a folder carrying a project marker (a package manifest, an Expo
 * config, an e2e config, a native iOS or Android project). A scratch folder holds none of these, so
 * it is not a project and the panel records in No project (Testing Studio) instead.
 */
export async function isChatProject(directory: string, known: readonly { path: string }[] = []): Promise<boolean> {
  const path = normalize(directory.trim());
  if (!path || !isAbsolute(path) || !(await isDirectory(path))) return false;
  if (same(path, studioWorkspacePath())) return false;
  if (known.some(entry => same(entry.path, path))) return true;
  const files = ["package.json", "app.json", "app.config.ts", "app.config.js", "app.config.json", "Package.swift", "Podfile", "pubspec.yaml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", ...CONFIG_FILES];
  for (const file of files) if (await isFile(join(path, file))) return true;
  const entries = await readdir(path).catch(() => [] as string[]);
  if (entries.some(name => name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace"))) return true;
  for (const native of ["ios", "android"]) {
    if (!(await isDirectory(join(path, native)))) continue;
    const inner = await readdir(join(path, native)).catch(() => [] as string[]);
    if (inner.some(name => name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace") || name.startsWith("build.gradle") || name === "Podfile")) return true;
  }
  return false;
}

/** Whether two project paths name the same folder. */
export function sameProjectPath(left: string, right: string): boolean { return same(left, right); }

/** The e2e config file of a project folder, or undefined when it holds none. */
export async function findConfig(projectPath: string): Promise<string | undefined> {
  for (const file of CONFIG_FILES) {
    const candidate = join(projectPath, file);
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

/** `appleOs: 'tvos'` in the entry, or a target named tv/tvos/appletv; the engine platform alone cannot tell. */
function targetAppleOs(name: string, entry: string): AppleOs | undefined {
  const declared = entry.match(/appleOs\s*:\s*["'`](ios|tvos)["'`]/)?.[1] as AppleOs | undefined;
  if (declared) return declared;
  return /(^|[^a-z])(apple-?)?tv(os)?($|[^a-z])/i.test(name) ? "tvos" : undefined;
}

/** The Apple OS families a project's native sources target: a Podfile `platform :tvos` or an Xcode `SDKROOT = appletvos`. */
export async function detectAppleOs(projectPath: string): Promise<AppleOs[]> {
  const found = new Set<AppleOs>();
  const roots = [projectPath, join(projectPath, "ios"), join(projectPath, "tvos")];
  for (const root of roots) {
    const podfile = await readFile(join(root, "Podfile"), "utf-8").catch(() => undefined);
    if (podfile !== undefined) found.add(nativeSourceTargetsTvOS(podfile, "podfile") ? "tvos" : "ios");
    for (const entry of await readdir(root).catch(() => [] as string[])) {
      if (!entry.endsWith(".xcodeproj")) continue;
      const project = await readFile(join(root, entry, "project.pbxproj"), "utf-8").catch(() => undefined);
      if (project === undefined) continue;
      if (nativeSourceTargetsTvOS(project, "pbxproj")) found.add("tvos");
      if (/\bSDKROOT\s*=\s*"?iphoneos"?\s*;/.test(project)) found.add("ios");
    }
  }
  return [...found];
}

/** A tvOS-only native project makes its otherwise unmarked iOS-engine targets Apple TV targets. */
export function withProjectAppleOs(targets: TestingTarget[], projectOs: readonly AppleOs[]): TestingTarget[] {
  if (projectOs.length !== 1 || projectOs[0] !== "tvos") return targets;
  return targets.map(target => target.platform === "ios" && !target.appleOs ? { ...target, appleOs: "tvos" as const } : target);
}

/**
 * Reads the targets out of an e2e config without executing it.
 *
 * The config is TypeScript that imports the project's own engines, so evaluating it properly would
 * mean running the user's code in the server process. A static read is enough for what the panel
 * needs — a target name, its platform, and the bundle id to launch — and anything it cannot see is
 * left undefined for the panel to ask about once.
 */
export function parseTargets(source: string): TestingTarget[] {
  const targets: TestingTarget[] = [];
  // A target may name its engine through a variable (`const tv = mobile({ platform: 'ios', device })`),
  // which is how a tvOS target is written: look the platform up where the variable is declared.
  const engines = new Map<string, string>();
  for (const declaration of source.matchAll(/\bconst\s+(\w+)\s*=\s*mobile\(\s*\{([^}]*)\}/g)) {
    const declared = declaration[2].match(/platform\s*:\s*["'`]([^"'`]+)["'`]/)?.[1];
    if (declared) engines.set(declaration[1], declared);
  }
  const block = source.match(/targets\s*:\s*\[([\s\S]*?)\n\s*\]/);
  const body = block?.[1];
  if (!body) return targets;
  // Each entry starts at a `name:` and runs to the next one, so a bundleId is attributed to the
  // target it sits in rather than to the first target in the list.
  const names = [...body.matchAll(/name\s*:\s*["'`]([^"'`]+)["'`]/g)];
  for (const [index, match] of names.entries()) {
    const start = match.index ?? 0;
    const end = index + 1 < names.length ? names[index + 1].index ?? body.length : body.length;
    const entry = body.slice(start, end);
    const engine = entry.match(/engine\s*:\s*(\w+)\s*[,}\n]/)?.[1];
    const platform = entry.match(/platform\s*:\s*["'`]([^"'`]+)["'`]/)?.[1] ?? (engine ? engines.get(engine) : undefined);
    const bundleId = entry.match(/bundleId\s*:\s*["'`]([^"'`]+)["'`]/)?.[1];
    const appleOs = platform === "ios" ? targetAppleOs(match[1], entry) : undefined;
    targets.push({ name: match[1], ...(platform ? { platform } : {}), ...(appleOs ? { appleOs } : {}), ...(bundleId ? { bundleId } : {}) });
  }
  return targets;
}

/** Reads one selected project and chooses its compatible project-local or bundled runtime. */
export async function inspectProject(projectPath: string, foreground?: ForegroundTestingTarget): Promise<TestingProjectConfig> {
  const path = normalize(projectPath.trim());
  if (!isAbsolute(path)) throw new ExpectedOperationError("invalid_input", "Choose the project folder.");
  if (path === studioWorkspacePath()) await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await isDirectory(path))) throw new ExpectedOperationError("invalid_input", "That project folder no longer exists.");
  const configPath = await findConfig(path);
  const source = configPath ? await readFile(configPath, "utf-8").catch(() => "") : "";
  const configuredTargets = parseTargets(source);
  const appleOs = await detectAppleOs(path);
  const compatibleTargets = withProjectAppleOs(configuredTargets, appleOs).filter(target => (target.platform === "ios" || target.platform === "android") && target.bundleId);
  const projectRuntime = configPath && compatibleTargets.length ? await projectRuntimeDescriptor(path) : undefined;
  if (projectRuntime) return {
    path, name: basename(path) || path, configPath: configPath!, targets: compatibleTargets, appleOs,
    runtimeMode: "project", runtime: projectRuntime, setupState: "configured", targetSource: "project",
  };
  const discovered = await discoverTestingTargets(path, foreground);
  const reason = !configPath ? "No e2e config is present."
    : compatibleTargets.length === 0 ? "The project config has no compatible mobile target."
      : "The project-local e2e runtime is missing or incompatible with this Mobile Dev version.";
  return {
    path, name: basename(path) || path, configPath: configPath ?? "", targets: withProjectAppleOs(discovered.targets, appleOs), appleOs,
    runtimeMode: "bundled", runtime: await bundledRuntimeDescriptor(reason), setupState: "available",
    targetSource: discovered.source, warning: [reason, discovered.warning].filter(Boolean).join(" "),
  };
}

export class TestingProjectChoices {
  readonly directory: string;
  /** The system folder picker, injectable so a test never opens a dialog. */
  private readonly pick: () => Promise<string | undefined>;
  private updates: Promise<unknown> = Promise.resolve();

  constructor(directory: string, pick: () => Promise<string | undefined> = chooseProjectFolder) {
    this.directory = directory;
    this.pick = pick;
  }

  private get path(): string { return join(this.directory, REGISTRY_FILE); }

  private async read(): Promise<Choice[]> {
    const saved = await readJson(this.path) as Partial<Registry> | null;
    const entries = Array.isArray(saved?.projects) ? saved.projects : [];
    return entries
      .filter((entry): entry is Choice => typeof entry?.path === "string")
      .map(entry => ({ path: entry.path, lastPickedAt: timestamp(entry.lastPickedAt) }));
  }

  private static clean(projects: readonly Choice[]): TestingProjectChoice[] {
    const seen = new Set<string>();
    const unique: TestingProjectChoice[] = [];
    for (const entry of [...projects].sort((left, right) => right.lastPickedAt.localeCompare(left.lastPickedAt))) {
      if (!isAbsolute(entry.path)) continue;
      const path = normalize(entry.path);
      if (seen.has(path)) continue;
      seen.add(path);
      unique.push({ path, name: basename(path) || path, lastPickedAt: entry.lastPickedAt });
    }
    return unique.slice(0, MAX_PROJECTS);
  }

  private async write(projects: readonly Choice[]): Promise<void> {
    const registry: Registry = { version: 1, projects: projects.map(entry => ({ path: normalize(entry.path), lastPickedAt: entry.lastPickedAt })) };
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(registry, null, 2), "utf-8");
      await rename(temporary, this.path);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private async change(changed: (known: Choice[]) => Choice[]): Promise<TestingProjectChoice[]> {
    const next = this.updates.catch(() => undefined).then(async () => {
      const known = TestingProjectChoices.clean(changed(await this.read())).map(entry => ({ path: entry.path, lastPickedAt: entry.lastPickedAt }));
      await this.write(known);
      return TestingProjectChoices.clean(known);
    });
    this.updates = next;
    return await next;
  }

  /** Recorded folders that still exist, including zero-setup projects without an e2e config. */
  async list(): Promise<TestingProjectChoice[]> {
    const studio = studioWorkspacePath();
    const projects = TestingProjectChoices.clean(await this.read()).filter(entry => !same(entry.path, studio));
    const available = await Promise.all(projects.map(async entry => ((await isDirectory(entry.path)) ? entry : null)));
    return available.filter((entry): entry is TestingProjectChoice => entry !== null);
  }

  /**
   * Records a chosen folder. A folder with no e2e config is refused here rather than at the first
   * recording, so the panel's own list never offers one the recorder cannot write a test for.
   */
  async record(projectPath: string): Promise<TestingProjectChoice> {
    const { path } = await inspectProject(projectPath);
    const stamp = new Date().toISOString();
    const projects = await this.change(known => [{ path, lastPickedAt: stamp }, ...known.filter(entry => !same(entry.path, path))]);
    const recorded = projects.find(entry => same(entry.path, path));
    if (!recorded) throw new ExpectedOperationError("invalid_input", "That project folder no longer exists.");
    return recorded;
  }

  /** Opens the system folder picker and records what it returns. Undefined means the user cancelled. */
  async choose(): Promise<TestingProjectChoice | undefined> {
    const startedAt = Date.now();
    try {
      const path = await this.pick();
      if (!path) {
        recordProjectDialog("cancelled", Date.now() - startedAt);
        return undefined;
      }
      const project = await this.record(path);
      recordProjectDialog("chosen", Date.now() - startedAt);
      return project;
    } catch (error) {
      recordProjectDialog("failed", Date.now() - startedAt);
      throw error;
    }
  }
}

/** Where a recorded test may be written: the project's own `tests/` folder, nothing else. */
const TESTS_DIRECTORY = "tests";
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_TEST_BYTES = 256 * 1024;

export interface WrittenTest { path: string; written: boolean; existed: boolean }

/**
 * Project mode stores tests in the project. Bundled mode deliberately does not: its saved tests
 * live under Mobile Dev's private state, keyed by a digest so telemetry, logs and directory names
 * never contain the selected project's path.
 */
function bundledProjectDirectory(projectPath: string): string {
  const stateRoot = process.env.MOBILE_DEV_TESTING_DIRECTORY?.trim() || TESTING_DIRECTORY;
  return join(stateRoot, "bundled", sourceHash(normalize(projectPath)));
}

async function testStorage(projectPath: string): Promise<{ project: TestingProjectConfig; root: string }> {
  const project = await inspectProject(projectPath);
  return { project, root: project.runtimeMode === "project" ? project.path : bundledProjectDirectory(project.path) };
}

/**
 * Resolves the absolute path a recorded test may be written to.
 *
 * The panel can ask the server to write a file, so this is the boundary that decides where. A
 * path is accepted only when it is inside the chosen project's `tests/` folder after resolution,
 * which is what rejects `..`, an absolute path, and a name that climbs out through a symlinked
 * directory. The caller has already been told the file must be a `.e2e.ts`.
 */
export async function resolveTestPath(projectPath: string, relativePath: string): Promise<string> {
  const root = normalize(projectPath.trim());
  if (!isAbsolute(root)) throw new ExpectedOperationError("invalid_input", "Choose the project folder.");
  const requested = relativePath.trim().replace(/\\/g, "/");
  const segments = requested.split("/").filter(Boolean);
  if (segments[0] !== TESTS_DIRECTORY) throw new ExpectedOperationError("invalid_input", "A recorded test is written inside the project's tests/ folder.");
  if (segments.length < 2) throw new ExpectedOperationError("invalid_input", "Name the test file.");
  if (!segments.every(segment => SEGMENT.test(segment))) throw new ExpectedOperationError("invalid_input", "Use letters, digits, dots, dashes and underscores in the file name.");
  if (!segments.at(-1)!.endsWith(".e2e.ts")) throw new ExpectedOperationError("invalid_input", "A recorded test file ends in .e2e.ts.");

  const testsRoot = resolve(root, TESTS_DIRECTORY);
  const target = resolve(root, ...segments);
  const inside = relative(testsRoot, target);
  if (inside.startsWith("..") || isAbsolute(inside)) throw new ExpectedOperationError("invalid_input", "A recorded test is written inside the project's tests/ folder.");

  // A symlinked directory on the way down would land the write outside the project however the
  // path reads, so each level from tests/ downwards is checked rather than trusting the resolved
  // string. Levels that do not exist yet are created by the write and cannot be links.
  let directory = testsRoot;
  for (const segment of [undefined, ...segments.slice(1, -1)]) {
    if (segment !== undefined) directory = join(directory, segment);
    const info = await lstat(directory).catch(() => undefined);
    if (info?.isSymbolicLink()) throw new ExpectedOperationError("invalid_input", "That tests folder is a symbolic link.");
  }
  const existing = await lstat(target).catch(() => undefined);
  if (existing?.isSymbolicLink()) throw new ExpectedOperationError("invalid_input", "That test file is a symbolic link.");
  if (existing && !existing.isFile()) throw new ExpectedOperationError("invalid_input", "That path is not a file.");
  return target;
}

/**
 * Resolves the paths an app-requested run may hand to the project's CLI.
 *
 * Runs have the same boundary as reads and writes: the test must be below `tests/`, and the only
 * config that may be executed is the config discovered in the selected project. Keeping this at
 * the tool boundary prevents a crafted app call from turning the runner into an arbitrary module
 * loader while leaving `runRecordedTest` independently usable by its lower-level tests.
 */
export async function resolveTestRunPaths(projectPath: string, relativePath: string, configPath?: string, previewSource = false): Promise<{
  projectPath: string;
  relativePath: string;
  configPath?: string;
}> {
  const { project, root } = await testStorage(projectPath);
  const testPath = await resolveTestPath(root, relativePath);
  if (!previewSource && !(await isFile(testPath))) throw new ExpectedOperationError("invalid_input", "That test file is no longer there.");
  if (configPath !== undefined) {
    const requestedConfig = normalize(configPath.trim());
    if (!isAbsolute(requestedConfig) || !same(resolve(requestedConfig), resolve(project.configPath)))
      throw new ExpectedOperationError("invalid_input", "Run the project with its own e2e config.");
  }
  return {
    projectPath: project.path,
    relativePath: [TESTS_DIRECTORY, ...relative(resolve(root, TESTS_DIRECTORY), testPath).split(/[\\/]/).filter(Boolean)].join("/"),
    ...(configPath === undefined ? {} : { configPath: project.configPath }),
  };
}

/**
 * Writes one recorded test into the project. Without `overwrite` an existing file is reported
 * rather than replaced, so the panel can ask before it destroys someone's test.
 */
/**
 * Moves whenever a stored test or its pinned app changes on disk, by any writer: the panel, an
 * agent's `branch_line`, `set_target`, `wait_for_app` pins, a save. The Testing Studio panel's poll reads it
 * so it reloads what it shows without the user reselecting the test.
 */
let storedTestsRevision = 0;
export function storedTestsChangeRevision(): number { return storedTestsRevision; }

export async function writeTestFile(projectPath: string, relativePath: string, contents: string, overwrite = false): Promise<WrittenTest> {
  const { root } = await testStorage(projectPath);
  if (Buffer.byteLength(contents, "utf-8") > MAX_TEST_BYTES) throw new ExpectedOperationError("invalid_input", "That test is too large to write.");
  const target = await resolveTestPath(root, relativePath);
  const existed = await isFile(target);
  if (existed && !overwrite) return { path: target, written: false, existed };
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, "utf-8");
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  storedTestsRevision += 1;
  return { path: target, written: true, existed };
}

/** One test the project already holds, as a row of the panel's list. */
export interface StoredTest {
  /** Path under the project, e.g. `tests/a-recorded-flow.e2e.ts`. */
  relativePath: string;
  /** The file's own name, which is what the row reads as. */
  name: string;
  updatedAt: string;
  sizeBytes: number;
  /** The app a bundled test is pinned to; absent for project tests and for tests not yet run or saved with one. */
  target?: TestTarget;
}

/**
 * The app a Testing Studio test runs against, kept beside the test and never inside its source.
 * `platform` and `bundleId` are the app it was recorded or first pinned against; `apps` holds the
 * app id the user added for the other platform, so the same test can run there too.
 */
export interface TestTarget { platform: "ios" | "android"; /** `tvos` when the test was recorded on an Apple TV; the engine platform stays `ios`. */ appleOs?: "tvos"; bundleId: string; apps?: { ios?: string; android?: string; tvos?: string } }

const APP_KEYS = ["ios", "tvos", "android"] as const;

const TARGETS_FILE = "targets.json";

const validAppId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 512;

function validTarget(value: unknown): TestTarget | undefined {
  const entry = value as Partial<TestTarget> | null;
  if (!(entry?.platform === "ios" || entry?.platform === "android") || !validAppId(entry.bundleId)) return undefined;
  const appleOs = entry.platform === "ios" && entry.appleOs === "tvos" ? "tvos" as const : undefined;
  const own = appKeyOf({ platform: entry.platform, appleOs });
  const apps: NonNullable<TestTarget["apps"]> = {};
  for (const key of APP_KEYS) {
    const id = entry.apps?.[key];
    if (key !== own && validAppId(id)) apps[key] = id;
  }
  return { platform: entry.platform, ...(appleOs ? { appleOs } : {}), bundleId: entry.bundleId, ...(Object.keys(apps).length > 0 ? { apps } : {}) };
}

async function readTargets(root: string): Promise<Record<string, TestTarget>> {
  const saved = await readJson(join(root, TARGETS_FILE)) as { targets?: Record<string, unknown> } | null;
  const targets: Record<string, TestTarget> = {};
  for (const [path, value] of Object.entries(saved?.targets ?? {})) { const target = validTarget(value); if (target) targets[path] = target; }
  return targets;
}

async function changeTargets(root: string, change: (targets: Record<string, TestTarget>) => void): Promise<void> {
  const targets = await readTargets(root);
  change(targets);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const file = join(root, TARGETS_FILE);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, targets }, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * Pins a Testing Studio test to the app it was recorded or first run against. Only bundled tests carry one:
 * a project test's app is its config's target, and nothing is written into the project for it.
 */
export async function writeTestTarget(projectPath: string, relativePath: string, target: TestTarget, mode: "replace" | "add" = "replace"): Promise<boolean> {
  const { project, root } = await testStorage(projectPath);
  if (project.runtimeMode !== "bundled") return false;
  const file = await resolveTestPath(root, relativePath);
  if (!(await isFile(file))) throw new ExpectedOperationError("invalid_input", "Save the test before pinning an app to it.");
  const checked = validTarget({ platform: target.platform, appleOs: target.appleOs, bundleId: target.bundleId });
  if (!checked) throw new ExpectedOperationError("invalid_input", "Choose an iOS or Android app identifier.");
  await changeTargets(root, targets => {
    const current = targets[relativePath];
    // "add" gives the test an app on a second platform and leaves the recorded one in place.
    if (mode === "add" && current && appKeyOf(current) !== appKeyOf(checked)) {
      targets[relativePath] = { ...current, apps: { ...current.apps, [appKeyOf(checked)]: checked.bundleId } };
      return;
    }
    // Replacing the recorded app on its own platform keeps the one added for the other; a
    // recorded app on another platform is a different test, so nothing of the old pin stays.
    const kept = current && appKeyOf(current) === appKeyOf(checked) ? current.apps : undefined;
    targets[relativePath] = { ...checked, ...(kept ? { apps: kept } : {}) };
  });
  storedTestsRevision += 1;
  return true;
}

/** The app a bundled test is pinned to, if any. */
export async function readTestTarget(projectPath: string, relativePath: string): Promise<TestTarget | undefined> {
  const { project, root } = await testStorage(projectPath);
  return project.runtimeMode === "bundled" ? (await readTargets(root))[relativePath] : undefined;
}

/** How deep under `tests/` the listing walks. Deeper than a folder per feature is not a list. */
const MAX_TEST_DEPTH = 3;
/** A project with more tests than this is browsed in an editor, not in a popover. */
const MAX_LISTED_TESTS = 200;

/**
 * The `.e2e.ts` files already in the project's `tests/` folder, newest first.
 *
 * This is the other half of the panel's list: a recording that has been written into the project
 * is no longer a draft, and before this it simply left the list when it was saved — the user
 * pressed Save and watched their test disappear. Read rather than remembered, so a test written by
 * hand, by an agent or by another checkout is in the list too.
 *
 * A project with no `tests/` folder yet is an empty list, not an error: nothing has been saved.
 */
export async function listTestFiles(projectPath: string): Promise<StoredTest[]> {
  const { project, root } = await testStorage(projectPath);
  const testsRoot = resolve(root, TESTS_DIRECTORY);
  const pinned = project.runtimeMode === "bundled" ? await readTargets(root) : {};
  const found: StoredTest[] = [];
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_TEST_DEPTH || found.length >= MAX_LISTED_TESTS) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (found.length >= MAX_LISTED_TESTS) return;
      const child = join(directory, entry.name);
      // Symlinks are skipped rather than followed: the listing must not walk out of the project.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await walk(child, depth + 1); continue; }
      if (!entry.isFile() || !entry.name.endsWith(".e2e.ts")) continue;
      const info = await stat(child).catch(() => undefined);
      if (!info) continue;
      const relativePath = [TESTS_DIRECTORY, ...relative(testsRoot, child).split(/[\\/]/).filter(Boolean)].join("/");
      found.push({
        relativePath,
        name: entry.name,
        updatedAt: info.mtime.toISOString(),
        sizeBytes: info.size,
        ...(pinned[relativePath] ? { target: pinned[relativePath] } : {}),
      });
    }
  };
  await walk(testsRoot, 1);
  return found.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** Reads a listed test for the panel's read-only source preview. */
export async function readTestFile(projectPath: string, relativePath: string): Promise<string> {
  const { root } = await testStorage(projectPath);
  const target = await resolveTestPath(root, relativePath);
  const info = await stat(target).catch(() => undefined);
  if (!info?.isFile()) throw new ExpectedOperationError("invalid_input", "That test file is no longer there.");
  if (info.size > MAX_TEST_BYTES) throw new ExpectedOperationError("invalid_input", "That test is too large to preview.");
  return readFile(target, "utf-8");
}

type StagedTest = { projectPath: string; relativePath: string; originalHash: string; source: string };
const STAGED_TESTS_DIRECTORY = join(tmpdir(), "mobile-dev-testing-edits");

function sourceHash(source: string): string { return createHash("sha256").update(source).digest("hex"); }
function stagedPath(projectPath: string, relativePath: string): string {
  return join(STAGED_TESTS_DIRECTORY, `${sourceHash(`${projectPath}\0${relativePath}`)}.json`);
}

async function stagedTest(projectPath: string, relativePath: string): Promise<StagedTest | undefined> {
  const source = await readFile(stagedPath(projectPath, relativePath), "utf-8").catch(() => undefined);
  if (!source) return;
  try {
    const staged = JSON.parse(source) as StagedTest;
    if (staged.projectPath === projectPath && staged.relativePath === relativePath
      && /^[a-f0-9]{64}$/.test(staged.originalHash) && typeof staged.source === "string") return staged;
  } catch { /* An incomplete temp file is not a test. */ }
}

/** Opens the original plus any working copy left by an earlier panel session. */
export async function previewTestFile(projectPath: string, relativePath: string) {
  const original = await readTestFile(projectPath, relativePath);
  const staged = await stagedTest(projectPath, relativePath);
  return { source: staged?.source ?? original, originalHash: staged?.originalHash ?? sourceHash(original), staged: Boolean(staged) };
}

/** Replaces only the temporary copy. The project file stays unchanged until Save. */
export async function stageTestFile(projectPath: string, relativePath: string, originalHash: string, source: string): Promise<void> {
  await readTestFile(projectPath, relativePath);
  if (!/^[a-f0-9]{64}$/.test(originalHash)) throw new ExpectedOperationError("invalid_input", "Open the test before editing it.");
  if (Buffer.byteLength(source, "utf-8") > MAX_TEST_BYTES) throw new ExpectedOperationError("invalid_input", "That test is too large to save.");
  const path = stagedPath(projectPath, relativePath);
  const existing = await stagedTest(projectPath, relativePath);
  if (existing && existing.originalHash !== originalHash) throw new ExpectedOperationError("invalid_input", "The working copy changed. Reopen the test before editing it.");
  await mkdir(STAGED_TESTS_DIRECTORY, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ projectPath, relativePath, originalHash, source } satisfies StagedTest), { mode: 0o600 });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => undefined); }
}

/** Commits the working copy only if nobody changed the project file after editing began. */
export async function saveStagedTestFile(projectPath: string, relativePath: string): Promise<{ path: string; originalHash: string }> {
  const staged = await stagedTest(projectPath, relativePath);
  if (!staged) throw new ExpectedOperationError("invalid_input", "There are no staged edits for this test.");
  const original = await readTestFile(projectPath, relativePath);
  if (sourceHash(original) !== staged.originalHash)
    throw new ExpectedOperationError("invalid_input", "The test changed on disk since it was opened. Reopen it before saving.");
  const written = await writeTestFile(projectPath, relativePath, staged.source, true);
  await unlink(stagedPath(projectPath, relativePath));
  return { path: written.path, originalHash: sourceHash(staged.source) };
}

/** Undo drops the working copy and returns the original source. */
export async function discardStagedTestFile(projectPath: string, relativePath: string): Promise<{ source: string; originalHash: string }> {
  const original = await readTestFile(projectPath, relativePath);
  await unlink(stagedPath(projectPath, relativePath)).catch(() => undefined);
  return { source: original, originalHash: sourceHash(original) };
}

/**
 * Deletes one test the project holds. The panel asks before this runs, and the host asks again:
 * this removes a file from the user's repository, which nothing here can put back.
 */
export async function deleteTestFile(projectPath: string, relativePath: string): Promise<{ path: string; removed: boolean }> {
  const { project, root } = await testStorage(projectPath);
  const target = await resolveTestPath(root, relativePath);
  const removed = await unlink(target).then(() => true, () => false);
  if (removed && project.runtimeMode === "bundled") await changeTargets(root, targets => { delete targets[relativePath]; }).catch(() => undefined);
  if (removed) storedTestsRevision += 1;
  return { path: target, removed };
}
