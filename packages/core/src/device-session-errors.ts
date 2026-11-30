/**
 * What it means when the runner cannot get a device because agent-device is already holding it.
 *
 * agent-device allows one session per simulator and one daemon version per state directory. A run that
 * meets either says so in its own words ("Device is already in use by session …", "Daemon (pid …) is newer
 * than this client"), which names a mechanism the user never started. These say who holds the device and
 * what to close.
 */

const IN_USE = /Device is already in use by session "([^"]+)"/;
const NEWER_DAEMON = /Daemon \(pid (\d+), v([\w.\-]+)\) is newer than this client \(v([\w.\-]+)\)/;

export type BlockingSession = { kind: "session"; session: string } | { kind: "daemon"; pid: number; daemon: string; client: string };

/** The blocking session or daemon in runner output, when the text names one. */
export function blockingSession(text: string): BlockingSession | undefined {
  const session = IN_USE.exec(text)?.[1];
  if (session) return { kind: "session", session };
  const daemon = NEWER_DAEMON.exec(text);
  return daemon ? { kind: "daemon", pid: Number(daemon[1]), daemon: daemon[2]!, client: daemon[3]! } : undefined;
}

/** Who holds the device, in words a tester can act on. */
export function explainBlockingSession(blocking: BlockingSession): string {
  if (blocking.kind === "daemon")
    return `A newer agent-device daemon (pid ${blocking.pid}, v${blocking.daemon}) is running and this runner (v${blocking.client}) will not replace it, so it cannot reach the simulator. Quit the tool that started it, or stop that process, then run again.`;
  const own = /^mobile-dev-(?:recorder|tv-|lane-)/.test(blocking.session);
  return own
    ? `The simulator is still held by Mobile Dev's own session "${blocking.session}" (the recorder or the mirror's remote). Stop recording, wait a moment and run again.`
    : `The simulator is held by another agent-device session, "${blocking.session}", which is not Mobile Dev's. Close it (the tool or terminal that opened it), or run \`agent-device close --session ${blocking.session}\`, then run again. Only one session can hold a simulator at a time.`;
}

/** Replaces a runner message that names a blocking session or daemon with its explanation; other text is unchanged. */
export function rewriteBlockingSession(text: string): string {
  const blocking = blockingSession(text);
  return blocking ? explainBlockingSession(blocking) : text;
}
