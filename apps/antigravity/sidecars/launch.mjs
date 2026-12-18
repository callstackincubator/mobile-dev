import { execFile, spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import http from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
const TOKEN = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || process.env.ANTIGRAVITY_SIDECAR_TOKEN || "";
const AGENTAPI_EXE = process.env.ANTIGRAVITY_AGENTAPI_EXE || "";
const CAN_SEND_MESSAGE = Boolean(AGENTAPI_EXE || (process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN));
const DEFAULT_CONVERSATION_ID = process.env.ANTIGRAVITY_CONVERSATION_ID || "";
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = join(homedir(), "Library", "Caches", "mobile-dev");
const PANEL_STATE_FILE = join(CACHE_DIR, "antigravity-panel.json");
const STANDALONE_STATE_FILE = join(CACHE_DIR, "antigravity-standalone.json");

let standaloneChild = null;
let startingBackend = null;
const deadUrls = new Set();
const activeSessions = new Map();
const projectIdCache = new Map();
const MAX_BROWSER_UNSEEN_MS = 10 * 60_000;
const MAX_CONCURRENT_SESSIONS = 8;
const MAX_SEND_MESSAGE_BYTES = 256 * 1024;
const CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function escapeHtmlAttr(value) {
  return value.replace(/[&"<>]/g, c => ({ "&": "&amp;", "\"": "&quot;", "<": "&lt;", ">": "&gt;" })[c]);
}

function validConversationId(value) {
  return typeof value === "string" && CONVERSATION_ID_RE.test(value) ? value : "";
}

async function execAgentApi(args, { projectId, timeout = 8_000 } = {}) {
  const env = { ...process.env };
  if (projectId) env.ANTIGRAVITY_PROJECT_ID = projectId;
  const file = AGENTAPI_EXE || "agentapi";
  const execArgs = AGENTAPI_EXE ? ["agentapi", ...args] : args;
  const { stdout } = await execFileAsync(file, execArgs, {
    encoding: "utf8",
    env,
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  try { return JSON.parse(trimmed); } catch { return { raw: trimmed }; }
}

async function resolveProjectId(conversationId) {
  if (!CAN_SEND_MESSAGE || !validConversationId(conversationId)) return "";
  if (projectIdCache.has(conversationId)) return projectIdCache.get(conversationId);
  const pending = (async () => {
    try {
      const data = await execAgentApi(["get-conversation-metadata", conversationId], { timeout: 2_000 });
      if (data?.error) return "";
      const metaEvent = data?.response?.conversationMetadata || data?.response?.conversation_metadata;
      const meta = metaEvent?.metadata;
      return typeof meta?.projectId === "string" ? meta.projectId : typeof meta?.project_id === "string" ? meta.project_id : "";
    } catch {
      return "";
    }
  })();
  if (projectIdCache.size >= 64) {
    const oldest = projectIdCache.keys().next().value;
    if (oldest !== undefined) projectIdCache.delete(oldest);
  }
  projectIdCache.set(conversationId, pending);
  const resolved = await pending;
  if (!resolved) projectIdCache.delete(conversationId);
  return resolved;
}

function closeBackendSession(sessionId, backendUrl) {
  activeSessions.delete(sessionId);
  if (typeof sessionId !== "string" || !sessionId || typeof backendUrl !== "string" || !backendUrl) return;
  try {
    const panelUrl = new URL(backendUrl);
    const req = http.request(
      {
        hostname: panelUrl.hostname,
        port: Number(panelUrl.port),
        path: `${panelUrl.pathname}mcp`,
        method: "DELETE",
        headers: {
          host: panelUrl.host,
          origin: panelUrl.origin,
          "mcp-session-id": sessionId,
        },
      },
      res => res.resume(),
    );
    req.on("error", () => {});
    req.end();
  } catch {}
}

function isPidAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function readValidState(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed?.url === "string" && !deadUrls.has(parsed.url) && isPidAlive(parsed.pid)) {
      return { ...parsed, filePath };
    }
  } catch {}
  return null;
}

async function getActiveBackend() {
  const mainState = await readValidState(PANEL_STATE_FILE);
  if (mainState) {
    if (standaloneChild && !standaloneChild.killed) {
      const oldChild = standaloneChild;
      standaloneChild = null;
      setTimeout(() => {
        try { oldChild.kill("SIGTERM"); } catch {}
      }, 3000).unref();
    }
    return mainState;
  }
  return readValidState(STANDALONE_STATE_FILE);
}

