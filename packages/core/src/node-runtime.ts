import { ExpectedOperationError } from "@mobile-dev/shared/error-reporting.ts";

export const builtInNodeMessage = "Mobile Dev cannot start its device streaming and control runtimes in Claude's built-in Node.js. Install Node.js 22.19 or later, turn off \"Use built-in Node.js for MCP\" in Claude's Settings > Extensions > Advanced settings, then fully restart Claude.";

/**
 * Whether the server runs inside an Electron helper instead of Node.js, as Claude Desktop's
 * "Use built-in Node.js for MCP" does. That helper refuses to start itself as a Node.js
 * child, so none of the runtimes below can start.
 */
export function inBuiltInNode() {
  return process.versions.electron !== undefined;
}

/** The Node.js binary that starts Mobile Dev's own Node subprocesses: this process's binary. */
export function nodeExecutable(): string {
  if (inBuiltInNode()) throw new ExpectedOperationError("unsupported_platform", builtInNodeMessage);
  return process.execPath;
}
