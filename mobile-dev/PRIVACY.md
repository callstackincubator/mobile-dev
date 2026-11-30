# Mobile Dev Privacy Policy

Last updated: 30 November 2026

## 1. Who we are and what this policy covers

Mobile Dev is provided by **Callstack.io spółka z ograniczoną odpowiedzialnością**
("Callstack", "we", "us"), ul. Prosta 36, 53-508 Wrocław, Poland, registered in
the National Court Register maintained by the District Court for Wrocław-Fabryczna
in Wrocław, VI Commercial Division, KRS 0000606530, NIP 8992785616,
REGON 363921820. Contact us at [hello@callstack.com](mailto:hello@callstack.com)
or at that postal address.

This policy covers the Mobile Dev desktop plugin, its bundled local tools,
diagnostics, and support. Callstack is the controller of the personal data it
receives for diagnostics and support. Running a local tool does not by itself
give Callstack access to your project or device. You or your organization remain
responsible for deciding which app and device data to process and share.

The [Callstack website policy](https://www.callstack.com/documents/privacy-policy)
covers our corporate website. OpenAI and other host providers handle information
they receive under their own terms, privacy policies, and your account settings.

## 2. Information processed by Mobile Dev

### Local development workflows and results sent to the host

Depending on the tools you use, Mobile Dev processes:

- Device names, identifiers, operating-system details, installed/running app
  information, process identifiers, and app/project paths needed to select and
  operate your development environment.
- Screen streams, screenshots, accessibility and UI trees, React Native
  component/source details, annotations, and text or clipboard content that you
  choose to enter into a device.
- Native and Metro logs, including messages, timestamps, app/process metadata,
  and stack traces.
- App CPU, memory, thread, FPS, and frame-timing measurements and saved recordings.
- App Intelligence project paths, screen names and routes, project-relative source
  and asset paths, package names, static import relationships, and analysis
  diagnostics when you generate or query a source graph.
- Testing Studio project paths and configuration, element trees, recorded steps, generated
  test source, runner output, and locally kept unsaved recordings when you record,
  edit, or run an e2e test.
- App storage keys, values, database rows, and file metadata when you inspect
  storage. Results are filtered before reaching the host or panel: recognized
  sensitive fields, credential-like values, and binary values are redacted. These
  rules cannot identify every secret or personal detail. Clear/reset operations
  can delete data in the selected app.
- CPU and React profiles, call trees, component names, source paths, analysis
  results, and investigation context when you use TraceSift. The integration
  sends profiles to a TraceSift service on your own computer and saves analysis
  references locally. Recording a React Native app saves a copy of its CPU
  profile locally. Choosing an existing profile or a project for a profiling
  build opens your operating system's own dialog. The chosen profile path is
  used to read that file; the build's project folder is saved locally until you
  choose another. Investigate sends measured context to the active chat.
- Network requests passing through the local proxy when you enable network
  throttling. That proxy forwards traffic to the destinations requested by your
  app; it is not a Callstack-hosted traffic collection service.

The tools run on your computer and communicate with your selected devices and
development services. Data returned by MCP tools, rendered in the host, or
attached/sent to chat is made available to the host application. Consequently,
"local execution" does not mean everything stays on your computer: host/model
processing depends on the workflow and host configuration. Screenshots, logs,
storage values, and profiles may contain personal or confidential information.
Use test data, scope requests to the relevant app, and review content before
sharing it. Do not provide passwords, API keys, payment-card data, health records,
or government identifiers through these workflows.

Mobile Dev excludes this development content from diagnostics and product
analytics. Tool results can still reach the host, and content you deliberately
email to support can still reach Callstack.

### Diagnostics and usage telemetry

Telemetry is enabled by default. The plugin's JavaScript and native components
send error/crash reports, sampled operation traces, usage counters, and aggregate
plugin performance measurements to Sentry. These help us identify failures and
slow operations and understand which product features are used.

Reports can contain scrubbed error descriptions and stack locations, operation
names and outcomes, version/environment information, bounded platform/device-kind
classifications, timestamps, timings, and plugin resource measurements. Usage
counters include feature views, tool outcomes, and actions such as searches or
attachments, without their content. These are measurements of the plugin, not
uploads of your app's recorded CPU/memory/FPS samples.

Error and crash reports include a random installation ID, persistent across
updates and restarts, and a random process-session ID. They are not derived from
your name, email, host account, device ID, or machine name. Because the
installation ID links reports over time, we treat it as pseudonymous information,
not a guarantee of anonymity. These IDs are excluded from performance metrics
and span attributes.

The reporting code excludes MCP arguments/results, screenshots, screen video,
app log content, typed/pasted text, App Intelligence graph contents, test source
and step contents, app storage contents, profile contents, and device performance
recordings. It scrubs common secrets, email addresses, URLs,
and local home paths from error text. Session Replay, minidumps, and profiling
are disabled in the configured Sentry integrations. Scrubbing is a safeguard,
not a reason to put secrets into your test data.

### Product analytics

Starting with version 0.1.191, release builds send basic product analytics to Anal
at `anal.margelo.com` so we can see how many installations use Mobile Dev and which
tools they use most. Events record that a host session started or that a tool
was called, with the tool's name, whether it succeeded, the host (Codex, Claude,
Cursor, the Mac app or other), the plugin version, the operating system type, a
timestamp, and the random installation ID described above. Frequent polling and
input tools are not recorded.

