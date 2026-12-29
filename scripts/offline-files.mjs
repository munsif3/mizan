import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

/**
 * Tells the service worker which files make up this build, so it can store all of
 * them at once. Without the list, a screen never opened before is missing offline.
 */
export function offlineFiles() {
  let root = "";
  return {
    name: "mizan-offline-files",
    apply: "build",
    configResolved(config) {
      root = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const worker = join(root, "sw.js");
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      const files = entries
        .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !/\.(map|svg)$/.test(entry.name))
        .map((entry) => `/${relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/")}`)
        .filter((file) => file !== "/sw.js")
        .sort();
      const hash = createHash("sha256");
      for (const file of files) hash.update(file).update(await readFile(join(root, file)));
      await writeFile(worker, fillWorker(await readFile(worker, "utf8"), files, hash.digest("hex").slice(0, 12)));
    },
  };
}

export function fillWorker(source, files, version) {
  const filled = source
    .replace('const BUILD = "dev";', `const BUILD = ${JSON.stringify(version)};`)
    .replace("const FILES = [];", `const FILES = ${JSON.stringify(files)};`);
  if (!filled.includes(version) || !filled.includes(JSON.stringify(files))) throw new Error("public/sw.js no longer has the two lines the build fills in.");
  return filled;
}
