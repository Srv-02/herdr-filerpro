// The Go to Path dialog (ui/gotodialog.js) on stubbed gpui modules as in test/esc-badge.test.js: suggestions while
// typing, ↑/↓, Tab, Enter and a click, one listing per folder and one index per dialog, and stale results dropped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const GPUI = `
const el = (tag, ...args) => { const e = { tag, args, kids: [], calls: [] };
  return new Proxy(e, { get(t, k) { if (k in t) return t[k]; return (...a) => { t.calls.push([k, a]); if (k === "child") t.kids.push(a[0]); if (k === "children") t.kids.push(...a[0]); if (k === "when" && a[0]) a[1](new Proxy(t, this)); return new Proxy(t, this); }; } }); };
export class View {}
export const div = (...a) => el("div", ...a), svg = (...a) => el("svg", ...a), image = div;
export const v_flex = (...a) => el("v_flex", ...a), h_flex = v_flex, Input = { new: (s) => el("input", s) };
export class InputState { static new(o) { const s = new InputState(); s.v = o.value; s.placeholder = o.placeholder; s.handlers = {}; s.range = null; return s; }
  on(ev, fn) { this.handlers[ev] = fn; } value() { return this.v; } set_value(v) { this.v = v; } set_selected_range(r) { this.range = r; } focus() {} }
