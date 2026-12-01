import { Rpc } from "@opencode/plugin/rpc";

const sessionID = { type: "string", minLength: 1 } as const;
const url = { type: "string" } as const;

export const MobileDev = Rpc.define({
  id: "mobile-dev",
  methods: {
    open: {
      input: { type: "object", properties: { sessionID }, required: ["sessionID"], additionalProperties: false },
      output: { type: "object", properties: { url }, required: ["url"], additionalProperties: false },
    },
  },
  events: {
    opened: {
      schema: { type: "object", properties: { sessionID, url }, required: ["sessionID", "url"], additionalProperties: false },
    },
  },
});

/** Only navigate to a private page issued by the local Mobile Dev runtime. */
export function panelUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const url = URL.parse(value);
  if (url?.protocol === "http:" && url.hostname === "127.0.0.1" && url.port &&
      !url.username && !url.password && /^\/[\w-]{32}\/$/.test(url.pathname)) return url.href;
}