async function ensureBackend() {
  const existing = await getActiveBackend();
  if (existing) return existing;

  if (startingBackend) return startingBackend;

  startingBackend = (async () => {
    try {
      for (let i = 0; i < 5; i++) {
        await new Promise(r => setTimeout(r, 200));
        const mainState = await readValidState(PANEL_STATE_FILE);
        if (mainState) return mainState;
      }
      if (!standaloneChild || standaloneChild.killed) {
        const launchScript = join(PLUGIN_ROOT, "scripts", "launch-node.sh");
        const serverScript = join(PLUGIN_ROOT, "dist", "server.mjs");
        standaloneChild = spawn("/bin/sh", [launchScript, serverScript], {
          env: {
            ...process.env,
            PLUGIN_ROOT,
            MOBILE_DEV_SIDECAR_STANDALONE: "1",
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
        standaloneChild.stdout?.resume();
        standaloneChild.stderr?.resume();
        standaloneChild.on("exit", () => {
          standaloneChild = null;
        });
        // Send MCP initialize so the standalone stdio server stays open and starts its panel page.
        const initRequest = JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "antigravity-sidecar", version: "1.0.0" },
          },
        });
        const initializedNotification = JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        });
        standaloneChild.stdin?.write(`${initRequest}\n${initializedNotification}\n`);
      }

      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 200));
        const state = await getActiveBackend();
        if (state) return state;
      }
      return null;
    } finally {
      startingBackend = null;
    }
  })();

  return startingBackend;
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      cookies[k] = decodeURIComponent(v);
    }
  }
  return cookies;
}

function verifyRequestToken(req, urlObj) {
  if (!TOKEN) return { valid: true, fromQuery: false };
  const queryToken = urlObj.searchParams.get("token");
  if (queryToken === TOKEN) return { valid: true, fromQuery: true };
  const headerToken = req.headers["x-sidecar-token"];
  if (headerToken === TOKEN) return { valid: true, fromQuery: false };
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.antigravity_sidecar_token === TOKEN) return { valid: true, fromQuery: false };
  return { valid: false, fromQuery: false };
}

