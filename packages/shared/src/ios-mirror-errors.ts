import { ExpectedOperationError } from "./error-reporting.ts";

/** Marks a native startup error as an Apple TV display service that refused the screen stream. */
export const DISPLAY_REJECTED_PREFIX = "display-rejected:";

/** Whether a mirror startup error means the display service rejected the stream, so the panel may degrade to screenshots. */
export function isDisplayRejection(message: string): boolean { return message.startsWith(DISPLAY_REJECTED_PREFIX); }

/** The device's own reason for a display rejection, without the marker. */
export function displayRejectionDetail(message: string): string { return message.startsWith(DISPLAY_REJECTED_PREFIX) ? message.slice(DISPLAY_REJECTED_PREFIX.length).trim() : message; }

export const APPLE_TV_NO_TOUCH = "An Apple TV has no touchscreen. Use remote presses instead of touch.";

export class IosMirrorInputBusyError extends ExpectedOperationError {
  constructor() { super("invalid_input", "Another panel is currently touching this iPhone."); }
}