`;
const hooks = `const S = ${JSON.stringify(GPUI)};
export async function resolve(s, c, next) { return s === "gpui-kit" || s === "gpui-base" ? { url: "stub:gpui", shortCircuit: true } : next(s, c); }
export async function load(u, c, next) { return u === "stub:gpui" ? { format: "module", shortCircuit: true, source: S } : next(u, c); }`;
register("data:text/javascript," + encodeURIComponent(hooks));
const { createGotoDialog, gotoView, gotoKey } = await import("../mods/filer-pro/ui/gotodialog.js");

const item = (name, dir = false) => ({ name, lower: name.toLowerCase(), dir });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const cx = { notify() {}, sleep: async () => {}, stop_propagation() {}, focus_handle: () => ({}), timer: { after() {} }, spawn: (fn) => { const p = Promise.resolve().then(() => fn(cx)); p.catch(() => {}); return p; } };
function fake({ lists = {}, index = [], cut = false } = {}) {
  const log = { list: [], index: 0, go: [] };
  const io = {
    list: async (dir) => { log.list.push(dir); return lists[dir] ? { items: lists[dir], cut: false } : null; },
    index: async () => { log.index++; return { items: index, cut }; },
    go: (value) => log.go.push(value),
  };
  return { io, log };
}
const type = (s, text) => { s.input.v = text; s.input.handlers.change({}, cx); };
const key = (s, io, k, extra = {}) => gotoKey(s, io, { key: k, modifiers: {}, ...extra }, cx, () => io.cancelled = true);
const labels = (s) => s.rows.map((r) => r.label);

test("opens on the shown folder: its entries, nothing picked, Enter goes to the folder itself", async () => {
  const { io, log } = fake({ lists: { "~/src/": [item("main.js"), item("lib", true)] } });
  const s = createGotoDialog("~/src/", io, cx);
  await settle();
  assert.deepEqual(s.input.range, { start: 0, end: 6 }, "all selected: typing replaces it");
  assert.deepEqual(labels(s), ["lib/", "main.js"]);
  assert.equal(s.pick, -1);
  s.input.handlers.submit({}, cx);
  assert.deepEqual(log.go, ["~/src/"]);
});

test("typing a name searches below the folder: one index, the best first, ↑/↓ wrap, Enter takes the pick", async () => {
  const { io, log } = fake({ lists: { "~/src/": [] }, index: [item("src", true), item("src/lib/navigate.js"), item("docs/nav.md"), item("main.js")] });
  const s = createGotoDialog("~/src/", io, cx);
  type(s, "nav"); await settle();
  assert.deepEqual(labels(s), ["docs/nav.md", "src/lib/navigate.js"]);
  assert.equal(s.pick, 0);
  key(s, io, "down"); assert.equal(s.pick, 1);
  key(s, io, "down"); assert.equal(s.pick, 0, "wraps");
  key(s, io, "up"); assert.equal(s.pick, 1);
  type(s, "navi"); await settle();
  type(s, "naviga"); await settle();
  assert.equal(log.index, 1, "the index is built once");
  assert.deepEqual(labels(s), ["src/lib/navigate.js"]);
  s.input.handlers.submit({}, cx);
  assert.deepEqual(log.go, ["src/lib/navigate.js"]);
});

test("Tab puts the pick in the field with the cursor at the end, and a folder lists its entries next", async () => {
  const { io, log } = fake({ lists: { "~/": [item("src", true), item("scratch.txt")], "~/src/": [item("main.js")] } });
  const s = createGotoDialog("~/", io, cx);
  type(s, "~/sr"); await settle();
  assert.equal(key(s, io, "tab"), true);
  assert.equal(s.input.v, "~/src/");
  assert.deepEqual(s.input.range, { start: 6, end: 6 });
  await settle();
  assert.deepEqual(labels(s), ["main.js"]);
  type(s, "~/s"); await settle();
  type(s, "~/sc"); await settle();
  assert.deepEqual(log.list, ["~/", "~/src/"], "each folder listed once");
  assert.equal(key(s, io, "tab", { modifiers: { shift: true } }), false, "shift-tab is left alone");
});

test("Enter before the suggestions caught up goes to the text typed, not an old pick", async () => {
  const { io, log } = fake({ lists: { "/etc/": [item("hosts"), item("hostname")] } });
  const s = createGotoDialog("/etc/", io, cx);
  type(s, "/etc/ho"); await settle();
  assert.equal(s.rows[s.pick].value, "/etc/hosts");
  s.input.v = "/etc/hostname"; s.value = "/etc/hostname"; // typed, no suggestions for it yet
  s.input.handlers.submit({}, cx);
  assert.deepEqual(log.go, ["/etc/hostname"]);
});

test("a result for older text is dropped; nothing there says so; a folder that cannot be listed shows nothing", async () => {
  let release;
  const { io } = fake({ lists: { "~/": [item("a")] } });
  const slow = new Promise((r) => { release = r; });
  io.list = (dir) => (dir === "/slow/" ? slow : Promise.resolve(dir === "~/" ? { items: [item("a")], cut: false } : null));
  const s = createGotoDialog("~/", io, cx);
  type(s, "/slow/x"); await settle();
  type(s, "~/zz"); await settle();
  release({ items: [item("x")], cut: false }); await settle();
  assert.deepEqual(labels(s), []);
  assert.equal(s.note, "No matches");
  type(s, "/nope/"); await settle();
  assert.deepEqual(labels(s), []);
  assert.equal(s.note, "");
});

test("a cut index says how much was searched; Esc cancels; the view lists the rows and a click goes", async () => {
  const { io, log } = fake({ lists: { "~/": [] }, index: [item("a/readme.md")], cut: true });
  const s = createGotoDialog("~/", io, cx);
  type(s, "readme"); await settle();
  assert.equal(s.note, "Searched the first 1 paths");
  key(s, io, "escape");
  assert.equal(io.cancelled, true);
  const t = new Proxy({}, { get: (_o, k) => k });
  const root = gotoView(t, s, io, { onCancel() {} });
  const walk = function* (e) { if (!e || typeof e !== "object") return; yield e; for (const k of e.kids ?? []) yield* walk(k); };
  const row = [...walk(root)].find((e) => e.calls?.some(([k, a]) => k === "id" && a[0] === "filer-pro-goto-row-0"));
  row.calls.find(([k]) => k === "on_click")[1][0]({}, cx);
  assert.deepEqual(log.go, ["a/readme.md"]);
});
