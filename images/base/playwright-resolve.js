"use strict";
// The Playwright lookup fabriek-capture and fabriek-site-probe share: the current directory's
// node_modules, then the global npm root. Throws an Error with code 69 and a one-line reason when
// none is found. Loaded beside the command, else from the share dir.

const { execFileSync } = require("node:child_process");

function resolvePlaywright() {
  const roots = [process.cwd()];
  try {
    const g = execFileSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (g) roots.push(g);
  } catch {
    /* no npm or no global root */
  }
  for (const root of roots) {
    for (const name of ["playwright", "playwright-core"]) {
      try {
        return require(require.resolve(name, { paths: [root] }));
      } catch {
        /* try the next */
      }
    }
  }
  const e = new Error("Playwright is not installed (checked this checkout and the global npm root); add it and its Chromium to the repo's per-repo dev image - see images/base/README.md, section fabriek-capture");
  e.code = 69;
  throw e;
}

module.exports = { resolvePlaywright };
