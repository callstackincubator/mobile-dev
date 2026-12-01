import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { serverBundleBanner } from "../../../tooling/server-bundle.mjs";
import { assertBuildEnvironment, telemetryBuildEnvironment } from "../../../tooling/telemetry-build.mjs";

export async function packageOpenCode(runtime, output, { release = false } = {}) {
  const version = JSON.parse(await readFile("package.json", "utf8")).version;
  await access(`${runtime}/server.mjs`).catch(() => {
    throw new Error("Build the Mobile Dev runtime before packaging for OpenCode.");
  });
  if (release) {
    if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("OpenCode releases are built on Apple Silicon macOS.");
    await assertBuildEnvironment(runtime, "release");
  }

  await mkdir(output, { recursive: true });
  await copyFile("LICENSE", `${output}/LICENSE`);
  if (release) {
    const archive = resolve(output, "runtime.tar.gz");
    execFileSync("/usr/bin/tar", ["-czf", archive, "-C", runtime, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    await writeFile(`${output}/runtime.json`, JSON.stringify({
      platform: process.platform, arch: process.arch, sha256: hash.digest("hex"),
    }, null, 2) + "\n");
    await copyFile(`${runtime}/telemetry-environment.json`, `${output}/telemetry-environment.json`);
  } else {
    await cp(runtime, `${output}/runtime`, { recursive: true, verbatimSymlinks: true });
  }
  await cp("apps/opencode/skills", `${output}/skills`, { recursive: true });
  for (const skill of ["agent-device", "mobile-dev-testing"]) {
    await cp(`packages/skills/${skill}`, `${output}/skills/${skill}`, { recursive: true });
  }
  await Promise.all([
    build({
      entryPoints: ["apps/opencode/src/server.ts"],
      outfile: `${output}/server.js`,
      bundle: true, format: "esm", platform: "node", target: "node22",
      banner: { js: serverBundleBanner },
    }),
    // This GUI uses no JSX. OpenCode supplies these shared modules in the window.
    build({
      entryPoints: ["apps/opencode/src/gui.ts"],
      outfile: `${output}/gui-experimental.cjs`,
      bundle: true, format: "cjs", platform: "browser", target: "chrome120",
      external: ["@opencode/plugin/gui", "@opencode/plugin/gui/browser", "@opencode/plugin/rpc"],
    }),
  ]);
  await writeFile(`${output}/package.json`, JSON.stringify({
    name: "mobile-dev-opencode", version, private: true, type: "module",
    exports: { ".": "./server.js", "./gui-experimental": "./gui-experimental.cjs" },
    ...(release && {
      os: ["darwin"], cpu: ["arm64"], engines: { node: ">=22.19.0" },
      files: ["server.js", "gui-experimental.cjs", "skills", "runtime.json", "runtime.tar.gz", "telemetry-environment.json"],
    }),
  }, null, 2) + "\n");
  return version;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const release = telemetryBuildEnvironment() === "release";
  const output = release ? "release/opencode/channel" : "release/opencode/mobile-dev";
  await rm(output, { recursive: true, force: true });
  const version = await packageOpenCode("dist", output, { release });
  if (release) {
    const archive = resolve(`release/mobile-dev-${version}-opencode-darwin-arm64.zip`);
    await rm(archive, { force: true });
    execFileSync("zip", ["-0qr", archive, "."], { cwd: output });
    execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
    console.log(`Packaged ${basename(archive)}.`);
  }
  console.log(`Built the OpenCode plugin in ${resolve(output)}.`);
}
