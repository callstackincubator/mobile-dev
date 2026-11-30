import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base, expect, type FrameLocator, type Page } from "@playwright/test";
import { OpenAIUiResourceMetadataSchema } from "@openai/mcp-extensions/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult, JSONRPCMessage, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { SimulatorDevice } from "../../packages/shared/src/protocol.ts";
import { HOSTS, type Target, type Theme } from "./profiles.ts";

declare global {
  interface Window {
    /** The Mac page's entry points for the native sidebar, from apps/mac/web/main.tsx. */
    mobileDevShell?: { selectTool(tool: string | null): void };
    /** Where Swift delivers the server's messages, from apps/mac/web/mac-bridge.ts. */
    __mobileDevReceive?: (message: JSONRPCMessage) => void;
  }
}

const root = resolve(import.meta.dirname, "../..");
const build = join(root, ".host-tests");
const HOST_ORIGIN = "https://host.test";

/** The real server a target ships, started over stdio in a throwaway home directory. */
export async function startServer(target: Target) {
  const home = await mkdtemp(join(tmpdir(), "mobile-dev-host-test-"));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(build, target, "server.mjs")], cwd: join(build, target), stderr: "pipe",
    // No device tools on PATH or in the home directory: the tests see no devices on any machine.
    env: {
      PATH: "/usr/bin:/bin", HOME: home, MOBILE_DEV_TELEMETRY: "off",
      MOBILE_DEV_E2E_RUNTIME: join(root, "packages/runtimes/e2e"),
      ...(process.platform === "win32" ? { PATH: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home } : {}),
      ...(target === "mac" ? { MOBILE_DEV_HOST: "mac" } : {}),
    },
  });
  const stderr: string[] = [];
  transport.stderr?.on("data", chunk => { stderr.push(String(chunk)); });
  return { transport, stderr, home, async close() { await transport.close(); await rm(home, { recursive: true, force: true }); } };
}