Analytics events exclude MCP arguments and results, app and device content,
device names and identifiers, project paths, and account details. Anal receives
requests with IP-derived location disabled and excludes the IP address from
analytics records.
Each connected session also creates or updates a pseudonymous installation profile
using that same random installation ID, host, plugin version, and operating system
type. We use this ID to link events to the installation.
Profiles contain no names, email addresses or account details. A persistent ID and
usage history are not a guarantee of anonymisation. We do not combine these
analytics with other data about you or use them for advertising.

### Updates and support

Release builds check GitHub for plugin updates. GitHub receives the network
request, including the connecting IP address and ordinary request metadata.
The check does not upload your project or device content. Installation uses the
host's marketplace update mechanism when you request an update. The standalone
Mac app checks the public GitHub release for a newer desktop ZIP. Choosing
**Download Mac app** opens the ZIP in your default browser.

If you contact support, we receive your email address, your message, and any
attachments you send. GitHub issues also expose your GitHub identity and issue
contents to people who can access the repository. Do not post sensitive reports
or personal data in public issues.

## 3. Purposes and legal grounds

We use information to provide requested functionality and support, diagnose
errors, maintain security, improve reliability and usability, and meet legal
obligations. We do not use Mobile Dev telemetry for advertising or sell it.

Where GDPR applies, our grounds are performance of our agreement or steps you
request before it for service/support activities; legitimate interests in
maintaining and improving a reliable, secure developer tool for appropriately
limited diagnostics; and compliance with applicable legal obligations. Where
consent is required, that processing requires consent and it may be withdrawn.
Accepting the Terms is not consent to optional processing. See section 6 for
telemetry controls and the right to object.

## 4. Recipients and international processing

- **Sentry:** processes the diagnostic and usage data described above for
  Callstack. The configured ingestion endpoints are in Sentry's German region.
  This alone is not a promise that every support, subprocessor, or administrative
  operation takes place exclusively in Germany.
- **Anal:** Margelo operates the product analytics service. Vercel hosts
  ingestion and processes batches in the United States. MotherDuck stores the
  analytics records.
- **Mixpanel:** earlier releases with product analytics send data to Mixpanel's
  EU region.
- **OpenAI or another host you use:** receives tool results and content supplied
  through that host. Its processing and retention are governed by your relationship
  with that provider, not the Sentry opt-out.
- **GitHub:** hosts the repository, documents, releases, and issue tracker and
  handles update/download requests under its own policies.
- **Callstack personnel and service providers:** those handling support or
  diagnostics receive the information needed for that work, including our email
  and collaboration service providers.
- **Authorities or professional advisers:** information may be disclosed where
  required by law or necessary to establish, exercise, or defend legal claims.

