# MCP tool reference

[Back to README](../README.md) · [Contributing](../CONTRIBUTING.md)

| Tool | Action |
| --- | --- |
| `mobile_open_simulator` | Open the native panel, optionally targeting a platform, device kind, or discovered device ID |
| `mobile_open_workspace` | Open fullscreen with the same optional device targeting |
| `mobile_open_app_intel` | Open App Intelligence, optionally focused on an exact screen ID from `mobile_app_intel` |
| `mobile_list_simulators` | Start the bundled backend if needed and list devices |
| `mobile_choose_devices` | Ask the user to choose task targets in the host's native form; listed only for hosts with one (Codex, Claude Code) |
| `mobile_list_ios_devices` | Discover physical iPhones and iPads with USB/Wi-Fi, pairing state, UDID, and CoreDevice ID |
| `mobile_start_baguette` | Retry or reconnect the bundled backend |
| `mobile_boot_simulator` | Boot one listed device |
| `mobile_shutdown_simulator` | Shut down one listed device |
| `mobile_describe_ui` | Read a booted device's accessibility tree for panel annotations, app-only |
| `mobile_repair_input` | Reclaim input from Device Hub, closing running apps |
| `mobile_stream_session` | Create a panel stream, app-only |
| `mobile_ios_mirror_input` | Send physical iOS panel touches for the current video generation, app-only |
| `mobile_stream_input` | Send a batch of panel input, app-only |
| `mobile_stream_reset` | Recover one iOS panel's MJPEG capture, app-only |
| `mobile_stream_close` | Close a panel stream, app-only |
| `mobile_generate_app_intel` | Generate or replace a React Native project's static screen and dependency graph |
| `mobile_app_intel` | Search the saved graph or query a screen/file's incoming or outgoing relationships |
| `mobile_pick_app_intel_project` | Choose a project with the host folder picker, app-only |
| `mobile_select_app_intel_project` | Switch to a remembered project, app-only |
| `mobile_app_intel_snapshot` | Read the selected project's graph for the visualization, app-only |
| `mobile_app_intel_status` | Read generation progress and saved-snapshot status, app-only |
| `mobile_clear_app_intel` | Delete the selected project's saved graph, app-only |
| `mobile_cancel_app_intel` | Cancel generation before its atomic save, app-only |
| `mobile_log_sources` | List connected Android devices and local Metro targets |
| `mobile_logs_session` | Start native and/or Metro log readers |
| `mobile_read_logs` | Read a log batch and source status |
| `mobile_logs_keep_alive` | Keep background collection alive without sending logs (app only) |
| `mobile_logs_close` | Stop a session's log readers |
| `mobile_performance_sources` | Read running apps and foreground identity on the selected iOS or Android device |
| `mobile_cpu_session` | Connect a native process and thread CPU plus memory monitor |
| `mobile_read_cpu` | Read live CPU and memory samples and connection status |
| `mobile_cpu_close` | Stop one CPU and memory monitor while leaving its app running |
| `mobile_record_performance` | Start a timed CPU and memory recording that saves automatically |
| `mobile_read_performance_recording` | Read original samples and a selected interval's summary |
| `mobile_render_performance_recording` | Show an interactive chart card in chat |
| `mobile_compare_performance_recordings` | Overlay 2–6 completed runs in an interactive comparison card |
| `mobile_open_performance_recording` | Open a saved run and selection in the workspace |
| `mobile_finish_performance_recording` | Stop and save a recording early |
| `mobile_list_performance_recordings` | Find recent saved and active runs |
| `mobile_display_fps_session` | Start device-wide Display FPS on Android 12+ or physical iOS 17.4+ |
| `mobile_read_display_fps` | Read FPS intervals and connection status |
| `mobile_read_performance_frames` | Read Android jank/pacing statistics and page through exact display frames |
| `mobile_display_fps_close` | Stop FPS collection and release the tracing connection |
| `mobile_appflow_start` | Start a non-blocking structure build or screen sweep; Adaptive (the default) tries Runtime → Deep Link → verified replay without AI, while `ai` continues unresolved screens with interactive exploration. Legacy Fast, Auto and Thorough modes remain accepted. |
| `mobile_appflow_status` | Read current or persisted App Flow status |
| `mobile_appflow_result` | Read the current or persisted screen graph |
| `mobile_appflow_events` | Poll buffered progress and manual-recording events past a sequence cursor (app only) |
| `mobile_appflow_pause` | Pause a running sweep at a safe boundary (app only) |
| `mobile_appflow_cancel` | Cancel a run and any parked agent decision |
| `mobile_appflow_launch_app` | Launch the selected project without starting a sweep (app only) |
| `mobile_appflow_resolve_prompt` | Resolve a human-action gate after the user acts (app only) |
| `mobile_appflow_projects` | List the project folders App Flow can open (app only) |
| `mobile_appflow_choose_project` | Select a listed project or open the system folder picker (app only) |
| `mobile_appflow_manual_start` | Start recording a path to one screen (app only) |
| `mobile_appflow_manual_act` | Perform and record one manual path action (app only) |
| `mobile_appflow_manual_stop` | Save the active manual path recording (app only) |
| `mobile_appflow_manual_cancel` | Discard the active manual path recording (app only) |
| `mobile_appflow_manual_replay` | Replay a saved path to one screen (app only) |
| `mobile_appflow_runtime_replay` | Navigate to one screen through the running app's navigator, no recording needed (app only) |
| `mobile_appflow_next_decision` | Long-poll for the next active-agent sweep decision (model only) |
| `mobile_appflow_submit_decision` | Submit one role-valid JSON decision and wait briefly for the next (model only) |
| `mobile_appflow_screenshot` | Read an authorized App Flow PNG (app only) |
| `mobile_testing_run_test` | Run one saved Testing Studio test on the single device the runner picks and wait for its steps (app only). It is a matrix of one |
| `mobile_testing_run_matrix` | Run one test on several devices at once, one lane per device; returns a `matrixId` immediately. `devices: {deviceId, platform}[]`, `apps: {ios?, android?}`, `limit` (default 3, max 8, the rest queue). Boots devices that are off. Bundled mode copies the app from another booted device when missing (app only). A project with its own e2e config runs its target for each device's platform (`targets: {ios?, android?}` picks by name) on that device; a missing app is copied the same way and the target's engine must be a direct `mobile(...)` call |
| `mobile_testing_run_progress` | Read a matrix's lanes: state (`queued`, `booting`, `installing`, `running`, `passed`, `failed`, `cancelled`, `error`), live steps and result per device. `matrixId` optional; without it the latest run (app only) |
| `mobile_testing_cancel` | Cancel one device's lane (`deviceId`) or every unfinished lane of a `matrixId`; a queued lane never starts (app only) |

