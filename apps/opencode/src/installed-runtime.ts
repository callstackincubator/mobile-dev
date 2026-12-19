import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const serverFile = "server.mjs";

export async function installedRuntime(packageRoot: URL, cache = join(homedir(), "Library", "Caches", "mobile-dev", "opencode")) {
  const local = new URL(`runtime/${serverFile}`, packageRoot);
  const metadata = await readFile(new URL("runtime.json", packageRoot), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (metadata === undefined) return local;

  const { sha256, platform, arch } = JSON.parse(metadata);
  if (platform !== process.platform || arch !== process.arch) {
    throw new Error(`This Mobile Dev package requires ${platform} ${arch}.`);
  }
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("The Mobile Dev runtime manifest has an invalid checksum.");
  }
  const target = join(cache, sha256);
  const entry = join(target, serverFile);
  const complete = () => access(entry).then(() => true, () => false);
  if (await complete()) return pathToFileURL(entry);

  const archive = fileURLToPath(new URL("runtime.tar.gz", packageRoot));
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest("hex") !== sha256) throw new Error("The Mobile Dev runtime archive failed its checksum.");

  await mkdir(cache, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(cache, ".staging-"));
  try {
    // The Git package is trusted code. Its archive also carries the bundled
    // node_modules and internal bin symlinks, which npm would omit from a package.
    await run("/usr/bin/tar", ["-xzf", archive, "-C", staging, "--no-same-owner"]);
    await access(join(staging, serverFile));
    try { await rename(staging, target); }
    catch (error) {
      if (!await complete()) throw error; // Another plugin instance may have installed it.
    }
    return pathToFileURL(entry);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
