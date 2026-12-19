# Contributing to Mobile Dev

This guide covers building the plugin, installing it locally, and working on its UI
and native helpers. To use the prebuilt plugin, see the [README](README.md#install).

## Repository layout

The repository is an npm workspace. Host-independent code lives in `packages/`; each
product that ships it lives in `apps/`. Adding a host means adding an app; the shared
packages know no host by name. Hosts that load a plugin folder with the shared server
(Claude, Cursor) need only an app with a manifest, an icon and a `plugin-host.json`
describing it: [`tooling/plugin-hosts.mjs`](tooling/plugin-hosts.mjs) finds those apps,
and `tooling/package-plugin.mjs`, `smoke-plugin.mjs` and `plugin-config.mjs` take the
host as an argument.

| Path | Contents |
| --- | --- |
| `packages/shared` (`@mobile-dev/shared`) | Protocol types and pure logic used by the server and every UI host. |
| `packages/core` (`@mobile-dev/core`) | The MCP server, device runtimes and tool handlers. A host adds to it with `ServerFeature`s passed to `runStdioServer`. |
| `packages/ui` (`@mobile-dev/ui`) | Host-independent React views, panel controllers, theme and UI telemetry. Views reach the host only through `HostBridge`. |
| `packages/mcp-app` (`@mobile-dev/mcp-app`) | The MCP Apps panel every MCP Apps host loads. Host differences follow advertised capabilities; a host adds chrome through `startMcpApp`. |
| `packages/native` | Native helper sources; `packages/native/vendor` holds their verified prebuilt binaries. |
| `packages/runtimes` | Pinned Node runtimes bundled into the server (agent-device, serve-emu). |
| `packages/skills` | Agent skills for the shared tools; each host's package step includes the ones its host supports. |
| `apps/codex-plugin` | Codex: manifest, launcher, assets, and its own server (`server/`, the self-updater) and panel (`ui/`, the update banner). |
| `apps/claude` | Claude: the Claude Desktop extension (`manifest.json`, MCPB) and the Claude Code plugin (`.claude-plugin/plugin.json`). Both run Claude's server (`server/`): the shared server with the panel, which Claude Code shows in a browser, and agent-device's commands, with its skill in `skills/` and the shared agent-device skill. The packages leave out the panel's native parts and download them on first use. |
| `apps/cursor` | Cursor: the Cursor plugin manifest (`.cursor-plugin/plugin.json`). It runs the shared server and panel unchanged. |
| `apps/opencode` | OpenCode Desktop: packages the shared runtime with a server adapter and a GUI extension for the Browser pane. See [local setup](apps/opencode/README.md). |
| `apps/mac` | The Mac app: a SwiftUI shell (`Sources/`), the page it hosts (`web/`) and its server (`server/`). |
| `packages/test-support` | Fixtures shared by tests across packages and apps. |
| `tooling` | Shared build, native, release and device smoke-test scripts. Run them from the repository root. |

Each app's `tooling/` holds that host's packaging and smoke tests.

Tests live beside the code they cover, in each package's or app's `test/` folder;
`tooling/test` covers the release and build scripts. Fixtures several packages share
are in `packages/test-support`. `npm test` runs them all from the repository root,
which test paths such as `packages/ui/src/...` are relative to.

Import across packages with the workspace name and an explicit extension, for example
`@mobile-dev/shared/logs.ts`. `packages/ui` never imports from `packages/mcp-app` or an
app. Chrome every MCP Apps host shares belongs in `packages/mcp-app`; chrome for one
host, such as the Mac sidebar or Codex's update banner, belongs in that host's app.

`npm run build` writes the host-neutral runtime to `dist/`: the shared server, its
services and natives, and the MCP Apps panel. Each host's package step copies that
runtime and builds the host's own pieces into the copy: Codex its server and panel,
the Mac app its server and page. No host packages through another, and the shared
build knows no host. The release version comes
from the root `package.json`; each package step writes it into its host's manifest.
The published `release/latest` layout is unchanged.

## Mac app

The Mac app runs the same server and shared UI as the Codex plugin. A SwiftUI
window provides the native sidebar (tools and visible device platforms); a web
view renders `apps/mac/web`, the shared views without the Codex toolbar.

The app starts the bundled server over stdio exactly as Codex does and relays
JSON-RPC lines between it and the page. Before the page connects, the app reads
`ui://mobile-dev/mac.html` from the server, so the page gets the server's telemetry
metadata. The page implements `HostBridge` (`packages/ui/src/host-bridge.ts`) with
an MCP client and offers no chat capabilities, so chat-only actions stay hidden.

```sh
npm run build        # shared runtime in dist/
npm run build:mac    # release/mac/Mobile Dev.app, signed ad hoc
npm run test:mac     # launches the app, waits for the page to connect and draw, quits
open "release/mac/Mobile Dev.app"
```

`build:mac` copies the runtime from `dist/`, builds the Mac server and page into it, and
adds the Node executable running the build
(pass `--node <path>` for another self-contained build) into the app. Distribution
still needs a Developer ID signature, hardened-runtime entitlements for Node, and
notarization. `test:mac` uses the app's `MOBILE_DEV_SMOKE_SNAPSHOT` hook to save a
page snapshot because it cannot rely on Screen Recording permission; pass a path to
keep it. Restart the server from **View › Restart Server** (⇧⌘R).

## Development requirements

- For Apple helpers and release builds, an Apple Silicon Mac with Xcode 27, Swift 6.4 or later selected as the active developer tools, and an installed iOS simulator runtime. Windows development builds use the checked-in Android collectors.
- Node.js 22.19 or later, npm, Git, and network access to fetch pinned dependencies.
- For the iOS native helpers, Rust and Cargo. The release workflow uses Rust 1.98.1.
- CMake, Ninja, pkg-config, OpenSSL 3, Autoconf, Automake, and Libtool for rebuilding native helpers. With Homebrew, install them using:

  ```sh
  brew install cmake ninja pkgconf openssl@3 autoconf automake libtool
  ```

- An installed Android NDK for rebuilding Android collectors. The release workflow
  uses NDK 27.2.12479018. Set `ANDROID_NDK_HOME` to its installation directory.
- Android SDK platform-tools and emulator to run Android
  features, plus an AVD or an authorized physical device.

The physical iOS log build expects OpenSSL at `/opt/homebrew/opt/openssl@3`.
Set `MOBILE_DEV_OPENSSL_PREFIX` if it is installed elsewhere.

## Build and package

New commits and pull request titles must use
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), for example
`feat(devices): add simulator controls` or `fix(logs): handle disconnects`.
Supported types are `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`,
`refactor`, `revert`, `style`, and `test`; scopes are optional, and `!` marks a
breaking change. `npm ci` installs a Husky `commit-msg` hook that runs commitlint.
CI checks commits added by pull requests and pushes to `main`, plus pull request
titles for squash merges. Git-generated merge messages are exempt. Existing
history does not need rewriting. Make the `commitlint` check required in the
repository's branch rules to block merging a failed check.

