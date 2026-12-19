import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Plugin, Skill } from "@opencode/plugin";
import { BROWSER_CARD_URL } from "@mobile-dev/shared/browser-cards.ts";
import { installedRuntime } from "./installed-runtime.ts";
import { MobileDev, panelUrl } from "./rpc.ts";
import { callTool, connectRuntime, listTools, toolResult } from "./runtime.ts";

const opensPanel = new Set(["mobile_open_simulator", "mobile_open_workspace", "mobile_open_app_intel"]);
const skillNames = ["mobile-dev", "agent-device", "mobile-dev-testing"];

async function readSkill(name: string): Promise<Skill.Info> {
  const path = fileURLToPath(new URL(`./skills/${name}/SKILL.md`, import.meta.url));
  const markdown = await readFile(path, "utf8");
  const match = /^---\r?\n[\s\S]*?^description: (.+)\r?\n[\s\S]*?^---\r?\n([\s\S]*)/m.exec(markdown);
  if (!match) throw new Error(`Invalid Mobile Dev skill: ${name}`);
  return {
    id: name as Skill.ID, name: name as Skill.Name, description: match[1], content: match[2], path: path as Skill.Info["path"],
  };
}

export default {
  id: "mobile-dev",
  async setup(ctx) {
    const runtime = await installedRuntime(new URL("./", import.meta.url));
    const node = typeof ctx.options.node === "string" ? ctx.options.node : "node";
    const start = (sendMessage?: (text: string, signal: AbortSignal) => Promise<void>) =>
      connectRuntime(node, runtime, ctx.location.directory, ctx.app.version, sendMessage);
    const discovery = await start();
    const tools = await listTools(discovery).finally(() => discovery.close());
    const skills = await Promise.all(skillNames.map(readSkill));
    await ctx.skill.transform(editor => {
      for (const skill of skills) if (!editor.get(skill.id)) editor.add(skill);
    });

    // Browser tabs publish screenshots, notes and selected devices to their MCP
    // process. A separate runtime per session keeps that context out of other chats.
    const clients = new Map<string, Promise<Client>>();
    const events = new AbortController();
    function clientFor(sessionID: string) {
      let connecting = clients.get(sessionID);
      if (!connecting) {
        connecting = start(async (text, signal) => {
          await assertSession(sessionID);
          await ctx.session.prompt({ sessionID, text }, { signal });
        });
        clients.set(sessionID, connecting);
        const forget = () => {
          if (clients.get(sessionID) === connecting) clients.delete(sessionID);
        };
        void connecting.then(client => { client.onclose = forget; }, forget);
      }
      return connecting;
    }

    async function closeSession(sessionID: string) {
      const connecting = clients.get(sessionID);
      clients.delete(sessionID);
      await (await connecting?.catch(() => undefined))?.close();
    }

    async function assertSession(sessionID: string) {
      const session = await ctx.session.get({ sessionID });
      if (session.location.directory !== ctx.location.directory) {
        throw new Error("Mobile Dev must open in the session’s own project.");
      }
    }

    const rpc = await ctx.rpc.register(MobileDev, {
      async open(input, { signal }) {
        const { sessionID } = input as { sessionID: string };
        // Reject stale or foreign session IDs before creating a local process.
        await assertSession(sessionID);
        const result = await callTool(await clientFor(sessionID), "mobile_open_simulator", {}, signal);
        const url = panelUrl((result.structuredContent?.browserPanel as { url?: unknown } | undefined)?.url);
        if (!url) throw new Error("The Mobile Dev runtime did not return a panel.");
        return { url };
      },
    });

    await ctx.tool.transform(editor => {
      editor.namespace({ name: "mobile_dev", description: "Local iOS and Android devices, app development, and testing." });
      for (const tool of tools) {
        editor.add({
          name: tool.name,
          description: tool.description ?? tool.name,
          input: tool.inputSchema,
          output: tool.outputSchema,
          options: { namespace: "mobile_dev", codemode: true },
          async execute(input, context) {
            const result = await callTool(await clientFor(context.sessionID), tool.name, input as Record<string, unknown>, context.signal);
            const opening = result.structuredContent?.browserPanel as { url?: unknown; instructions?: string } | undefined;
            const url = panelUrl(opensPanel.has(tool.name) ? opening?.url : result._meta?.[BROWSER_CARD_URL]);
            if (result.isError) {
              const text = result.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
              throw new Error(text || `${tool.name} failed.`);
            }
            if (url) await rpc.events.emit("opened", { sessionID: context.sessionID, url });
            return toolResult(result, opening?.instructions);
          },
        });
      }
    });

    void (async () => {
      for await (const event of ctx.event.subscribe({ types: ["session.deleted", "session.archived"], signal: events.signal })) {
        await closeSession(event.data.sessionID).catch(() => {});
      }
    })().catch(() => {});

    return async () => {
      events.abort();
      await Promise.allSettled(Array.from(clients.keys(), closeSession));
    };
  },
} satisfies Plugin.Plugin;
