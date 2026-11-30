import { z } from "zod";

export const BROWSER_MESSAGE_CAPABILITY = "mobile-dev/browser-messages";
export const BrowserMessageRequestSchema = z.object({
  method: z.literal("mobile-dev/browser-message"),
  params: z.object({
    text: z.string().min(1).max(128_000),
  }),
});
export const BrowserMessageResultSchema = z.object({}).strict();
