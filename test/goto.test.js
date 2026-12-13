// Go to Path: GOTO_SCRIPT run by the real sh on a scratch folder, and parseGoto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mkTmpSync } from "./tmp-helper.js";
import { GOTO_SCRIPT, parseGoto } from "../mods/filer-pro/lib/navigate.js";

const dir = fs.realpathSync(mkTmpSync("goto-"));
fs.mkdirSync(path.join(dir, "home/src/deep"), { recursive: true });
fs.writeFileSync(path.join(dir, "home/src/a b.md"), "x");
fs.symlinkSync(path.join(dir, "home/src"), path.join(dir, "link"));
const go = (typed, root = dir) => {
  const r = spawnSync("sh", ["-c", GOTO_SCRIPT, "goto", typed, root], { encoding: "utf8", env: { ...process.env, HOME: path.join(dir, "home") } });
  return parseGoto({ code: r.status, stdout: r.stdout, stderr: r.stderr });
};

test("GOTO_SCRIPT: absolute, relative to the root, ~ and ~/…, a trailing slash, .. ", () => {
  assert.deepEqual(go(`${dir}/home/src`), { folder: `${dir}/home/src`, file: null });
  assert.deepEqual(go("home/src/deep/"), { folder: `${dir}/home/src/deep`, file: null });
  assert.deepEqual(go("~"), { folder: `${dir}/home`, file: null });
  assert.deepEqual(go("~/src/deep/.."), { folder: `${dir}/home/src`, file: null });
});

test("GOTO_SCRIPT: a file gives its folder and name; a link stays as typed", () => {
  assert.deepEqual(go("~/src/a b.md"), { folder: `${dir}/home/src`, file: "a b.md" });
  assert.deepEqual(go("link/a b.md"), { folder: `${dir}/link`, file: "a b.md" });
  assert.deepEqual(go(`${dir}/link`), { folder: `${dir}/link`, file: null });
});

test("GOTO_SCRIPT: nothing there, and a relative path below a root that is gone", () => {
  assert.deepEqual(go("~/nope"), { error: "No such file or folder" });
  assert.deepEqual(go("nope", `${dir}/gone`), { error: "No such file or folder" });
  assert.deepEqual(go(`${dir}/home/src/deep`, `${dir}/gone`), { folder: `${dir}/home/src/deep`, file: null });
});

test("parseGoto: refusals and output it cannot read", () => {
  assert.deepEqual(parseGoto({ code: 3 }), { error: "No permission to open this folder" });
  assert.deepEqual(parseGoto({ code: 255, stdout: "", stderr: "ssh: connect to host box: refused\n" }), { error: "ssh: connect to host box: refused" });
  assert.deepEqual(parseGoto({ code: 0, stdout: "x\n/a" }), { error: "Cannot go to this path" });
  assert.deepEqual(parseGoto({ code: 0, stdout: "f\n/a" }), { error: "Cannot go to this path" });
  assert.deepEqual(parseGoto({ code: 0, stdout: "d\nrelative" }), { error: "Cannot go to this path" });
  assert.deepEqual(parseGoto(null), { error: "Cannot go to this path" });
});