For a local Windows build, install the Android SDK platform-tools and emulator. Set
`ANDROID_HOME` if the SDK is outside `%LOCALAPPDATA%\Android\Sdk`. In PowerShell, run
the following from the repository root.

```powershell
npm ci
npm run vendor:agent-device
npm run vendor:serve-emu
npm run build
npm run package
$env:MOBILE_DEV_TELEMETRY = 'off'
npm run test:package
```

This produces a local marketplace under `release/marketplace` and
`release/mobile-dev-<version>-windows.zip`. To test installation with the Codex CLI,
run `npm run test:codex-plugin`.

For the full macOS build, prepare the JavaScript runtimes and native helpers from
the repository root.

```sh
npm ci
npm run vendor:baguette
npm run vendor:resource-saving
npm run vendor:agent-device
npm run vendor:serve-emu
npm run rebuild:ios-fps
npm run rebuild:ios-mirror
npm run rebuild:ios-logs
npm run rebuild:android-fps
npm run rebuild:android-cpu
npm run build
npm test
npm run package
npm run test:package
npm run test:codex-plugin
npm run check:mcp-budget
```

The full macOS build requires native rebuilds on a fresh checkout. Repeat the affected rebuild when
changing native code or shared native telemetry; the build validates source and
binary hashes. For UI or server edits with unchanged native sources, run the build,
relevant checks, and packaging steps again.