async function readRequestBuffer(req, maxBytes = Infinity) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.byteLength;
    if (total > maxBytes) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function sendWaitingHtml(res, message, setCookie, method = "GET") {
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (setCookie && TOKEN) {
    headers["Set-Cookie"] = `antigravity_sidecar_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax`;
  }
  res.writeHead(method === "HEAD" ? 503 : 200, headers);
  if (method === "HEAD") {
    res.end();
    return;
  }
  res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="color-scheme" content="light dark">
  <title>Mobile Dev</title>
  <style>
    html, body { margin: 0; height: 100%; background: Canvas; color: CanvasText; font: 13px/1.4 ui-sans-serif, system-ui, sans-serif; }
    body { display: flex; align-items: center; justify-content: center; opacity: 0.7; }
  </style>
</head>
<body>
  <p>${message}</p>
  <script>
    (function poll() {
      fetch("api/status" + location.search, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (s) {
          if (s && s.status === "ok") location.reload();
          else setTimeout(poll, 400);
        })
        .catch(function () { setTimeout(poll, 400); });
    })();
  </script>
</body>
</html>`);
}

function clearStandaloneChild() {
  if (standaloneChild && !standaloneChild.killed) {
    try { standaloneChild.kill("SIGTERM"); } catch {}
  }
  standaloneChild = null;
}

function proxyHttpRequest(req, res, body, state, urlObj, setCookie, canRetry = true) {
  const panelUrl = new URL(state.url);
  let targetPath = panelUrl.pathname;
  if (urlObj.pathname === "/mcp") {
    targetPath = `${panelUrl.pathname}mcp`;
  } else if (urlObj.pathname === "/context") {
    targetPath = `${panelUrl.pathname}context`;
  } else if (urlObj.pathname === "/" || urlObj.pathname === "/index.html") {
    targetPath = `${panelUrl.pathname}${panelUrl.search}`;
  } else {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const headers = { ...req.headers };
  headers.host = panelUrl.host;
  headers.origin = panelUrl.origin;
  delete headers.referer;

  const reqSessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : null;
  if (req.method === "DELETE" && reqSessionId) {
    activeSessions.delete(reqSessionId);
  }

  const isHeadRoot = req.method === "HEAD" && (urlObj.pathname === "/" || urlObj.pathname === "/index.html");
  const proxyReq = http.request(
    {
      hostname: panelUrl.hostname,
      port: Number(panelUrl.port),
      path: targetPath,
      method: isHeadRoot ? "GET" : req.method,
      headers,
    },
    proxyRes => {
      const resSessionId = typeof proxyRes.headers["mcp-session-id"] === "string" ? proxyRes.headers["mcp-session-id"] : reqSessionId;
      if (req.method !== "DELETE" && resSessionId && (proxyRes.statusCode === 200 || proxyRes.statusCode === 202)) {
        if (!reqSessionId && !activeSessions.has(resSessionId) && activeSessions.size >= MAX_CONCURRENT_SESSIONS) {
          let oldestId = null;
          let oldestSeen = Infinity;
          for (const [id, entry] of activeSessions) {
            if (entry.lastBrowserSeen < oldestSeen) {
              oldestSeen = entry.lastBrowserSeen;
              oldestId = id;
            }
          }
          if (oldestId) {
            const oldestEntry = activeSessions.get(oldestId);
            closeBackendSession(oldestId, oldestEntry?.backendUrl);
          }
        }
        activeSessions.set(resSessionId, { backendUrl: state.url, lastBrowserSeen: Date.now() });
      } else if (resSessionId && proxyRes.statusCode === 404) {
        activeSessions.delete(resSessionId);
      }
      const resHeaders = { ...proxyRes.headers };
      if (typeof resHeaders["content-security-policy"] === "string") {
        resHeaders["content-security-policy"] = resHeaders["content-security-policy"].replace(/frame-ancestors\s+'none';?\s*/i, "");
      }
      if (setCookie && TOKEN) {
        resHeaders["set-cookie"] = `antigravity_sidecar_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax`;
      }
      if (isHeadRoot) {
        res.writeHead(proxyRes.statusCode || 200, resHeaders);
        proxyRes.resume();
        res.end();
        return;
      }
      const isRootGet = !isHeadRoot && req.method === "GET" && (urlObj.pathname === "/" || urlObj.pathname === "/index.html");
      const convId = validConversationId(urlObj.searchParams.get("conversationId") || urlObj.searchParams.get("conversation_id") || DEFAULT_CONVERSATION_ID);
      if (isRootGet && convId && CAN_SEND_MESSAGE) {
        void resolveProjectId(convId);
      }
      const metaTags = [];
      if (TOKEN) metaTags.push(`<meta name="mobile-dev-sidecar-token" content="${escapeHtmlAttr(TOKEN)}">`);
      if (CAN_SEND_MESSAGE) metaTags.push(`<meta name="mobile-dev-sidecar-can-send" content="1">`);
      if (convId) metaTags.push(`<meta name="mobile-dev-sidecar-conversation-id" content="${escapeHtmlAttr(convId)}">`);
      if (isRootGet && metaTags.length > 0 && (proxyRes.statusCode || 200) === 200) {
        const chunks = [];
        proxyRes.on("data", chunk => chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
        proxyRes.on("end", () => {
          const rawHtml = Buffer.concat(chunks).toString("utf8");
          const injected = metaTags.map(tag => `  ${tag}`).join("\n");
          const html = rawHtml.replace("<head>", `<head>\n${injected}`);
          delete resHeaders["content-length"];
          delete resHeaders["transfer-encoding"];
          res.writeHead(200, resHeaders);
          res.end(html);
        });
        proxyRes.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        return;
      }
      res.writeHead(proxyRes.statusCode || 200, resHeaders);
      proxyRes.pipe(res);
    },
  );

  let clientAborted = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      clientAborted = true;
      proxyReq.destroy();
    }
  });

  proxyReq.on("error", async err => {
    if (clientAborted || res.destroyed) return;
    const isTrulyDead = err?.code === "ECONNREFUSED" || !isPidAlive(state.pid);
    if (isTrulyDead) {
      deadUrls.add(state.url);
      if (state.filePath) {
        await unlink(state.filePath).catch(() => {});
        if (state.filePath === STANDALONE_STATE_FILE) {
          clearStandaloneChild();
        }
      }
    }
    if (!res.headersSent) {
      const hasSession = Boolean(req.headers["mcp-session-id"]);
      if (canRetry && !hasSession) {
        const nextState = await ensureBackend();
        if (nextState) {
          proxyHttpRequest(req, res, body, nextState, urlObj, setCookie, false);
          return;
        }
      }
      if (urlObj.pathname === "/mcp" || urlObj.pathname === "/context") {
        void ensureBackend().catch(() => {});
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        void ensureBackend().catch(() => {});
        sendWaitingHtml(res, "Reconnecting Mobile Dev...", setCookie, req.method);
        return;
      }
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end(`Mobile Dev sidecar proxy error: ${err.message}`);
  });

  if (body.length > 0) proxyReq.write(body);
  proxyReq.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const auth = verifyRequestToken(req, urlObj);
    if (req.method !== "GET" && req.method !== "HEAD" && !auth.valid) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden: Invalid or missing Antigravity sidecar token.");
      return;
    }

    if (urlObj.pathname === "/api/status") {
      const now = Date.now();
      for (const entry of activeSessions.values()) {
        entry.lastBrowserSeen = now;
      }
      const state = await getActiveBackend();
      const stateUrl = state ? new URL(state.url) : null;
      const target = {};
      if (stateUrl) {
        for (const key of ["platform", "kind", "deviceId", "workspaceTool", "appIntelScreen"]) {
          const value = stateUrl.searchParams.get(key);
          if (value !== null) target[key] = value;
        }
      }
      const tool = stateUrl?.searchParams.get("tool") || "mobile_open_simulator";
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({
        status: state ? "ok" : "starting",
        pid: state?.pid ?? null,
        updatedAt: state?.updatedAt ?? null,
        tool,
        target,
        canSendMessage: CAN_SEND_MESSAGE,
      }));
      return;
    }

    if (urlObj.pathname === "/api/send-message") {
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
      }
      if (!CAN_SEND_MESSAGE) {
        res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Antigravity agent API is unavailable." }));
        return;
      }
      const rawBody = await readRequestBuffer(req, MAX_SEND_MESSAGE_BYTES);
      if (rawBody === null) {
        res.writeHead(413, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Message is too large." }));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(rawBody.toString("utf8"));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Invalid JSON body." }));
        return;
      }
      const conversationId = validConversationId(parsed?.conversationId || DEFAULT_CONVERSATION_ID);
      const message = typeof parsed?.message === "string" ? parsed.message.trim() : "";
      const title = typeof parsed?.title === "string" ? parsed.title.trim().slice(0, 200) : "";
      if (!conversationId || !message) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: !conversationId ? "Missing or invalid conversationId." : "Message cannot be empty." }));
        return;
      }
      try {
        const projectId = await resolveProjectId(conversationId);
        const args = ["send-message"];
        if (title) args.push("--title", title);
        args.push(conversationId, message);
        const result = await execAgentApi(args, { projectId, timeout: 8_000 });
        if (result && typeof result.error === "string" && result.error) {
          res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify({ error: result.error }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
        const detail = (stderr || err?.message || "Failed to send message via agentapi.").slice(0, 400);
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: detail }));
      }
      return;
    }

    if (urlObj.pathname === "/api/close-session" && req.method === "POST") {
      const rawBody = await readRequestBuffer(req);
      let sessionId = null;
      try {
        const parsed = JSON.parse(rawBody.toString("utf8"));
        if (typeof parsed?.sessionId === "string") sessionId = parsed.sessionId;
      } catch {}
      if (sessionId) {
        const entry = activeSessions.get(sessionId);
        const backendUrl = entry?.backendUrl ?? (await getActiveBackend())?.url;
        closeBackendSession(sessionId, backendUrl);
      }
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    const body = await readRequestBuffer(req);
    let state = await getActiveBackend();
    if (!state) {
      if (urlObj.pathname === "/" || urlObj.pathname === "/index.html") {
        const pending = ensureBackend();
        state = await Promise.race([pending, new Promise(r => setTimeout(() => r(null), 1500))]);
      } else {
        state = await ensureBackend();
      }
    }
    if (!state) {
      if (urlObj.pathname === "/mcp" || urlObj.pathname === "/context") {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      sendWaitingHtml(res, "Starting Mobile Dev backend...", auth.fromQuery, req.method);
      return;
    }

    proxyHttpRequest(req, res, body, state, urlObj, auth.fromQuery);
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end(`Internal Server Error: ${err.message}`);
  }
});

const keepAliveTimer = setInterval(async () => {
  if (activeSessions.size === 0) return;
  const state = await getActiveBackend();
  if (!state) return;
  const now = Date.now();
  const panelUrl = new URL(state.url);
  const payload = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
  for (const [sessionId, entry] of activeSessions) {
    if (entry.backendUrl !== state.url) {
      activeSessions.delete(sessionId);
      continue;
    }
    if (now - entry.lastBrowserSeen > MAX_BROWSER_UNSEEN_MS) {
      closeBackendSession(sessionId, entry.backendUrl);
      continue;
    }
    const req = http.request(
      {
        hostname: panelUrl.hostname,
        port: Number(panelUrl.port),
        path: `${panelUrl.pathname}mcp`,
        method: "POST",
        headers: {
          host: panelUrl.host,
          origin: panelUrl.origin,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": sessionId,
          "content-length": Buffer.byteLength(payload),
        },
      },
      res => {
        if (res.statusCode === 404) activeSessions.delete(sessionId);
        res.resume();
      },
    );
    req.on("error", () => {});
    req.end(payload);
  }
}, 60_000);
keepAliveTimer.unref();

server.listen(PORT, "127.0.0.1", () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
  console.error(`[mobile-dev-sidecar] Listening on http://127.0.0.1:${actualPort}`);
});

function shutdown() {
  if (standaloneChild && !standaloneChild.killed) {
    try { standaloneChild.kill("SIGTERM"); } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
