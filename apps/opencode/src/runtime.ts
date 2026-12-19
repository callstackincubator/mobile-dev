import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ListRootsRequestSchema, type CallToolResult, type ContentBlock, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BROWSER_CARDS_CAPABILITY } from "@mobile-dev/shared/browser-cards.ts";
import { BROWSER_MESSAGE_CAPABILITY, BrowserMessageRequestSchema } from "@mobile-dev/shared/browser-message.ts";

export async function connectRuntime(node: string, entry: URL, directory: string, version: string, sendMessage?: (text: string, signal: AbortSignal) => Promise<void>) {
  const transport = new StdioClientTransport({
    command: node,
    args: [fileURLToPath(entry)],
    cwd: directory,
    env: { ...process.env, MOBILE_DEV_PANEL: "browser" } as Record<string, string>,
    stderr: "inherit",
  });
  const client = new Client({ name: "OpenCode", version }, {
    capabilities: {
      roots: {},
      experimental: { [BROWSER_CARDS_CAPABILITY]: {}, ...(sendMessage && { [BROWSER_MESSAGE_CAPABILITY]: {} }) },
    },
  });
  client.setRequestHandler(
    // Roots let Testing Studio select the same project as the session.
    ListRootsRequestSchema,
    () => ({ roots: [{ uri: pathToFileURL(directory).href }] }),
  );
  if (sendMessage) client.setRequestHandler(BrowserMessageRequestSchema, async ({ params }, { signal }) => {
    await sendMessage(params.text, signal);
    return {};
  });
  try {
    await client.connect(transport, { timeout: 15_000 });
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function listTools(client: Client) {
  const catalog: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools({ cursor });
    catalog.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return catalog.filter(tool => {
    const visibility = (tool._meta?.ui as { visibility?: string[] } | undefined)?.visibility;
    return !visibility || visibility.includes("model");
  });
}

export async function callTool(client: Client, name: string, input: Record<string, unknown>, signal: AbortSignal) {
  return await client.callTool({ name, arguments: input }, undefined, {
    signal, timeout: 15 * 60_000, resetTimeoutOnProgress: true,
  }) as CallToolResult;
}

function media(data: string, mime: string) {
  return { type: "file" as const, uri: `data:${mime};base64,${data}`, mime };
}

function contentBlock(part: ContentBlock) {
  switch (part.type) {
    case "text": return { type: "text" as const, text: part.text };
    case "image":
    case "audio": return media(part.data, part.mimeType);
    case "resource_link": return { type: "text" as const, text: part.uri };
    case "resource": {
      const resource = part.resource;
      if ("text" in resource) return { type: "text" as const, text: resource.text };
      if (resource.mimeType) return media(resource.blob, resource.mimeType);
      return { type: "text" as const, text: resource.uri };
    }
  }
}

export function toolResult(result: CallToolResult, panelInstructions?: string) {
  const content = result.content.filter(part => part.type !== "text" || part.text !== panelInstructions).map(contentBlock);
  const { browserPanel: _privateLink, ...output } = result.structuredContent ?? {};
  if (result.structuredContent && !content.some(part => part.type === "text")) {
    content.push({ type: "text", text: JSON.stringify(output) });
  }
  return { content, output: result.structuredContent ? output : undefined };
}
