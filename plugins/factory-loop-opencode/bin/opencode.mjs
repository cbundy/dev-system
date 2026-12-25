#!/usr/bin/env node
// The OpenCode server at the version that ../package.json pins.
//
//   node plugins/factory-loop-opencode/bin/opencode.mjs             prints its path; exit 1 when it is not installed
//   node plugins/factory-loop-opencode/bin/opencode.mjs --install   installs it first, when it is not
//
// The server is one file, in one package for each kind of machine (@opencode/cli-linux-x64), and it needs
// nothing beside it: it gives a plugin its own copy of @opencode/plugin. So this fetches that one package,
// 129 MB, where an `npm install` of the three pinned packages brings 334, 1.4 GB in all. It is held
// to the checksum in package.json ("opencodeServer", npm's own: `npm view @opencode/cli-linux-x64@2.6.7
// dist.integrity`), and kept in the user's cache folder, one for every checkout.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pins = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const machine = `${process.platform}-${process.arch}`;

export const VERSION = pins.dependencies["@opencode/cli"];
export const INSTALL = "node plugins/factory-loop-opencode/bin/opencode.mjs --install";

const folder = () => path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "dev-system", `opencode-${VERSION}-${machine}`);

// installed: the server's path, or null when it is not installed.
export function installed() {
  const file = path.join(folder(), "opencode");
  return existsSync(file) ? file : null;
}

// install: the server's path, once it is installed. It appears there whole or not at all, so two at once do no harm.
export async function install() {
  const have = installed();
  if (have !== null) return have;
  const integrity = pins.opencodeServer[machine];
  if (integrity === undefined) throw new Error(`OpenCode ${VERSION} is not pinned for ${machine} (package.json opencodeServer has ${Object.keys(pins.opencodeServer).join(", ")})`);
  const name = `cli-${machine}`;
  const url = `https://registry.npmjs.org/@opencode/${name}/-/${name}-${VERSION}.tgz`;
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`${url}: HTTP ${reply.status}`);
  const packed = Buffer.from(await reply.arrayBuffer());
  const got = `sha512-${createHash("sha512").update(packed).digest("base64")}`;
  if (got !== integrity) throw new Error(`${url} is not the pinned file: ${got}, not ${integrity}`);
  const target = folder();
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = mkdtempSync(`${target}.`);
  try {
    writeFileSync(path.join(tmp, "package.tgz"), packed);
    const tar = spawnSync("tar", ["-xzf", "package.tgz", "package/bin/opencode"], { cwd: tmp, encoding: "utf8" });
    if (tar.status !== 0) throw new Error(`tar could not unpack ${name}: ${tar.stderr || tar.error}`);
    try {
      renameSync(path.join(tmp, "package", "bin"), target);
    } catch (err) {
      // another install was first
      if (!existsSync(path.join(target, "opencode"))) throw err;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return path.join(target, "opencode");
}

// by its real path, since Node leaves the links out of a module's own
if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv.includes("--install") ? await install() : installed();
  if (file === null) {
    console.error(`OpenCode ${VERSION} is not installed. Install it with: ${INSTALL}`);
    process.exit(1);
  }
  console.log(file);
}
