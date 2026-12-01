import { z } from "zod";

const encoded = z.string().max(8 * 1024 * 1024);
export const streamClassSchema = z.enum(["uhd-10bit", "uhd-8bit", "hd-10bit", "hd-8bit", "sd-10bit", "sd-8bit"]);
export type StreamClass = z.infer<typeof streamClassSchema>;
export const iosVideoBatchSchema = z.object({
  generation: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative(),
  dropped: z.number().int().nonnegative(),
  configuration: z.object({
    revision: z.number().int().positive(), width: z.number().int().min(1).max(8192), height: z.number().int().min(1).max(8192),
    codec: z.string().regex(/^hvc1\.[ABC]?\d+\.[A-F0-9]+\.[LH]\d+(?:\.[A-F0-9]+)*$/), description: encoded,
    // 8 for SDR, 10 for the Main10 stream of a 4K HDR Apple TV; absent from older plugin servers.
    bitDepth: z.number().int().min(8).max(16).optional(),
    // A bounded resolution and depth label, for example `uhd-10bit`.
    streamClass: streamClassSchema.optional(),
  }).optional(),
  frames: z.array(z.object({ sequence: z.number().int().positive(), data: encoded, timestamp: z.number().finite().nonnegative(), key: z.boolean() })).max(8),
});
export type IosVideoBatch = z.infer<typeof iosVideoBatchSchema>;