export const hasPanel = (server: { tools: { name: string; _meta?: Record<string, unknown> }[] }) =>
  server.tools.some(tool => tool.name === "mobile_open_workspace" && (tool._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri !== undefined);

type Inventory = { ios: SimulatorDevice[]; android: SimulatorDevice[] };

type Opened = { view: FrameLocator; result: CallToolResult };

type Fixtures = {
  target: Target;
  /** Errors the page or the view logged; tests assert this stays empty. */
  pageErrors: string[];
  /** An MCP client for the target's server, as the host's MCP client. */
  server: { client: Client; tools: Tool[] };
  /** Opens the view a tool renders, as an MCP Apps host would after the model calls it. */
  openView(tool: string, options?: { arguments?: Record<string, unknown>; theme?: Theme; displayMode?: "inline" | "fullscreen"; width?: number; initiallyHidden?: boolean; inventory?: Inventory }): Promise<Opened>;
  /** Loads the Mac app's page with a stand-in for the WebKit relay to its server. */
  openMac(options?: { theme?: Theme }): Promise<Page>;
};

export const test = base.extend<Fixtures>({
  target: ["claude", { option: true }],

  pageErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await use(errors);
  },

  server: async ({ target }, use) => {
    const server = await startServer(target);
    const host = HOSTS[target as keyof typeof HOSTS];
    const client = new Client({ name: host.clientName, version: "1" }, { capabilities: host.clientCapabilities });
    if (target === "codex") {
      // Codex adds the chat ID to both model-initiated and panel-initiated tool calls.
      const threadId = crypto.randomUUID();
      const callTool = client.callTool.bind(client);
      client.callTool = (params, ...options) => {
        const _meta = { ...params._meta, threadId };
        return callTool({ ...params, _meta }, ...options);
      };
    }
    try {
      await client.connect(server.transport);
      const { tools } = await client.listTools();
      await use({ client, tools });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : error}\n${server.stderr.join("")}`);
    } finally {
      await client.close();
      await server.close();
    }
  },

  openView: async ({ page, target, server }, use) => {
    const host = HOSTS[target as keyof typeof HOSTS];
    await page.route(`${HOST_ORIGIN}/**`, async route => {
      const name = new URL(route.request().url()).pathname.slice(1) || "host.html";
      await route.fulfill({ path: join(build, "harness", name) });
    });
    let inventory: Inventory | undefined;
    await page.exposeFunction("mcpRequest", (method: string, params: never) => {
      if (method === "resources/read") return server.client.readResource(params);
      const { name } = params as { name: string };
      if (inventory) {
        if (name === "mobile_list_ios_devices") return { content: [], structuredContent: { physicalDevices: [] } };
        if (name === "mobile_list_simulators" || name === "mobile_list_android_devices") {
          const devices = name === "mobile_list_simulators" ? inventory.ios : inventory.android;
          return { content: [], structuredContent: { connected: true, managed: false, baseUrl: "", devices } };
        }
      }
      return server.client.callTool(params);
    });
    await use(async (name, { arguments: args = {}, theme = "light", displayMode, width, initiallyHidden, inventory: devices } = {}) => {
      inventory = devices;
      const tool = server.tools.find(candidate => candidate.name === name);
      const uri = (tool?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
      if (uri === undefined) throw new Error(`${name} has no UI resource.`);
      const result = await server.client.callTool({ name, arguments: args }) as CallToolResult;
      const resource = await server.client.readResource({ uri });
      const html = (resource.contents[0] as { text: string }).text;
      await page.emulateMedia({ colorScheme: theme });
      if (width !== undefined) await page.setViewportSize({ width, height: page.viewportSize()!.height });
      const metadata = OpenAIUiResourceMetadataSchema.parse(resource.contents[0]._meta?.["openai/ui"]);
      const mode = displayMode ?? metadata.preferredDisplayMode;
      if (mode !== "inline" && mode !== "fullscreen") throw new Error(`Unsupported display mode for ${name}: ${mode}`);
      const context = host.context(theme, mode);
      const supported = context.availableDisplayModes?.filter(value => metadata.availableDisplayModes?.includes(value));
      if (!supported?.includes(mode)) throw new Error(`${name} cannot open in ${mode}`);
      context.availableDisplayModes = supported;
      context.containerDimensions = { ...page.viewportSize()! };
      await page.goto(`${HOST_ORIGIN}/host.html`);
      await page.evaluate(options => window.harness.open(options), {
        html, hostInfo: host.hostInfo, capabilities: host.capabilities, context, tool: { arguments: args, result }, initiallyHidden,
      });
      return { view: page.frameLocator("#view"), result };
    });
  },

  openMac: async ({ page, target }, use) => {
    const server = await startServer("mac");
    // Like the app's PageLoader, read the page over the connection the page then reuses.
    const loaded = Promise.withResolvers<string>();
    server.transport.onmessage = message => {
      if ("id" in message && message.id === "mac-initialize") {
        void server.transport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
        void server.transport.send({ jsonrpc: "2.0", id: "mac-page", method: "resources/read", params: { uri: "ui://mobile-dev/mac.html" } });
      } else if ("id" in message && message.id === "mac-page") {
        const result = "result" in message ? message.result as { contents?: { text?: string }[] } : undefined;
        const text = result?.contents?.[0]?.text;
        if (text === undefined) loaded.reject(new Error("The server returned no Mac page."));
        else loaded.resolve(text);
      }
    };
    await server.transport.start();
    await server.transport.send({ jsonrpc: "2.0", id: "mac-initialize", method: "initialize", params: {
      protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mobile-dev-mac-shell", version: "1" },
    } });
    const html = await loaded.promise;
    await page.route(`${HOST_ORIGIN}/**`, route => route.fulfill({ contentType: "text/html", body: html }));
    // Swift writes the page's messages to the server's stdin and evaluates each line it prints.
    server.transport.onmessage = message => { void page.evaluate(line => window.__mobileDevReceive?.(line), message as JSONRPCMessage).catch(() => {}); };
    await page.exposeFunction("macRelay", (text: string) => server.transport.send(JSON.parse(text)));
    await page.exposeFunction("macShell", () => {});
    await page.addInitScript(() => {
      const relay = window as unknown as { macRelay(text: string): void; macShell(message: unknown): void };
      Object.defineProperty(window, "webkit", { value: { messageHandlers: {
        mcp: { postMessage: (text: string) => relay.macRelay(text) },
        shell: { postMessage: (message: unknown) => relay.macShell(message) },
      } } });
    });
    try {
      await use(async ({ theme = "light" } = {}) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(`${HOST_ORIGIN}/mac.html`);
        return page;
      });
    } finally {
      await server.close();
    }
  },
});

export { expect };
