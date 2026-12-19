# Mobile Dev for OpenCode Desktop

The plugin targets OpenCode Desktop 2.4.2 with its built-in **Browser**
extension enabled and requires Node.js 22.19 or later.

## Install the prebuilt plugin

Once a stable Mobile Dev release includes this plugin, install it on Apple
Silicon macOS:

```sh
opencode plugin add github:callstackincubator/mobile-dev#release/opencode
```

OpenCode adds the package to your global config and follows the release branch.
It checks for updates on startup and every 24 hours. To check or update sooner:

```sh
opencode plugin check
opencode plugin update github:callstackincubator/mobile-dev#release/opencode
```

If Desktop cannot find Node on its PATH, replace the installed string entry in
your global `opencode.json(c)` with an object using the same `package` value and
an absolute `options.node` path, as in the local example below. Use only one
Mobile Dev plugin entry. Remove it with `opencode plugin remove` and the same
package specifier.

The prebuilt package includes the device and Testing Studio runtimes. It
verifies and unpacks them into the user cache on first load. OpenCode updates
the plugin and its pinned runtime together. If Mobile Dev was open during
an update, use `/mobile-dev` to reconnect the panel.

## Build and install locally

Build on Apple Silicon macOS for iOS and Android, or use the repository's
Windows build for Android.

1. Follow the [shared runtime build instructions](../../CONTRIBUTING.md#build-and-package)
   through `npm run build`.
2. Run `npm run package:opencode`.
3. Add the packaged directory to the global `~/.config/opencode/opencode.jsonc`.
   Use an absolute Node.js 22.19+ path if Desktop cannot find Node on its PATH.
   Preserve any existing entries in `plugins`.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/mobile-dev/release/opencode/mobile-dev",
      "options": { "node": "/absolute/path/to/node" }
    }
  ]
}
```

In a chat on Desktop's local server, use **Open Mobile Dev** from the command
palette, `/mobile-dev`, or **Mobile Dev** in the side-pane menu. The agent can
open the panel from a tool call in the active chat. For local builds, build and
package again to update; remove the entry to uninstall.

## Integration and parity plan

| Area | OpenCode Desktop |
| --- | --- |
| Devices, inspection, app control, logs, storage, App Flow, App Intelligence, Testing Studio | Host the shared Mobile Dev workspace in the session's Browser pane and reuse the shared MCP catalog and device runtime. |
| Performance, comparisons, TraceSift | Open the existing interactive views beside the chat. Reuse the completed tool result so opening or reloading a card never repeats a profile analysis. |
| Chat handoff | Scope the runtime and panel context to the OpenCode session. The agent reads selected devices, screenshots, logs and annotations with `mobile_read_panel_context`. Explicit text actions such as **Ask**, **Investigate**, and **Send to chat** submit to that session. |
| Host-specific UX | OpenCode's GUI API does not provide MCP Apps in the tool timeline or Codex's composer attachment API. Cards live in the Browser pane and attachments remain available to the agent through panel context. |

After packaging, run `npm run test:opencode` against an installed OpenCode CLI
to check startup, skills, separate sessions, and panel loading with Chromium.
Run `npm run build:hosts -- claude` and
`npx playwright test -c tooling/hosts --project browser` to exercise the shared
browser bridge, result cards, and chat actions.
For hardware coverage, test discovery and live input on each supported device
kind, then exercise logs, storage, Testing Studio, and profile capture on a
development app.

Release builds use `npm run build:release` and
`npm run package:opencode -- --release`. The release workflow publishes the
versioned ZIP, then advances `release/opencode` for stable tags. The smoke test
can also load the extracted ZIP directory or a Git package via
`npm run test:opencode -- --git <specifier>`.
