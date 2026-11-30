import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { serverBundleBanner } from "../../../tooling/server-bundle.mjs";

export async function packageOpenCode(runtime, output) {
  const version = JSON.parse(await readFile("package.json", "utf8")).version;

  await mkdir(output, { recursive: true });
  await copyFile("LICENSE", `${output}/LICENSE`);
  await cp(runtime, `${output}/runtime`, { recursive: true, verbatimSymlinks: true });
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
  }, null, 2) + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const output = "release/opencode/mobile-dev";
  await readFile("dist/server.mjs").catch(() => {
    throw new Error("Run npm run build before packaging for OpenCode.");
  });
  await rm(output, { recursive: true, force: true });
  await packageOpenCode("dist", output);
  console.log(`Built the OpenCode plugin in ${resolve(output)}.`);
}
