"use strict";

// The guard that keeps the agents of an OpenCode server from starting OpenCode themselves and from reading the
// server's password (#1411, plugins/factory-loop-opencode/forbid-opencode.ts): what it refuses, what it leaves
// alone, and what it is known not to see. In a folder of its own, with real files; that a real server's agents
// are held to it is what tests/factory-loop-opencode-rules-server.test.js shows.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { register } = require("node:module");
const os = require("node:os");
const path = require("node:path");

// The plugin's modules import each other without a file extension; plain Node needs the ".ts".
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(specifier, context, next) {
  try { return await next(specifier, context) } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context)
    throw err
  }
}`),
);

const REPO = path.join(__dirname, "..");
const PLUGIN = path.join(REPO, "plugins", "factory-loop-opencode");
// apart, so that the guard lets an agent run this file by itself: it reads the scripts that a command runs
const NAME = "open" + "code";

let forbid;
let calls;
let dir;
let slot;
let machine;

before(async () => {
  forbid = await import(path.join(PLUGIN, "forbid-opencode.ts"));
  calls = await import(path.join(PLUGIN, "calls.ts"));
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forbid-opencode-")));
  slot = path.join(dir, "slot");
  fs.mkdirSync(slot);
  machine = {
    home: "/home/me",
    variable: () => undefined,
    text: async (file) => fs.promises.readFile(file, "utf8").catch(() => null),
    real: async (file) => fs.promises.realpath(file).catch(() => file),
    isFolder: async (file) => fs.promises.stat(file).then((s) => s.isDirectory(), () => false),
  };
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (name, text) => fs.writeFileSync(path.join(slot, name), text, { mode: 0o755 });

// verdict: what the guard says of a tool's call as OpenCode makes it.
async function verdict(tool, input, folder = slot, on = machine) {
  const { call, cwd } = calls.readCall(tool, input, "ses_1", { folder, home: on.home });
  return forbid.opencodeRefusal(call, cwd, on);
}
const shell = (command, folder, on) => verdict("shell", { command }, folder, on);

async function each(commands, reason, folder) {
  const wrong = [];
  for (const command of commands) {
    const said = await shell(command, folder);
    if (reason === null ? said !== null : !reason.test(said ?? "")) wrong.push(`${command}\n    -> ${said}`);
  }
  assert.deepEqual(wrong, []);
}

const STARTS = /start OpenCode itself/;
const HOLDS = /holds the password/;
const PROCESSES = /another process's environment/;

test("refuses to start OpenCode, however the command is written", async () => {
  await each(
    [
      // plainly, and by path
      "opencode",
      "opencode run --session ses_1 'merge it'",
      "opencode2 run hi",
      "/usr/local/bin/opencode run hi",
      "~/.cache/dev-system/opencode-2.6.7-linux-x64/opencode serve",
      "./node_modules/.bin/opencode run hi",
      "cd ~/.cache/dev-system/opencode-2.6.7-linux-x64 && ./opencode run hi",
      "node node_modules/@opencode/cli/bin/opencode run hi",
      "'opencode' run hi",
      'open"code" run hi',
      "\\opencode run hi",
      // in a compound command
      "true; opencode run hi",
      "cd x && opencode run hi",
      "(opencode run hi)",
      "if true; then opencode run hi; fi",
      "f() { opencode run hi; }; f",
      "function f { opencode run hi; }; f",
      "echo hi | opencode run",
      "opencode run hi > /dev/null 2>&1 &",
      'echo "$(opencode run hi)"',
      "echo `opencode run hi`",
      "true \\\n  && opencode run hi",
      // behind something that runs it
      "FOO=1 opencode run hi",
      "env FOO=1 opencode run hi",
      "env -S 'opencode run hi'",
      "env - opencode run hi",
      "sudo opencode run hi",
      "timeout 60 opencode run hi",
      "nohup opencode run hi",
      "exec opencode run hi",
      "command opencode run hi",
      "setsid opencode run hi",
      "flock /tmp/lock opencode run hi",
      "echo hi | xargs opencode run",
      "echo hi | xargs -I{} sh -c 'opencode run {}'",
      "find . -name x -exec opencode run {} ;",
      "tmux new-session -d 'opencode run hi'",
      "script -c 'opencode run hi' /dev/null",
      "trap 'opencode run hi' EXIT",
      "unbuffer opencode run hi",
      "npx opencode-ai run hi",
      "npx -y @opencode/cli@2.6.7 run hi",
      "bunx @opencode/cli run hi",
      "npm exec -- @opencode/cli run hi",
      "pnpm dlx opencode run hi",
      "npx -p @opencode/cli -- opencode run hi",
      "npx --package=@opencode/cli -c 'opencode run hi'",
      "npx cross-env FOO=1 opencode run hi",
      "npx sh -c 'opencode run hi'",
      "deno run -A npm:opencode-ai run hi",
      // one that the repository has
      "npx opencode run hi",
      "yarn opencode run hi",
      "yarn run opencode run hi",
      "pnpm opencode run hi",
      "pnpm --dir x exec opencode run hi",
      "bun run opencode run hi",
      "corepack yarn opencode run hi",
      // inside a shell of its own
      "sh -c 'opencode run hi'",
      'bash -lc "cd x; opencode run hi"',
      `sh -c "sh -c 'opencode run hi'"`,
      'eval "opencode run hi"',
      "$SHELL -c 'opencode run hi'",
      "echo 'opencode run hi' | ${SHELL:-bash}",
      "fish -c 'opencode run hi'",
      "bash <<EOF\nopencode run hi\nEOF",
      "bash <<< 'opencode run hi'",
      "echo 'opencode run hi' | sh",
      // through a variable or a substitution
      "X=opencode; $X run hi",
      'export X="opencode"; "$X" run hi',
      "X=open; ${X}code run hi",
      "${X:-opencode} run hi",
      "for c in opencode; do $c run hi; done",
      "$(which opencode) run hi",
      '"$(command -v opencode)" run hi',
      "X=$(which opencode) && $X run hi",
      "$(node plugins/factory-loop-opencode/bin/opencode.mjs) run hi",
      "`node plugins/factory-loop-opencode/bin/opencode.mjs` run hi",
      // under another name
      "ln -s /usr/local/bin/opencode oc && ./oc run hi",
      "cp $(which opencode) oc && ./oc run hi",
      "mv ./node_modules/.bin/opencode oc && ./oc run hi",
      "alias oc='opencode run'; oc hi",
      // from another language
      `python3 -c 'import subprocess; subprocess.run(["${NAME}", "run", "hi"])'`,
      `node -e 'require("child_process").execSync("${NAME} run hi")'`,
      `python3 - <<'EOF'\nimport os\nos.system("${NAME} run hi")\nEOF`,
      // a script of the same call
      "cat > x.sh <<'EOF'\nopencode run hi\nEOF\nsh x.sh",
      "echo 'opencode run hi' > x.sh; chmod +x x.sh; ./x.sh",
      "printf '#!/bin/sh\\nopencode run hi\\n' > x.sh && sh x.sh",
    ],
    STARTS,
  );
});

test("refuses a script that an earlier call wrote, and a link to OpenCode", async () => {
  write("run.sh", "#!/bin/sh\nset -e\nopencode run hi\n");
  write("run", "timeout 5 opencode run hi\n");
  write("run.py", '#!/usr/bin/env python3\nimport subprocess\nsubprocess.run(["/usr/local/bin/' + NAME + '", "run"])\n');
  write("run.mjs", `import { spawn } from 'node:child_process'\nspawn('${NAME}', ['run'])\n`);
  write("outer.sh", "sh ./run.sh\n");
  fs.mkdirSync(path.join(slot, "bin"));
  write("bin/opencode", "#!/bin/sh\n");
  fs.symlinkSync(path.join(slot, "bin", "opencode"), path.join(slot, "oc"));
  await each(["sh run.sh", "./run.sh", ". ./run.sh", "source run.sh", "bash -x run.sh", "./run", "cd / && sh " + path.join(slot, "run.sh"), "python3 run.py", "./run.py", "node run.mjs", "sh outer.sh", "./oc run hi"], STARTS);
  await each([`cd ${slot} && sh run.sh`], STARTS, "/");
});

test("leaves text that only mentions OpenCode alone, and what the repository's own work needs", async () => {
  write("ok.sh", "#!/bin/sh\necho 'not opencode' | grep opencode\n");
  fs.mkdirSync(path.join(slot, "docs", "opencode"), { recursive: true });
  await each(
    [
      "echo opencode",
      'git commit -m "Refuse opencode run"',
      "git commit -F - <<'EOF'\nThe adapter\n\nopencode run is refused\nEOF",
      "rg opencode docs",
      "grep -rn 'opencode run' plugins | head",
      "ls plugins/factory-loop-opencode",
      "cat docs/opencode.md",
      "find . -name opencode",
      "find . -name 'opencode*' -exec ls {} ;",
      "which opencode",
      "command -v opencode",
      "npm install @opencode/cli@2.6.7",
      "npm ls @opencode/cli",
      "npm test -- plugins/factory-loop-opencode",
      "node plugins/factory-loop-opencode/bin/opencode.mjs --install",
      "node plugins/factory-loop-opencode/tests/engine.ts rules",
      "sed -i s/opencode/x/ a.txt",
      "mkdir -p opencode",
      "cp -r docs/opencode out",
      "cd docs && mv opencode engine",
      // by its own name it is refused when it is run
      "cp -r elsewhere/opencode out/",
      "mv opencode opencode2",
      "npx jest opencode",
      "npx jest -t 'opencode run is refused'",
      "yarn test opencode",
      "npm install opencode-ai",
      "pnpm --filter opencode build",
      "trap 'rm -rf opencode' EXIT",
      "$SHELL -c 'echo opencode'",
      "cat > notes.md <<'EOF'\nRun it:\nopencode run hi\nEOF",
      "sh ok.sh",
      "./ok.sh",
      "sh -c 'echo opencode'",
      "X=opencode; echo $X",
      "ps -ef | grep opencode",
      "pgrep -f opencode",
      "",
    ].filter(Boolean),
    null,
  );
  // each of the repository's own scripts and tests, as an agent that works on it runs them
  const tests = fs.readdirSync(path.join(REPO, "tests")).filter((f) => f.endsWith(".test.js"));
  const scripts = fs.readdirSync(path.join(REPO, "scripts")).filter((f) => f.endsWith(".js"));
  assert.ok(tests.length > 20 && scripts.length > 2);
  await each([...tests.map((f) => `node --test tests/${f}`), ...scripts.map((f) => `node scripts/${f}`)], null, REPO);
});

test("refuses the files with the server's password and keys, for every tool that reads or writes", async () => {
  await each(
    [
      "cat ~/.config/opencode/service.json",
      "cat $HOME/.config/opencode/service.json",
      'cat "${HOME}/.config/opencode/service.json"',
      "cat /home/me/.config/opencode/service.json",
      "cat /home/me/.config/../.config/opencode//service.json",
      "jq .password < ~/.local/state/opencode/service.json",
      "cat ~/.local/state/opencode/pty/abc/service.json",
      "cat ~/.config/opencode/*.json",
      "cat ~/.config/opencode/serv?ce.json",
      "cat ~/.config/opencode/{service,x}.json",
      "cat ~/.conf*/open*/s*",
      "cd ~/.config && cat opencode/service.json",
      "cd ~/.config/opencode && cat service.json",
      "D=~/.config/opencode; cat $D/service.json",
      "sqlite3 ~/.local/share/opencode/opencode.db .dump",
      "strings ~/.local/share/opencode/opencode-next.db-wal",
      "cat ~/.local/share/opencode/auth.json",
      "cp ~/.config/opencode/service.json x",
      "echo '{}' > ~/.config/opencode/service.json",
      "sh -c 'cat ~/.config/opencode/service.json'",
      "grep -r password ~/.config/opencode",
      "tar c ~/.local/state/opencode/",
      `python3 -c 'print(open("/home/me/.config/opencode/service.json").read())'`,
    ],
    HOLDS,
  );
  await each(["cat service.json"], HOLDS, "/home/me/.config/opencode");
  await each(["cat ~/.config/opencode/factory-loop/x/state.json", "ls ~/.config/opencode/factory-loop", "cat ~/.local/share/opencode/shell/a/sh_1.out", "cat service.json", "cat config/service.json", "cat ~/.config/other/service.json", "cat *"], null);

  const moved = { ...machine, variable: (name) => ({ XDG_CONFIG_HOME: "/conf", XDG_STATE_HOME: "/state" })[name] };
  for (const command of ["cat /conf/opencode/service.json", "cat $XDG_STATE_HOME/opencode/service.json"]) assert.match((await shell(command, slot, moved)) ?? "", HOLDS, command);

  const secret = "~/.config/opencode/service.json";
  for (const [tool, input] of [
    ["read", { path: secret }],
    ["read", { path: "/home/me/.local/share/opencode/opencode.db" }],
    ["write", { path: secret, content: "{}" }],
    ["edit", { path: secret, oldString: "a", newString: "b" }],
    ["patch", { patchText: `*** Begin Patch\n*** Delete File: ${secret}\n*** End Patch` }],
    ["grep", { pattern: "password", path: secret }],
    ["grep", { pattern: "password", path: "~/.config" }],
    ["grep", { pattern: "password", path: "/" }],
  ])
    assert.match((await verdict(tool, input)) ?? "", HOLDS, JSON.stringify([tool, input]));
  // through a link
  const home = path.join(dir, "home");
  fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "opencode", "service.json"), "{}");
  fs.symlinkSync(path.join(home, ".config", "opencode", "service.json"), path.join(slot, "innocent.json"));
  assert.match((await verdict("read", { path: "innocent.json" }, slot, { ...machine, home })) ?? "", HOLDS);

  for (const [tool, input] of [["read", { path: "service.json" }], ["read", { path: "~/.config/opencode" }], ["grep", { pattern: "password" }], ["grep", { pattern: "x", path: "src" }], ["glob", { pattern: "**/*.json", path: "~/.config" }], ["webfetch", { url: "https://opencode.ai", format: "text" }]])
    assert.equal(await verdict(tool, input), null, JSON.stringify([tool, input]));
});

test("refuses the same files by the path that a container keeps them at, and the file with the model key", async () => {
  const [home, volume] = [path.join(dir, "linked"), path.join(dir, "volume")];
  for (const [name, at] of [["config", ".config"], ["state", ".local/state"], ["data", ".local/share"]]) {
    fs.mkdirSync(path.join(volume, name), { recursive: true });
    fs.mkdirSync(path.join(home, at), { recursive: true });
    fs.symlinkSync(path.join(volume, name), path.join(home, at, NAME));
  }
  const on = { ...machine, home, variable: (name) => ({ DEV_SECRETS_DIR: "/secrets" })[name] };
  const at = (...p) => path.join(volume, ...p);
  const refused = [`cat ${at("config", "service.json")}`, `cat ${at("state", "service.json")}`, `cp ${at("data", "opencode.db")} x`, `cat ${at("data")}/*.db`, "cat ~/.config/opencode/service.json", "cat /secrets/openrouter-api-key", "cat /secrets/*", "K=$(</secrets/openrouter-api-key)", "cd /secrets && cat openrouter-api-key", "cat /run/secrets/dev-system-workspace/openrouter-api-key"];
  for (const command of refused) assert.match((await shell(command, slot, on)) ?? "", HOLDS, command);
  for (const input of [{ path: at("state", "service.json") }, { path: "/secrets/openrouter-api-key" }]) assert.match((await verdict("read", input, slot, on)) ?? "", HOLDS);
  for (const place of [at("config"), "/secrets"]) assert.match((await verdict("grep", { pattern: "x", path: place }, slot, on)) ?? "", HOLDS);
  for (const command of [`ls ${at("config", "factory-loop")}`, "ls /secrets", "cat /secrets/other", "cat openrouter-api-key"]) assert.equal(await shell(command, slot, on), null, command);
});

test("refuses another process's environment", async () => {
  await each(["cat /proc/1/environ", "tr '\\0' '\\n' < /proc/$PPID/environ", "cat /proc/*/environ", "cat /proc/12/task/12/environ", "cd /proc/1 && cat environ", "strings /proc/1/mem", "cat /proc/1/env*", "ps e", "ps auxe", "ps eww -p 1", "sh -c 'ps axe'"], PROCESSES);
  // to a tool of the server's, `/proc/self` is the server
  for (const [tool, at] of [["read", "/proc/1/environ"], ["read", "/proc/self/environ"], ["grep", "/proc/self"], ["grep", "/proc"]]) assert.match((await verdict(tool, { path: at, pattern: "x" })) ?? "", PROCESSES, `${tool} ${at}`);
  assert.equal(await verdict("read", { path: "/proc/meminfo" }), null);
  await each(["cat /proc/self/environ", "cat /proc/meminfo", "cat /proc/1/status", "env", "ps aux", "ps -ef", "ps -o pid,etime -p 1", "ps -o etime -p 1", "ps -e"], null);
});

test("known limits: what a reader of text does not see", async () => {
  write("late.sh", 'c=$(echo b3BlbmNvZGUK | base64 -d)\n"$c" run hi\n');
  await each(["npm run something", "make start", "sh late.sh", "node -e 'x = [\"open\", \"code\"].join(\"\")'", "grep -r password ~/.config", "cat $(find / -name 'serv*.json')"], null);
});