The plugin servers for Codex, Claude and Cursor add the pinned agent-device runtime's commands as `device_*` tools with compact, validated schemas, including `device_open`, `device_snapshot`, `device_screenshot`, `device_press`, `device_fill`, `device_type`, `device_scroll`, `device_wait`, `device_find`, `device_get`, `device_is`, `device_close`, and debugging tools. The agent reads screens and sends input with them; `device_screenshot` also returns the saved image. Their annotations let hosts run reads, device input and app control without asking, as with the panel's tools, while installs, scripts, app-defined events, file outputs, the clipboard and development servers still ask (see [Architecture](architecture.md#runtime)). Their input schemas describe each command; `logs` and `perf` are left out for Mobile Dev's own tools. The agent-device skill explains the control loop and ships the runtime's own workflow guide.


## TraceSift annotations

Analysis writes compact results and replaces the latest reference for the input
profile. Remember writes/replaces the reference for a host view. Both declare
`readOnlyHint: false` and `destructiveHint: true` because a previous association
can be overwritten, even though the input profile is not edited.

Readiness, Explore, Explore payload, and investigation handoff declare `readOnlyHint: false`
and `destructiveHint: false`: they can start a local background service, and
browser Explore also launches the explorer. The file picker shares those hints:
it opens the host's own dialog and waits for a person, but writes nothing. The two
restore tools only read local files and remain read-only. Reading the chosen
project is read-only; choosing one declares `destructiveHint: true`, because it
replaces the previously saved folder. Every non-setup tool uses `openWorldHint: false`;
operations are confined to local files, the host's own dialogs, and the
authenticated loopback TraceSift service. The two app-only setup actions are the
exceptions: `mobile_install_tracesift_cli` runs only
`npm install -g @callstack/tracesift@<version>` (0.8.0 or the newer registry latest) followed by
`tracesift init`, and `mobile_initialize_tracesift` runs only
`tracesift init`. Both declare destructive writes and open-world access because
they replace installed software and may download it. They do not accept a command,
arguments, environment, or path from the panel.

`mobile_tracesift_status` is visible to both the app and model. It needs no profile:
the TraceSift panel calls it when opened, and an agent calls it before asking for a
new capture or file. A ready installation is reused or started automatically;
missing CLI, initialization, compatibility, and startup states return structured
setup guidance rather than a profile-format error.

For missing CLI and initialization states, the panel shows a play button beside
each exact command. A successful action automatically calls
`mobile_tracesift_status` again. The buttons retain the command text and terminal
fallback because global npm installation can require privileges and a newly
installed executable may not enter the already-running Codex process's `PATH`.

"Run with TraceSift" builds a profiling build from the panel through four tools
the model can also call. `mobile_tracesift_profiler_setup` is read-only: it reports
whether the profiler package is in the project's `node_modules`, the same check
`tracesift profile build` makes, plus the install command for the lockfile's package
manager. The package is `@callstack/tracesift-profiler` for React Native and
`@callstack/tracesift-profiler-nitro` for NitroUI, where `entryImported` reports
whether the app's entry imports it. The other three are
`mobile_tracesift_install_profiler` (that one add command, run in the project folder),
`mobile_tracesift_profile_devices` (`tracesift profile devices`) and
`mobile_tracesift_profile_build`, which runs
`tracesift profile build --platform <ios|android> [--device <id>]` in the project
folder, or `--platform nitro --os <ios|android>` for NitroUI, release only. The
install and build tools declare destructive writes and open-world access. They take a
project path, platform, device id and framework; the install tool also accepts a local
`packagePath`. The panel's project is the one `mobile_pick_tracesift_project` saved.
Progress is a busy state; the build log's tail returns when it ends, and a failure
returns the CLI's own last `tracesift:` line.

The file and project pickers exist because the TraceSift tool runs in a panel
frame, where a dropped file carries no path and the analyzer reads profiles off
disk. Both are app-only: the model never calls them. The chosen profile path
reaches `mobile_analyze_profile` from the panel. The project picker belongs to
the optional profiling-build flow; an existing-profile analysis and its
**Investigate** action do not require a panel-selected project. The agent uses
the project selected in the active chat to investigate the hand-off.

The TraceSift panel has **Record** and **Upload** modes. **Record** discovers a
running React Native or NitroUI app and captures its Hermes CPU profile through
`mobile_tracesift_list_react_native_targets`,
`mobile_tracesift_record_react_native`, and `mobile_tracesift_stop_recording`.
React Native debug builds need Metro; release and profiling builds use the
installed `@callstack/tracesift-profiler` package. NitroUI has no Metro: its
release builds connect to the profiler on port 8089.

The list, record, profiler-setup, install-profiler and profile-build tools take an
optional `framework` (`auto`, `react-native` or `nitro`; default `auto`). `auto`
detects the framework from `projectPath` and means `react-native` without one. The
list and record tools accept `projectPath` for this, and record also runs the CLI
there so it can read release source maps. A record result carries `note` when the
recording started but cannot be symbolicated, because a NitroUI app has no chosen
project folder.

The optional **Run with TraceSift** flow installs that package if needed, then
builds, installs, and launches a profiling app on a chosen device. A
model-initiated recording requires the project directory selected in the current
chat. The panel's remembered project does not substitute for that chat context.

The finished profile is copied into
`~/Library/Application Support/mobile-dev/tracesift`. **Upload** can analyze
one of those saved profiles again through `mobile_tracesift_recorded_profiles`,
or remove it and its project-name metadata through
`mobile_tracesift_delete_recorded_profile`. These tools operate only on files
in the managed recordings folder; deleting a saved profile does not delete a
TraceSift analysis or an original profile uploaded from elsewhere.