Where personal data is transferred outside the EEA, applicable transfer
requirements must be met, such as an adequacy decision or appropriate contractual
safeguards. Contact us for information about safeguards applicable to your data.
See also [Sentry's privacy policy](https://sentry.io/privacy/),
[Mixpanel's privacy policy](https://mixpanel.com/legal/privacy-policy/),
[GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement),
and [OpenAI's privacy policy](https://openai.com/policies/privacy-policy/).

## 5. Retention

| Data | Retention and deletion |
| --- | --- |
| Sentry errors/crashes | 90 days under our Sentry Team plan. |
| Sentry performance spans and Application Metrics | 30 days under our Sentry Team plan. |
| Product analytics in Anal | Contact us for the retention period that applies to your records. |
| Product analytics in Mixpanel | Up to 24 months, then deleted. |
| Local live logs | Held in bounded memory buffers. A server log session expires after five minutes without reads or keep-alives; closing the session stops collection. Copies already attached to the host follow the host's retention. |
| Saved App Intelligence graphs and project history | Stored under `~/Library/Application Support/mobile-dev/app-intelligence` until you clear a graph or remove the files. Clearing a graph keeps the project in the recent-project list. |
| Testing Studio project history and unsaved recordings | Stored under `~/Library/Application Support/mobile-dev/testing` until you delete a recording or remove the files. Saving a recording into the project removes the local draft it replaced; the draft store keeps at most 30 recordings. Tests saved into the project's `tests/` folder follow your repository's retention. |
| agent-device session state, logs and artifacts | Kept in a `mobile-dev-agent-device-` directory in the system temporary folder after a session, so they stay readable, until the operating system or you remove them. |
| agent-device's iOS test runner | Built from the plugin's included source and cached in `~/.agent-device/apple-runner` until you remove it. |
| Saved performance recordings | Stored under `~/Library/Application Support/mobile-dev/recordings` until you remove them; the recording store has no automatic age-based expiry. |
| TraceSift profiles recorded through Mobile Dev | Stored under `~/Library/Application Support/mobile-dev/tracesift` until you delete a saved profile in the TraceSift panel or remove the files. Deleting a saved profile also removes its project-name metadata. |
| TraceSift integration results/references and the chosen project folder | Stored under `~/.tracesift/integrations/mobile-dev` by default, or the corresponding `TRACE_SIFT_HOME` directory, until removed. Original profiles and the TraceSift service's own data are separate. |
| Installation ID | Stored at `~/Library/Application Support/mobile-dev/telemetry/anonymous-user-id` until you remove it. Process-session IDs last for the process; copies in sent reports follow Sentry retention. |
| Native crash-report caches | Pending reports can persist between runs under `~/Library/Caches/mobile-dev/sentry` or `/data/local/tmp/mobile-dev-sentry` on Android and be sent on a subsequent start. They can be removed after stopping the relevant processes. |
| Temporary app-storage database copies | Created locally for inspection and removed by the operation's cleanup handler. An interrupted process may leave temporary files for OS/manual cleanup. |
| Support correspondence | Kept while handling the request and for any further period needed for a specific legal obligation or claim; information no longer needed for those purposes is deleted. |

Sentry's [data retention periods](https://docs.sentry.io/security-legal-pii/security/data-retention-periods/) apply to active telemetry data. Sentry separately [reports deleting production event-data backups](https://www.sentry.help/en/articles/13965019-how-frequently-is-data-backed-up) 30 or 90 days after backup creation, depending on the data type; that guidance does not specify an Application Metrics-specific backup period. Active-data expiry does not imply immediate removal from backups.

Uninstalling the plugin does not necessarily remove saved recordings, testing drafts,
identifiers, crash caches, TraceSift files, host messages, or backups. GitHub, the host, your
operating system, and your own backup tools manage their copies separately.

## 6. Your choices and rights

- **Disable telemetry:** set `MOBILE_DEV_TELEMETRY=off` in the environment used to
  launch Mobile Dev's MCP server, then restart all running plugin processes.
  The setting disables new reporting across the integrated JavaScript/native
  components and prevents creation of a new installation ID. It does not delete
  reports already sent or disable GitHub update checks or host processing.
- **Disable product analytics only:** set `MOBILE_DEV_ANALYTICS=off` (or
  `DO_NOT_TRACK=1`) in the same environment and restart. Product analytics stops.
  Sentry error and performance reporting continues unless you also turn it off.
- **Reset the installation ID:** stop Mobile Dev processes and remove only the
  `anonymous-user-id` file listed above. A new ID is generated on the next start
  if telemetry remains enabled. This does not delete reports associated with the
  old ID; contact us before resetting it if you need help locating those reports.
- **Remove saved data:** stop the relevant tools and remove the specific local
  recordings, integration files, or caches you no longer need. Removing app
  storage is a separate, potentially destructive action against the selected app.
- **Limit access:** close sessions, disconnect devices, revoke debugging
  permissions, or disable/uninstall the plugin. Manage chat history and
  attachments through the host's own controls.

Subject to applicable law, you may request access, correction, erasure,
restriction, or portability of your personal data, object to processing based on
legitimate interests, and withdraw consent where processing relies on consent.
Email [hello@callstack.com](mailto:hello@callstack.com) with "Mobile Dev privacy"
in the subject. We may need proportionate information to verify your request or
locate pseudonymous reports. Do not send passwords or access tokens.

You may complain to your competent data protection authority, including the
President of the Polish Personal Data Protection Office (UODO). Exercising these
rights does not affect rights you have under other applicable laws.

## 7. Changes

We will publish revisions here with an updated date and identify material changes
in the release notes. Changes to this policy do not by themselves authorize new
processing that requires consent.

## Attribution and document license

Adapted from [Automattic's Privacy Policy](https://github.com/Automattic/legalmattic/blob/master/Privacy-Policy.md),
copyright Automattic, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
Callstack replaced the hosted-service provisions with Mobile Dev's local-tool,
host-sharing, telemetry, retention, and support practices. This policy text is
also licensed under CC BY-SA 4.0. That license applies to this document, not to
the plugin software or Callstack trademarks. Automattic does not endorse Mobile Dev.
