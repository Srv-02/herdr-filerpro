// Go to Path suggestions (lib/pathsearch.js): the typed text, the listing and index scripts run by the real sh on a
// scratch folder, and the fuzzy ranking.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mkTmpSync } from "./tmp-helper.js";
import { parseTyped, GOTO_LIST_SCRIPT, GOTO_INDEX_SCRIPT, parseEntries, score, rank, listed, suggest, LIST_BYTES, INDEX_BYTES, INDEX_DEPTH } from "../mods/filer-pro/lib/pathsearch.js";

const dir = fs.realpathSync(mkTmpSync("pathsearch-"));
const home = path.join(dir, "home");
for (const d of ["src/lib", "src/node_modules/pkg", ".git/objects", "docs", ".config", "a/b/c/d/e/f/g/h/i/j"]) fs.mkdirSync(path.join(home, d), { recursive: true });
for (const f of ["src/main.js", "src/lib/navigate.js", "src/node_modules/pkg/index.js", "docs/README.md", ".config/x.json", "a/b/c/d/e/f/g/h/i/j/deep.txt", "top.txt"]) fs.writeFileSync(path.join(home, f), "x");
const sh = (script, ...args) => {
  const r = spawnSync("sh", ["-c", script, ...args], { encoding: "utf8", env: { ...process.env, HOME: home } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const names = (e) => e.items.map((i) => i.name + (i.dir ? "/" : ""));

test("parseTyped: a / or ~ completes in a folder, a bare name searches", () => {
  assert.deepEqual(parseTyped("~"), { mode: "path", dir: "~/", partial: "" });
  assert.deepEqual(parseTyped("~/Doc"), { mode: "path", dir: "~/", partial: "Doc" });
  assert.deepEqual(parseTyped(" /usr/lo "), { mode: "path", dir: "/usr/", partial: "lo" });
  assert.deepEqual(parseTyped("src/"), { mode: "path", dir: "src/", partial: "" });
  assert.deepEqual(parseTyped("main js"), { mode: "fuzzy", query: "main js" });
  assert.deepEqual(parseTyped(""), { mode: "fuzzy", query: "" });
});

test("GOTO_LIST_SCRIPT: entries of a folder typed absolute, from ~ or relative; folders marked, dot entries in", () => {
  const ls = (typed, root = dir) => names(parseEntries(sh(GOTO_LIST_SCRIPT, "goto-list", typed, root), LIST_BYTES)).sort();
  assert.deepEqual(ls("~/"), [".config/", ".git/", "a/", "docs/", "src/", "top.txt"]);
  assert.deepEqual(ls(`${home}/src/`), ["lib/", "main.js", "node_modules/"]);
  assert.deepEqual(ls("src/", home), ["lib/", "main.js", "node_modules/"]);
  assert.deepEqual(ls("", `${home}/docs`), ["README.md"]);
  assert.equal(parseEntries(sh(GOTO_LIST_SCRIPT, "goto-list", "~/nope/", dir), LIST_BYTES), null);
  assert.equal(parseEntries(sh(GOTO_LIST_SCRIPT, "goto-list", "src/", `${dir}/gone`), LIST_BYTES), null, "relative needs the root");
});

test("GOTO_INDEX_SCRIPT: level by level, caches and stores pruned, at most INDEX_DEPTH levels", () => {
  const e = parseEntries(sh(GOTO_INDEX_SCRIPT, "goto-index", home), INDEX_BYTES);
  const got = names(e);
  assert.equal(e.cut, false);
  assert.ok(got.includes("src/main.js") && got.includes("src/lib/navigate.js") && got.includes(".config/x.json"));
  assert.ok(!got.some((n) => n.includes("node_modules") || n.startsWith(".git")), "pruned");
  const depth = (n) => n.replace(/\/$/, "").split("/").length;
  assert.deepEqual(got.map(depth), [...got.map(depth)].sort((a, b) => a - b), "shallow paths first");
  assert.equal(Math.max(...got.map(depth)), INDEX_DEPTH);
  assert.equal(parseEntries(sh(GOTO_INDEX_SCRIPT, "goto-index", `${dir}/gone`), INDEX_BYTES), null);
});

test("parseEntries: drops ./ and a piece cut by head, reports the cut, refuses a failure", () => {
  assert.deepEqual(parseEntries({ code: 0, stdout: "./a/\0./a/b.txt\0./a/c" }, 10), { items: [{ name: "a", lower: "a", dir: true }, { name: "a/b.txt", lower: "a/b.txt", dir: false }], cut: true });
  assert.deepEqual(parseEntries({ code: 0, stdout: "X\0" }, 100), { items: [{ name: "X", lower: "x", dir: false }], cut: false });
  assert.equal(parseEntries({ code: 1, stdout: "" }, 10), null);
  assert.equal(parseEntries(null, 10), null);
});

const item = (name, dir = false) => ({ name, lower: name.toLowerCase(), dir });
const top = (q, list) => rank(q, list.map((n) => item(n))).top.map((t) => t.item.name);

test("rank: the whole name, then its start, then words in the path; letters in order or no match", () => {
  const list = ["src/domain.json", "lib/main.js", "main.js", "docs/maintenance.md", "x/m/a/i/n.js"];
  assert.deepEqual(top("main.js", list).slice(0, 2), ["main.js", "lib/main.js"]);
  assert.equal(top("maint", list)[0], "docs/maintenance.md");
  assert.deepEqual(top("zzz", list), []);
  assert.equal(score(["ab"], item("ba")), -1);
  assert.deepEqual(top("filer nav", ["herdr-filerpro/icons/lerna.svg", "herdr-filerpro/test/navigate.test.js", "x/nav.js"]), ["herdr-filerpro/test/navigate.test.js", "herdr-filerpro/icons/lerna.svg"], "every word must match; as written beats letter by letter");
  assert.equal(top("gd", ["src/gotodialog.js", "src/GotoDialog.js", "src/agood.js"])[0], "src/GotoDialog.js", "camelCase humps");
});

test("rank: keeps only the best `limit`, sorted, and every match for the next query", () => {
  const list = Array.from({ length: 50 }, (_, i) => item(`f${i}/file${i}.txt`));
  const r = rank("file", list, 5);
  assert.equal(r.top.length, 5);
  assert.equal(r.matched.length, 50);
  assert.deepEqual(r.top.map((t) => t.score), [...r.top.map((t) => t.score)].sort((a, b) => b - a));
});

test("listed: folders first, dot entries after the others", () => {
  assert.deepEqual(listed([item("b.txt"), item(".z", true), item("a", true), item(".env"), item("C.md")]).map((e) => e.name), ["a", ".z", "b.txt", "C.md", ".env"]);
});

test("suggest: values are what Go to Path resolves; a longer query only looks at the last matches", () => {
  const items = [item("lib", true), item("main.js"), item("map.md")];
  assert.deepEqual(suggest(parseTyped("~/src/"), items).rows.map((r) => r.value), ["~/src/lib/", "~/src/main.js", "~/src/map.md"]);
  const first = suggest(parseTyped("~/src/ma"), items);
  assert.deepEqual(first.rows.map((r) => r.value), ["~/src/map.md", "~/src/main.js"]);
  const fewer = suggest(parseTyped("~/src/mai"), [item("main.js"), item("nope")], { ...first.memo }); // memo wins over the items passed
  assert.deepEqual(fewer.rows.map((r) => r.value), ["~/src/main.js"]);
  const fresh = suggest(parseTyped("~/src/l"), items, first.memo); // not longer: all items again
  assert.deepEqual(fresh.rows.map((r) => r.label), ["lib/"]);
  assert.deepEqual(suggest(parseTyped("nav"), [item("src/lib/navigate.js"), item("src", true)]).rows, [{ label: "src/lib/navigate.js", value: "src/lib/navigate.js", dir: false }]);
  assert.deepEqual(suggest(parseTyped(""), items).rows, []);
});

test("rank: 40,000 paths, then a narrowed query on the matches, stay well inside a keystroke", () => {
  const parts = ["src", "lib", "test", "docs", "components", "utils", "app", "server", "client", "assets"];
  const list = Array.from({ length: 40_000 }, (_, i) => item(`${parts[i % 10]}/${parts[(i >> 3) % 10]}/${parts[(i >> 6) % 10]}/file${i}.${i % 3 ? "js" : "md"}`));
  let t = performance.now();
  const r = rank("comp util", list);
  const full = performance.now() - t;
  t = performance.now();
  rank("comp utils", r.matched);
  const narrowed = performance.now() - t;
  assert.ok(full < 250, `full pass ${full.toFixed(1)} ms`);
  assert.ok(narrowed <= full + 5, `narrowed ${narrowed.toFixed(1)} ms`);
});