`vendor:baguette` downloads the pinned official release and checks its SHA-256. It excludes the unused `Models3D` assets from the resource bundle and rebuilds the same v0.2.1 source with Swift 6.4 or later because the official binary crashes in Swift task allocation on macOS 27. Preparing Baguette requires Xcode 27, Git, and network access to fetch its pinned source and Swift dependencies. `rebuild:baguette` repeats the source build. `packages/native/vendor/baguette/release.json` records the source commit, compiler version, and rebuilt binary SHA-256.

`vendor:agent-device` installs the exact npm packages in `packages/runtimes/agent-device/package-lock.json` with package scripts disabled. `build` copies this full runtime into `dist/agent-device`, records its integrity and lockfile hash in `release.json`, and copies the commands the plugin servers serve, `packages/runtimes/agent-device/tools.json`. After changing the pin, run `npm run catalog:agent-device` to rewrite that catalog and the agent-device skill's workflow guide (`packages/skills/agent-device/references/workflow.md`, the runtime's `help workflow`); unit tests check both against the pinned runtime, and the weekly dependency update rewrites them. The installed plugin needs no npm install or runtime download. Xcode compiles the shipped Apple runner source on its first use.

agent-device is pinned by hand at the version `@e2e-dev/mobile` installs in `packages/runtimes/e2e` (0.21.37 now). The bundled e2e runner and Mobile Dev's own client share one agent-device state directory, so a newer runner daemon makes the older client refuse with "Daemon … is newer than this client". `agent-device-runtime-match.test.ts` fails when the two drift; the weekly dependency updater reports agent-device updates but does not apply them. Versions from 0.21.34 carry [upstream #3995](https://github.com/callstack/agent-device/pull/3995), which rejected iOS input when an obsolete Xcode selection link pointed at a deleted installation; check that case when raising the pin.

`build` also bundles JavaScript and CSS with esbuild and includes Baguette in macOS builds under `dist/baguette`. It does not run TypeScript, lint, Biome, visual checks, or React Doctor.

`package` copies built files into `release/marketplace/plugins/mobile-dev` and creates the ZIP. It includes agent-device's runtime `node_modules`, licenses, and Apple runner source. The Codex compatibility manifest lives at `apps/codex-plugin/.codex-plugin/plugin.json` and declares `.mcp.json`. The MCP entry runs `./scripts/launch-mcp` from the plugin directory. Unix uses the executable shell script and Windows resolves its `.cmd` sibling. Both launch the Node runtime in the Codex cache under the user profile. The manifest forwards the profile, Android SDK and telemetry settings. For a development build, `npm start` runs the built server with the Node executable on PATH. The `build-codex-native-plugins` skill in `.agents/skills` helps agents working on this repository and is not shipped.

`test` checks MCP contracts, frame reads, input validation, and capture cleanup against a local fixture, plus runtime selection and argument forwarding with Node absent from PATH or another Node present. `test:package` copies the release package into a temporary directory and uses its actual MCP launch configuration with a system-only PATH. The test creates an isolated Codex cache using the Node executable running the test. It checks sidebar and chat entrypoints, resources, telemetry attribution or opt-out, and the bundled device runtime. On an Apple Silicon Mac with Xcode, it also loads the iOS native addon, starts Baguette, lists simulators and verifies shutdown.

`test:codex-plugin` requires the Codex CLI (`codex` on PATH or `CODEX_CLI_PATH`). It installs the package into a temporary Codex profile, asks Codex to resolve the installed MCP configuration, then starts that exact command and working directory with no Node on MCP PATH. It checks the sidebar resource and telemetry opt-out without changing the user's plugins or devices. Pass an extracted ZIP directory to test the shipped artifact. The compatibility manifest uses `cwd: "."`; `${PLUGIN_ROOT}` is not expanded in this format and would become a nonexistent subdirectory of the installed cache.

`npm run test:reconnect -- <UDID>` tests an already booted simulator with a copied package. It terminates only that test package's own Baguette process and checks that the same stream resumes with a new bundled process. It never boots a simulator, repairs input, or sends gestures.

