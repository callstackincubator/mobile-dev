import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { errorMessage, streamMessageSchema } from "@mobile-dev/shared/protocol.ts";
import { SimulatorUnavailableError } from "./simulator-unavailable.ts";
import { epochNow } from "@mobile-dev/shared/stream.ts";
import type { FrameRead } from "@mobile-dev/shared/stream.ts";
import type { Baguette } from "./baguette.ts";
import { isTvOSRuntime } from "@mobile-dev/shared/apple-os.ts";

type Frame = { sequence: number; bytes: Buffer; receivedAt: number; data?: string };
type Session = {
  udid: string;
  runtime?: string;
  fps: number;
  socket?: WebSocket;
  connecting?: Promise<void>;
  expires: number;
  sequence: number;
  frame?: Frame;
  error?: string;
  closed: boolean;
  failures: number;
  retryAt: number;
  pingAt?: number;
  openedAt?: number;
  resetAt?: number;
  waiters: Set<() => void>;
  input: Promise<number>;
};

export class StreamSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly baguette: Baguette;
  private readonly expiry: NodeJS.Timeout;
  private readonly retryDelays: readonly number[];
  private disposed = false;
  private readonly idleTimeout = 5 * 60 * 1000;
  private readonly firstFrameTimeout: number;

  constructor(baguette: Baguette, retryDelays: readonly number[] = [500, 1000, 2000, 5000, 10000], firstFrameTimeout = 10000) {
    this.baguette = baguette;
    this.retryDelays = retryDelays;
    this.firstFrameTimeout = firstFrameTimeout;
    this.expiry = setInterval(() => {
      for (const [id, session] of this.sessions) {
        if (session.expires < Date.now()) { this.closeSession(id); continue; }
        this.checkFirstFrame(session);
        if (session.socket?.readyState !== WebSocket.OPEN) continue;
        if (session.pingAt && Date.now() - session.pingAt >= 20000) session.socket.terminate();
        else if (!session.pingAt) { session.pingAt = Date.now(); session.socket.ping(); }
      }
    }, 10000);
    this.expiry.unref();
  }

  private notify(session: Session) {
    for (const resolve of session.waiters) resolve();
    session.waiters.clear();
  }

  async open(udid: string, fps: number): Promise<string> {
    if (this.disposed) throw new ExpectedOperationError("session_closed", "The plugin server has closed.");
    if (this.sessions.size >= 8) throw new ExpectedOperationError("resource_limit", "Too many open simulator streams. Close a panel and retry.");
    const id = randomBytes(32).toString("hex");
    const session: Session = {
      udid, fps, expires: Date.now() + this.idleTimeout, sequence: 0, closed: false,
      failures: 0, retryAt: 0, waiters: new Set(), input: Promise.resolve(0),
    };
    this.sessions.set(id, session);
    try { await this.connect(session); return id; }
    catch (error) { this.closeSession(id); throw error; }
  }

  private async connect(session: Session) {
    const device = await this.baguette.device(session.udid, true);
    session.runtime = device.runtime;
    if (session.closed || this.disposed) return;
    const target = new URL(`/simulators/${session.udid}/stream?format=mjpeg`, this.baguette.baseUrl);
    target.protocol = "ws:";
    const socket = new WebSocket(target, { handshakeTimeout: 5000, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false });
    session.socket = socket;
    session.frame = undefined;
    session.pingAt = undefined;
    socket.on("pong", () => { if (session.socket === socket) session.pingAt = undefined; });
    socket.on("message", (data, binary) => {
      if (session.closed || session.socket !== socket) return;
      if (binary) {
        let bytes: Buffer;
        if (Buffer.isBuffer(data)) bytes = data;
        else if (Array.isArray(data)) bytes = Buffer.concat(data);
        else bytes = Buffer.from(data);
        session.frame = { sequence: ++session.sequence, bytes, receivedAt: Date.now() };
        session.failures = 0;
      } else {
        try {
          const message = JSON.parse(data.toString());
          if (message.ok === false || message.error) session.error = message.error ?? "Baguette rejected the stream request.";
        } catch { session.error = "Baguette returned an unreadable stream message."; }
      }
      this.notify(session);
    });
    socket.on("error", error => {
      if (!session.closed && session.socket === socket) process.stderr.write(`[mobile-dev] Stream ${session.udid}: ${error.message}\n`);
      this.notify(session);
    });
    socket.on("close", (code, reason) => {
      if (session.closed || session.socket !== socket) return;
      session.socket = undefined;
      session.frame = undefined;
      session.openedAt = undefined;
      session.pingAt = undefined;
      process.stderr.write(`[mobile-dev] Stream ${session.udid} closed: code=${code} reason=${reason.toString() || "none"}. Reconnecting on the next read.\n`);
      this.notify(session);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const opened = () => { cleanup(); resolve(); };
        const failed = (error: Error) => { cleanup(); reject(error); };
        const closed = () => failed(new Error("The simulator stream closed before connecting."));
        const cleanup = () => { socket.off("open", opened); socket.off("error", failed); socket.off("close", closed); };
        socket.once("open", opened); socket.once("error", failed); socket.once("close", closed);
      });
      if (session.closed || this.disposed) { socket.close(); return; }
      session.openedAt = Date.now();
      socket.send(JSON.stringify({ type: "set_fps", fps: session.fps }));
      socket.send(JSON.stringify({ type: "set_scale", scale: 2 }));
      this.notify(session);
    } catch (error) { socket.terminate(); throw error; }
  }

  private reconnect(session: Session) {
    if (session.closed || session.error || session.connecting || session.socket?.readyState === WebSocket.OPEN || Date.now() < session.retryAt) return;
    this.invalidate(session);
    session.connecting = this.connect(session).catch(error => {
      if (session.closed) return;
      if (error instanceof SimulatorUnavailableError) session.error = error.message;
      else {
        const wait = this.retryDelays[Math.min(session.failures++, this.retryDelays.length - 1)] ?? 10000;
        session.retryAt = Date.now() + wait;
        process.stderr.write(`[mobile-dev] Stream ${session.udid} reconnect failed: ${errorMessage(error)} Retry in ${wait}ms.\n`);
      }
      this.notify(session);
    }).finally(() => { session.connecting = undefined; this.notify(session); });
  }

  private invalidate(session: Session) {
    const socket = session.socket;
    session.socket = undefined;
    session.frame = undefined;
    session.pingAt = undefined;
    session.openedAt = undefined;
    socket?.terminate();
    this.notify(session);
  }

  private checkFirstFrame(session: Session) {
    // MJPEG emits only changed pixels. A quiet screen after the first frame is healthy.
    if (session.frame || session.openedAt === undefined || Date.now() - session.openedAt < this.firstFrameTimeout) return;
    this.invalidate(session);
    const wait = this.retryDelays[Math.min(session.failures++, this.retryDelays.length - 1)] ?? 10000;
    session.retryAt = Date.now() + wait;
  }

  reset(id: string) {
    const session = this.session(id);
    if (session.error) throw new Error(session.error);
    if (session.socket && !session.connecting) {
      this.invalidate(session);
      session.retryAt = Math.max(Date.now(), (session.resetAt ?? 0) + 1000);
      session.resetAt = session.retryAt;
    }
    this.reconnect(session);
  }

  private session(id: string): Session {
    const session = this.sessions.get(id);
    if (!session || session.expires < Date.now()) {
      if (session) this.closeSession(id);
      throw new ExpectedOperationError("session_expired", "The simulator stream expired or closed.");
    }
    session.expires = Date.now() + this.idleTimeout;
    this.checkFirstFrame(session);
    return session;
  }

  connectionState(id: string): "connected" | "reconnecting" {
    const session = this.session(id);
    return session.socket?.readyState === WebSocket.OPEN && !session.connecting && session.frame ? "connected" : "reconnecting";
  }

  async frame(id: string, after: number, signal?: AbortSignal): Promise<FrameRead> {
    const serverStartedAt = epochNow();
    const started = performance.now();
    const session = this.session(id);
    if (session.error) throw new Error(session.error);
    this.reconnect(session);
    if (!session.error && (!session.frame || session.frame.sequence <= after)) {
      // A socket that just opened can take seconds to bind capture (a foldable reads its
      // hinge in the guest first), so its first frame is awaited for the whole first-frame
      // window rather than answering "waiting" after the usual second.
      const socket = session.socket;
      const firstFrame = socket?.readyState === WebSocket.OPEN && !session.connecting && session.openedAt !== undefined;
      const deadline = Math.max(Date.now() + 1000, firstFrame ? session.openedAt! + this.firstFrameTimeout : 0);
      do await this.wait(session, deadline - Date.now(), signal);
      while (firstFrame && !signal?.aborted && !session.closed && !session.error && !session.frame
        && session.socket === socket && socket?.readyState === WebSocket.OPEN && Date.now() < deadline);
    }
    signal?.throwIfAborted();
    if (session.error) throw new Error(session.error);
    if (this.sessions.get(id) !== session) throw new ExpectedOperationError("session_closed", "The simulator stream closed.");
    const serverWaitMs = performance.now() - started;
    const latest = session.frame;
    if (session.socket?.readyState !== WebSocket.OPEN || latest == null || latest.sequence <= after) {
      const serverPreparedAt = epochNow();
      return { serverWaitMs, serverStartedAt, serverPreparedAt };
    }
    latest.data ??= latest.bytes.toString("base64");
    const serverPreparedAt = epochNow();
    return { serverWaitMs, serverStartedAt, serverPreparedAt,
      frame: { sequence: latest.sequence, data: latest.data, receivedAt: latest.receivedAt, bytes: latest.bytes.length } };
  }

  private wait(session: Session, timeout: number, signal?: AbortSignal) {
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        session.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeout);
      session.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) done();
    });
  }

  input(id: string, messages: unknown[]): Promise<number> {
    const session = this.session(id);
    if (session.error) throw new Error(session.error);
    if (session.socket?.readyState !== WebSocket.OPEN || session.connecting || !session.frame) throw new ExpectedOperationError("device_unavailable", "The simulator stream is reconnecting.");
    const socket = session.socket;
    const validated = messages.map(message => streamMessageSchema.parse(message));
    if (isTvOSRuntime(session.runtime)) {
      throw new ExpectedOperationError("unsupported_platform", "Use the TV remote for Apple TV input. Baguette HID input can crash the tvOS simulator.");
    }
    const sent = session.input.then(() => {
      this.session(id);
      if (session.socket !== socket || socket.readyState !== WebSocket.OPEN || session.connecting || !session.frame) throw new ExpectedOperationError("device_unavailable", "The simulator stream is reconnecting.");
      if (socket.bufferedAmount > 64 * 1024) throw new ExpectedOperationError("resource_limit", "Simulator input is backed up.");
      for (const message of validated) {
        const encoded = JSON.stringify(message);
        socket.send(encoded);
      }
      return validated.length;
    });
    session.input = sent.catch(() => 0);
    return sent;
  }

  deviceId(id: string): string { return this.session(id).udid; }

  closeDevice(udid: string) {
    for (const [id, session] of this.sessions) if (session.udid === udid) this.closeSession(id);
  }

  closeSession(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    session.closed = true;
    this.notify(session);
    const socket = session.socket;
    if (!socket) return;
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    else socket.close();
    const deadline = setTimeout(() => socket.terminate(), 1000);
    deadline.unref();
    socket.once("close", () => clearTimeout(deadline));
  }

  close() {
    this.disposed = true;
    clearInterval(this.expiry);
    for (const id of this.sessions.keys()) this.closeSession(id);
  }
}
