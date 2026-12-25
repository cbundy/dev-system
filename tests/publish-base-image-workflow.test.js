// Which tags publish-base-image.yml may push, by event and branch: its own scripts, run here with the event's
// variables and a stand-in for docker. No YAML parser: a step's script is cut out of the file by its name.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");

const ROOT = path.join(__dirname, "..");
const text = fs.readFileSync(path.join(ROOT, ".github", "workflows", "publish-base-image.yml"), "utf8");
const IMAGE = text.match(/^ {2}IMAGE: (.+)$/m)[1];
const VERSION = fs.readFileSync(path.join(ROOT, "images", "base", "VERSION"), "utf8").trim();
const SHA = "0123456789abcdef0123456789abcdef01234567";

// scriptOf: the `run: |` block of the step with this name
function scriptOf(name) {
  const step = text.slice(text.indexOf(`- name: ${name}\n`)).split(/\n {6}- /)[0];
  assert.ok(step.startsWith("- name: "), `no step "${name}"`);
  const run = step.match(/\n {8}run: \|\n((?: {10}.*\n?|\n)+)/);
  assert.ok(run, `the step "${name}" has no script`);
  return run[1].replace(/^ {10}/gm, "");
}

// publish: the three steps that decide what goes out, one after the other; what docker was told to push
function publish(t, event, ref, { tags } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-base-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "docker"), `#!/bin/sh\necho "$*" >> "${dir}/docker-calls"\n`, { mode: 0o755 });
  const step = (name, env = {}) => {
    const output = path.join(dir, "output");
    fs.writeFileSync(output, "");
    const r = spawnSync("bash", ["-eo", "pipefail", "-c", scriptOf(name)], {
      cwd: ROOT,
      encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, IMAGE, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: path.join(dir, "summary"), GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: SHA, ...env },
    });
    const said = fs.readFileSync(output, "utf8");
    const get = (key) => said.match(new RegExp(`^${key}<<EOF\\n([^]*?)\\nEOF$`, "m"))?.[1] ?? said.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1];
    return { status: r.status, out: r.stdout + r.stderr, get };
  };
  const meta = step("Compute version and tags");
  assert.equal(meta.status, 0, meta.out);
  const decided = step("Decide whether to push", { EVENT: event, VERSION });
  assert.equal(decided.status, 0, decided.out);
  const push = decided.get("push") === "true" ? step("Push image", { TAGS: tags ?? meta.get("tags") }) : null;
  const calls = path.join(dir, "docker-calls");
  const pushed = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").flatMap((l) => (l.startsWith("push ") ? [l.slice("push ".length)] : [])) : [];
  return { image: meta.get("image"), pushed, status: push?.status, out: push?.out };
}

const [major, minor] = VERSION.split(".");
const today = new Date().toISOString().slice(0, 10).replaceAll("-", "");
const RELEASE = [major, `${major}.${minor}`, VERSION, `${VERSION}-${today}`, "sha-0123456"].map((tag) => `${IMAGE}:${tag}`);

test("a dispatch on main, and the weekly refresh, push the release's tags", (t) => {
  for (const event of ["workflow_dispatch", "schedule"]) {
    const { image, pushed } = publish(t, event, "refs/heads/main");
    assert.equal(image, `${IMAGE}:${VERSION}`);
    assert.deepEqual(pushed, RELEASE);
  }
});

test("a dispatch from anywhere else pushes one tag, test-<short sha>, and tests that image", (t) => {
  for (const ref of ["refs/heads/opencode-port", "refs/heads/main-2", "refs/heads/feature/main", "refs/tags/v1.0.0"]) {
    const { image, pushed } = publish(t, "workflow_dispatch", ref);
    assert.deepEqual([image, pushed], [`${IMAGE}:test-0123456`, [`${IMAGE}:test-0123456`]]);
  }
});

test("the push itself refuses any other tag off main", (t) => {
  for (const tag of [VERSION, major, "latest", "sha-0123456", "test-0123456-2"]) {
    const { pushed, status, out } = publish(t, "workflow_dispatch", "refs/heads/opencode-port", { tags: `${IMAGE}:test-0123456\n${IMAGE}:${tag}` });
    assert.deepEqual([pushed, status], [[], 1]);
    assert.match(out, /Only main publishes a release/);
  }
});

test("a pull request pushes nothing", (t) => {
  const { image, pushed, status } = publish(t, "pull_request", "refs/pull/1/merge");
  assert.deepEqual([image, pushed, status], [`${IMAGE}:${VERSION}`, [], undefined]);
});

test("what is pushed is what every test job ran", () => {
  assert.match(text, /^ {2}push:\n {4}needs: \[build, test\]\n {4}if: needs\.build\.outputs\.push == 'true'$/m);
  assert.match(text, /TESTED: \$\{\{ needs\.build\.outputs\.image \}\}\n[^]*?run: images\/base\/test\/test\.sh "\$TESTED" "\$GROUP"/);
  // one place writes the tags, and one pushes
  assert.equal(text.match(/docker push/g).length, 1);
  assert.doesNotMatch(text, /^ +push: true$/m);
});