The host installs a cache copy. After changing source, rebuild and package, then run `codex plugin add mobile-dev@mobile-dev-local` to update it. Reopen Mobile Dev from a new chat to load the new copy.

`npm run test:ios-mirror-sharing -- <hardware UDID>` opens independent MCP processes for the same iPhone, pauses one reader, closes one panel, and joins another. It verifies frame fan-out and recovery without sending input. It excludes the iframe bridge and browser rendering. Close Device Hub’s mirror before running it.

## Host regression and visual tests

Pull requests run Android, launcher and package checks on Windows. Linux CI runs the unit suite, the Codex and Claude host regressions and the Codex visual suite. See the [CI workflow](.github/workflows/ci.yml). The
`mac` regression project runs locally until that target ships. The host jobs need no Mac, simulator or host app. `build:hosts` builds
each target's real server and page without the native helpers, and Playwright drives
them in [`tooling/hosts`](tooling/hosts):

- Codex and Claude load their panel in a stand-in MCP Apps host. It advertises
  each host's capabilities and style tokens from [`profiles.ts`](tooling/hosts/profiles.ts)
  and answers the panel through the real server over stdio. Update a profile when a
  host changes what it advertises.
- The Mac app's page loads the way its `PageLoader` does, with a stand-in for the
  WebKit relay.
