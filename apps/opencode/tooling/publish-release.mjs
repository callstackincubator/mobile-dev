import { access, cp, readFile } from "node:fs/promises";
import { publishBranch, publishFromCommandLine } from "../../../tooling/release-branch.mjs";

const name = "mobile-dev-opencode";
const manifestPath = "package.json";

export async function publishRelease(pluginDirectory, tag, remote, token) {
  const { name: packageName, version } = JSON.parse(await readFile(`${pluginDirectory}/${manifestPath}`, "utf8"));
  if (packageName !== name || typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || tag !== `v${version}`) {
    throw new Error("The OpenCode package must match the stable release tag.");
  }
  const telemetry = JSON.parse(await readFile(`${pluginDirectory}/telemetry-environment.json`, "utf8"));
  if (telemetry.environment !== "release") throw new Error("The OpenCode package requires a release build.");
  for (const file of ["server.js", "gui-experimental.cjs", "runtime.json", "runtime.tar.gz"]) {
    await access(`${pluginDirectory}/${file}`);
  }
  return publishBranch({
    branch: "release/opencode", version, remote, token, catalogPath: manifestPath, name,
    write: directory => cp(pluginDirectory, directory, { recursive: true }),
  });
}

await publishFromCommandLine(import.meta.url, ({ pluginDirectory, tag, remote, token }) => publishRelease(pluginDirectory, tag, remote, token));