- Each target's package limits: Codex's server against [Codex's tool limits](docs/architecture.md#runtime),
  the same measurement `npm run check:mcp-budget` makes for a packaged plugin, and every
  runtime file of a host with `maxFileBytes` in its `plugin-host.json`, such as Claude's
  5 MiB, against that limit.

```sh
npm run build:hosts            # or: npm run build:hosts -- codex
npm run test:hosts             # regression checks, any OS
npm run test:visual:docker     # screenshots in the CI image (needs Docker)
npm run test:visual:docker -- --update-snapshots
```

Visual baselines live in `tooling/hosts/screenshots` and are rendered in the pinned
Playwright Linux image, so take and update them through `test:visual:docker` rather
than on macOS. After an intended UI change, update them and review the image diff
in the pull request. When screenshots change, CI comments on the pull request with
main's image, the pull request's and their diff, and a link to compare them with
GitHub's swipe and onion skin views (the images live on the `visual-diffs` branch).
It also uploads the Playwright report, which has a before/after slider: open it
with `gh run download <run> -n visual-regression` and `npx playwright show-report
visual-regression/playwright-report`. Keep the image tag in `ci.yml` in step with
`@playwright/test`.

## Weekly dependency updates

[`dependency-updates.yml`](.github/workflows/dependency-updates.yml) runs every Monday
(again on Tuesday if Monday's run did not succeed, or from the Actions tab) on the
release build's Mac runner and keeps one pull request, `deps/weekly`, current.
[`weekly-dependency-update.mjs`](tooling/weekly-dependency-update.mjs) drives it:

1. It takes the lanes in [`dependency-lanes.mjs`](tooling/dependency-lanes.mjs) one
   at a time: npm packages, both device runtimes and pinned GitHub Actions;
   sentry-native; Baguette; the iOS log reader's libimobiledevice sources; the iPhone
   mirror's Rust crates. For each,
   [`update-dependencies.mjs`](tooling/update-dependencies.mjs) `--only <lane>`
   applies every compatible update (the same major version, or the same minor for
   0.x), and the lane is installed or its native helpers rebuilt. Breaking versions,
   the serve-emu fork, scrcpy, Perfetto and unreleased Git pins are listed in the pull
   request for a person to update.
2. If installing or building a lane fails and the `ANTHROPIC_API_KEY` secret is set,
   Claude Code gets the log and fixes the code or Baguette's patches (or reverts one
   update it cannot make work) in a separate `fix(deps)` commit. A lane that still
   fails is reset and left out, so it does not hold back the others.
3. [`dependency-checks.mjs`](tooling/dependency-checks.mjs) runs the unit tests,
   build, package, the packaged server, a simulator stream with a Baguette restart
   and the Codex regression tests on the lanes that remain. Claude fixes failed
   checks the same way, and they run again.
4. The pull request lists each lane's result, what changed, what was left out and
   why, and the check results. CI adds the Linux unit tests, Codex regression tests
   and the visual comparison with main. A run that cannot open a pull request (every
   lane left out, or a crash) opens or comments on a "Weekly dependency update
   failed" issue, which the next good run closes.

Run `node tooling/update-dependencies.mjs` to see available updates without changing
anything. Without a `DEPENDENCY_UPDATES_TOKEN` secret (a token with `contents`,
`pull-requests` and `workflows` write access), action pins are only reported, because
the workflow token cannot edit workflow files. Physical-iPhone features need a
device: try mirroring and logs on one before merging when their pins changed.

## Native iOS test app

The repo includes a small [SwiftUI test app](examples/ios-test-app/README.md) for
repeatable checks of simulator input, accessibility, navigation, scrolling, native
logs, and CPU/memory monitoring. Open its Xcode project or use its build-and-run
script with a booted simulator UDID. It needs no external app dependencies and is
not included in the plugin package.

## Install from the GitHub marketplace

Most users should install Mobile Dev from the
[Codex plugin directory](README.md#install). To install the prebuilt plugin from
this repository's release marketplace instead:

```sh
codex plugin marketplace add https://github.com/callstackincubator/mobile-dev.git --ref release/latest
codex plugin add mobile-dev@mobile-dev
```

Open a new chat after installing. The package includes the built plugin and
bundled runtimes; no plugin build or `npm install` is needed.

Mobile Dev shows a banner when a newer release is ready to install. Click
**Update**, then fully quit and reopen Codex after it finishes.

You can also update an existing installation from the terminal:

```sh
codex plugin marketplace upgrade mobile-dev
```

Fully quit and reopen Codex after updating.

## Install the local build

### Codex

From this project directory, after packaging:

```sh
codex plugin marketplace add ./release/marketplace
codex plugin add mobile-dev@mobile-dev-local
```

Open a new chat after installing, then open Mobile Dev from the sidebar.

`npm run package` writes the local ZIP to `release/mobile-dev-<version>-windows.zip` on Windows and `release/mobile-dev-<version>-darwin-arm64.zip` on Apple Silicon Macs. Install through the local marketplace above. The New Plugin archive dialog uploads to the workspace plugin service; it is a separate install route. This package has not gone through public directory review or publication.

### Claude Desktop local development

Complete the first-time runtime and native-helper setup under [Build and package](#build-and-package),
then run from this checkout with Node.js 22.19 or later:

```sh
npm run build
npm run package:claude
npm run claude:config
```

1. Open Claude Desktop **Settings > Developer > Edit Config**. On macOS, this is
   `~/Library/Application Support/Claude/claude_desktop_config.json`.
2. Merge the `mobile-dev` entry from `.local-dev/claude-desktop-config.json` into
   the existing `mcpServers` object, preserving other servers and settings. The
   snippet runs Claude's packaged server in `release/claude-plugin/mobile-dev` with
   the Node executable running the generator.
3. Fully quit and reopen Claude, start a new conversation, and ask, for example,
   **“List my iOS simulators with Mobile Dev.”** Approve the connector when prompted.

After UI or server edits, run `npm run build` and `npm run package:claude`, then
fully restart Claude. Regenerate the config if the checkout or Node path changes. For connection failures, check
**Settings > Developer** for the server status and logs.

To create and check a bundle for manual installation instead:

```sh
npm run package:claude
npm run test:claude
```

This writes `release/mobile-dev-<version>-claude-desktop-darwin-arm64.mcpb`, the
Claude plugin folder `release/claude-plugin/mobile-dev` with its ZIP, and a local
`mobile-dev-local` marketplace in `release/claude-plugin`. Both packages run
Claude's server (`apps/claude/server`), with the panel and agent-device's commands as
`device_*` tools, the skill in `apps/claude/skills` and the shared agent-device skill.
Packaging fails if a file exceeds the Claude plugin directory's 5 MiB limit, so the
packages use `"panelRuntime": "download"` in `apps/claude/plugin-host.json`. The archive
includes the native panel parts and the Testing Studio runner
(`DOWNLOADED_RUNTIME_PARTS` in `tooling/host-runtime.mjs`).
Packaging packs those parts from `dist/` into
`release/mobile-dev-<version>-panel-runtime-darwin-arm64.tar.gz` and pins it in
`dist/panel-runtime.json` with its size and SHA-256. A local build pins the archive by
its `file:` URL; `--release` pins it on the GitHub release `v<version>`, which the
release workflow creates with every `release/mobile-dev-<version>-*` file, this archive
included. On first use of a component in the archive, the server downloads it, checks its size
and checksum, refuses entries outside the parts and links, and extracts it into
`${CLAUDE_PLUGIN_DATA}/panel-runtime/<version>-<checksum>` (or
`~/Library/Caches/mobile-dev/panel-runtime` without it). The folder appears only once
complete, so other sessions reuse it; a new version keeps the newest other one for
servers still running it and removes older ones (`packages/core/src/panel-runtime.ts`).
`npm run test:claude` checks the pin against the archive and starts the copied
plugin's panel from a local copy of it, before any release exists. The plugin folder uses `apps/claude/.claude-plugin/plugin.json`, which
starts `dist/server.mjs` through `scripts/launch-node.sh`. Claude opened from the Dock
starts plugins without the shell's `PATH`, so the launcher also looks for Node.js 22.19
or later where Homebrew, nvm, fnm, Nix, Volta, mise and asdf install it, and a
`SessionStart` hook (`hooks/hooks.json`) runs it with `--check` to tell the user and
Claude when none is found. The folder ships `apps/claude/README.md`, which the Claude
plugin directory lists, instead of the repository's README. It leaves out the Codex
manifest, `.mcp.json`, Codex's launcher, Codex skill metadata (`agents/openai.yaml`)
and npm's `.bin` symlinks, which plugin directories reject. Check it with
`claude plugin validate ./release/claude-plugin`, load it with
`claude --plugin-dir ./release/claude-plugin/mobile-dev`, or install it with
`claude plugin marketplace add ./release/claude-plugin` and
`claude plugin install mobile-dev@mobile-dev-local`.
Follow the [installation steps](README.md#claude-code-and-claude-desktop).
Remove the `mobile-dev` development entry before installing the bundle to avoid
duplicate servers. Rebuild, repackage, and reinstall to update a bundled copy.

Local builds retain the `development` telemetry environment. Public releases use
`npm run build:release` and `npm run package:claude -- --release`.

### Claude Code local development

Claude's server shows Mobile Dev in a browser beside the chat; in the Claude desktop
app's Code tab that is its built-in browser pane. The terminal advertises no MCP Apps
support, but the Code tab does (Claude Code runs there with `CLAUDE_CODE_MCP_APPS_HOST=1`)
and would render the panel inline. So Claude's server passes `createPanel({ placement: "browser" })`,
whose opening tools carry no `ui.resourceUri` for a host to render and name their page under
`mobile-dev/panel` instead, and `browserPanel({ always: true })`, which links the page for
every host. Opening a recording in the workspace is left out there; recordings stay chat
cards. Build, then load the Claude plugin folder from this checkout:

```sh
npm run build
npm run package:claude
claude --plugin-dir ./release/claude-plugin/mobile-dev
```

Ask **“Open Mobile Dev.”** The agent opens the returned loopback link in its
browser. The server cannot choose how the host shows that browser: the result asks
the agent to open the page in the foreground, but the host may still show it as a
card in the chat with an **Open** button. Rebuild, repackage and restart the
session after code changes.

### Browser panels and Synara

The shared `dist/server.mjs` can serve Mobile Dev in a browser beside the chat.
Configure Synara's selected provider to launch this server over stdio, using
Node.js 22.19 or later. For local development, `npm run build` and
`npm run claude:config` generate a standard MCP JSON entry in
`.local-dev/claude-desktop-config.json` with absolute command and argument paths.
Use those paths in the selected provider's MCP configuration, then start a fresh
Synara provider session. The Claude Code and Cursor packages include this same
server and `dist/browser-panel.html`. The native Codex plugin runs its own entry;
use the shared server entry for a Synara browser panel.

Ask the agent to open Mobile Dev. When the MCP client advertises no MCP Apps
support, the opening tool returns a loopback URL. The agent opens it with
Synara's `browser_open`, in that task's shared browser. The browser MCP client
joins the agent's server process, so both use the same devices and sessions.
Keep only one Mobile Dev MCP registration in that provider to avoid duplicate
tool catalogs. Rebuild and restart the provider session after code changes.

Each tab gets its own HTTP MCP session and request routing. Tool and resource
responses use standard per-request SSE, including associated server requests;
there is no idle GET stream. The SDK's JSON response mode retains completed
streams in the installed version and cannot deliver those server requests.
Reloading or leaving the page sends a session DELETE that can finish during
navigation. Abandoned sessions expire after five idle minutes; ongoing requests
prevent expiry. The
page pings every 30 seconds, including when there is no device to poll. A stopped
chat server shows a message asking the user to reopen Mobile Dev. An expired
browser connection asks them to reload the page. URLs belong to that running
server and are unusable after it exits. A failed browser request alone cannot
prove that the chat server stopped, so the message says it disconnected.

Browser panels advertise tools, resources, web links and model context. The page
sends each `ui/update-model-context` to its own session's `context` endpoint, which
replaces that tab's text and images (up to 16 MiB) and drops them when the tab's
session closes. The agent reads them with `mobile_read_panel_context`, most recent
tab first, so it sees the user's devices and the logs, screenshots and notes they
add to chat. The opening tool's result points the agent there. Chat messages stay
hidden until the host provides a supported bridge. MCP request/response
traffic is bidirectional, but sampling requests an LLM completion rather than
appending a user message to the current conversation. Sampling is also
[deprecated in MCP 2026-07-28](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/client/sampling.mdx).

Synara's [Agent Gateway](https://www.trysynara.com/docs/workflows/agent-gateway)
has `synara_send_message`, but its credentials and authority belong to provider
sessions and turns. They are not a browser integration contract. Its
[External MCP](https://www.trysynara.com/docs/workflows/external-mcp) integration
exposes a restricted task interface rather than the internal gateway's current
chat operations. The reviewed Synara source
([`e5ae7d4`](https://github.com/galonge/codesynara/tree/e5ae7d4a0e3e0f8b26ee926f2f9535f8c1aa7d42))
isolates ordinary browser pages and exposes no page-facing chat API.

The host integration needed for chat actions is a thread-scoped MCP Apps bridge:
handle `ui/message` by queuing a message on the owning conversation, and handle
`ui/update-model-context` by replacing that panel's context for the next prompt.
The host should bind access to the panel, page origin and owning thread, keep its
credentials outside the page, acknowledge delivery and clean up on navigation.
Once that host capability exists, the shared UI's existing message and model
context actions can use it. A server-side action queue could feed an agent that
is actively waiting in a tool call, but would not start a new idle chat turn.

`npm run build:hosts` builds the browser page alongside the shared server. The
`browser` Playwright project checks opening, reloading, sibling tabs, shutdown
and invalid panel links against that real server. Run it in the Linux host-test
environment described in [Host regression and visual tests](#host-regression-and-visual-tests).

### Cursor local development

Complete the first-time runtime and native-helper setup under [Build and package](#build-and-package),
then run from this checkout with Node.js 22.19 or later:

```sh
npm run build
npm run cursor:config
```

1. Merge the `mobile-dev` entry from `.local-dev/cursor-mcp.json` into the
   `mcpServers` object in `~/.cursor/mcp.json`, preserving other servers. Use the
   global file rather than a project's `.cursor/mcp.json`: the snippet uses absolute
   paths to this checkout and the Node executable running the generator.
2. Reload Cursor, check that `mobile-dev` is enabled in the MCP section of Cursor Settings, and
   ask **“Open Mobile Dev”** in a new agent chat. The panel shows **Expand** only when the host advertises `fullscreen` in
   `availableDisplayModes`. Cursor documents no MCP Apps display modes, and its Agent window
   has not advertised one, so the panel keeps the iframe size the host gives it there.

After UI or server edits, run `npm run build` and reload Cursor. Regenerate the
config if the checkout or Node path changes.

To create and check a plugin folder for manual installation instead:

```sh
npm run package:cursor
npm run test:cursor
```

This writes the Cursor plugin folder `release/cursor-plugin/mobile-dev` from the shared
runtime. It uses `apps/cursor/.cursor-plugin/plugin.json`, which starts
`${CURSOR_PLUGIN_ROOT}/dist/server.mjs` with Node.js from `PATH`, and leaves out the
Codex manifest, `.mcp.json`, launcher and updater.
Follow the [manual installation steps](README.md#cursor-manual-installation).
Remove the `mobile-dev` development entry before installing the plugin to avoid
duplicate servers. Public releases use `npm run build:release` and
`npm run package:cursor -- --release`.

### T3 Code local development

T3 Code runs the Claude Code and Codex plugins that its providers have installed.
To test a local build in T3 Code, package both plugins and install them:

```sh
npm run build
npm run package
npm run package:claude
codex plugin marketplace add ./release/marketplace
codex plugin add mobile-dev@mobile-dev-local
claude plugin marketplace add ./release/claude-plugin
claude plugin install mobile-dev@mobile-dev-local
```

Set `MOBILE_DEV_PANEL=browser` on T3 Code's Codex instance, as the
[installation steps](README.md#t3-code) describe. The Codex manifest forwards that
variable to the server, which then serves the panel as a browser page like Claude's
server does: `mobile_open_simulator` has no `ui.resourceUri`, so T3 Code renders no
inline app, and its result carries the `browserPanel` link that the agent opens with
`preview_open`. The shared server in `dist/server.mjs` reads the variable too. An
unknown value logs a warning to the server's stderr and keeps the default placement.
`npm run test:package` checks both placements of the packaged Codex server. After you
reinstall a plugin, start a new thread so that T3 Code starts the new copy.

## Live React UI development

In Codex, run `npm run dev` after installing the plugin. It watches the UI sources and
rebuilds a self-contained HTML bundle. Open panels read updates through MCP,
then reload and reconnect their streams. Edits reset UI state.

Codex denies browser access to localhost, including trusted HTTPS. Live reload
uses the existing MCP connection and needs no dev server or certificates.
`npm run dev` reuses a watcher already running from this repo.

Restart Codex after installing a new plugin version, then reopen Mobile Dev.
UI and CSS edits reload without another restart. MCP server changes still need
a rebuild and a server restart.

Run `npm run dev:off` and reopen the panel to use the release bundle. A stopped
watcher also makes newly opened panels use that bundle. Build errors keep the
last working UI. Set `MOBILE_DEV_PLUGIN_ROOT` for a nonstandard plugin install.

## UI conventions

The panel uses React and shadcn/ui with preset `b0`, Nova controls, neutral colors, Inter, and Lucide icons. The build bundles the SVGs and font files into the HTML; the panel needs no external asset requests. Use the preset components in `packages/ui/src/components/ui` for controls, forms, notices, and empty states. Compose the views with Tailwind utilities. `packages/ui/src/style.css` only covers device frames, Codex layout, and base rules; preset tokens live in `packages/ui/src/theme.css`. The log list uses the [Legend List React DOM entrypoint](https://www.legendapp.com/open-source/list/v3/react/getting-started/).

Panels, toolbars, settings areas, and footers use transparent backgrounds so they blend with the host. Add a panel background only when the user asks to highlight that area.

## Observability and releases

Review [Sentry observability](docs/telemetry.md) when changing instrumented paths.
Preserve measurement boundaries and privacy rules, and use the existing telemetry
helpers. Local builds use the `development` environment; public packages require
`npm run build:release` and `npm run package:release`. Keep credentials, source maps,
and native symbols outside the package.

Bump the version in the root `package.json` for product changes and keep both root
versions in `package-lock.json` and `packages/shared/src/version.ts` in sync. Host
manifests carry no version; each package step writes it.
See [GitHub releases](docs/releases.md) for tagging, CI packaging, symbol uploads,
and marketplace publishing.

## Reference documentation

- [Architecture](docs/architecture.md): backend ownership, streaming, app discovery,
  annotations, and native device requests.
- [Using devices](docs/devices.md), [app logs](docs/logs.md), and
  [performance](docs/performance.md): detailed behavior and platform limitations.
- [MCP tools](docs/mcp-tools.md): tool catalog, including agent-device's `device_*` tools.
- [Agent workflow cases](docs/agent-workflow.md): manual checks in fresh chats.
- [Stream profiling](docs/stream-profiling.md): performance findings and historical measurements.
