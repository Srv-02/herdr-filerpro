// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, v_resizable, resizable_panel, Editor, EditorState } from "gpui-base";
import { spaces, panes, focused, exec, hc, readTextFile, writeTextFile, watchFolder, theme, settings, window, shared, setShared, notify, props, appHome, home, nextCommand, openOverlay, closeOverlay, pickFolder, run, layout } from "herdr";
import * as herdr from "herdr";
import * as fs from "fs/promises";
import { createJobs } from "./lib/jobs.js";
import { leaseNext, staleLegacyKeys } from "./lib/lease.js";
import { claim, processRequest, handleRequest, closeAnswer, panelPlan, answerShow, openResult, modeResult } from "./lib/requests.js";
import { loadConfig } from "./lib/config.js";
import { editInTerminal, openInEditor, editorMenu } from "./lib/editors.js";
import { createUpdateGate, updateCheck, fetchLatest, fetchRelease, localVersion, gearState, GOLD, gold } from "./lib/update.js";
import { langOf, previewKind } from "./lib/langs.js";
import { extOf } from "./lib/langs.js";
import { createPerf, lagProbe, PERF_DIR, PERF_FILE } from "./lib/perf.js";
import { platform } from "./lib/platform.js";
import { openRegularFile, openChecked, openBundle } from "./lib/open.js";
import { markBundles, treeDir, sortsAsFolder, bundleIcon } from "./lib/bundles.js";
import { fileClick, folderClick, rowClick } from "./lib/clicks.js";
import { LINE, TREE_FIELDS, LOCAL_TREE_KEY, MIN_TREE_PX, DEFAULT_SPLIT, createTree, pinnedContext, readLocalTree, writeLocalTree, startFolder } from "./lib/treestate.js";
import { applyClick, clearSelection, collapse, prune } from "./lib/selection.js";
import { isBinaryName, nulReason, BINARY_MESSAGE } from "./lib/binary.js";
import { readFileGuarded } from "./lib/readfile.js";
import { icon, BASE } from "./lib/icons.js";
import { withPanel, withoutLegacy, panelShown } from "./lib/panels.js";
import { dropRequest, dropTarget, uploadRequest } from "./lib/droptarget.js";
import { dragSpec, dropPlan, pressMemory } from "./lib/dragsource.js";
import { createFileOps, successToast, deleteErrorToast, validateName } from "./lib/fileops.js";
import { createMoveOps, moveToasts } from "./lib/move.js";
import { rowMenuItems, rowMenuState, rootMenuItems, menuHeight, transferState, MENU_WIDTH } from "./lib/menuitems.js";
import { pasteState } from "./lib/clipboard.js";
import { pruneFolder, folderMissing, LIST_DENIED, NO_LIST_MESSAGE, expandPath, visibleRows, ROW_H, TREE_PAD, LIST_SCRIPT, psListCommand, parseListing, psEntries, limitText } from "./lib/tree.js";
import { sizeArgs, SIZE_GRACE_MS, FOLDER_SIZE_MS, TOO_LARGE, busy, sizeKey, requestSize, claimSizes, sizeResult, storeSize, dropSizes, sizeCell, sizeDetail, sizeNote } from "./lib/sizes.js";
import { numbers, saveSettings } from "./lib/settings.js";
import { GIT_PLACE_ARGS, gitPlace, gitPrefix, gitWatchDirs, gitWatchHit, rootRelative } from "./lib/gitmarks.js";
import { bindZoomKeys } from "./lib/pdfkeys.js";
import { hideArgs, hiddenPath } from "./lib/hidden.js";
import { createReloadGate, watchPlan, watchRel, permsCover } from "./lib/reload.js";
import { baseName, joinPath, parentOf, relativePath, shellPath, stemEnd } from "./lib/names.js";
import { paneId, shownRoot, setRoot, upOf, topOf, carry, headerPath, frontTruncate, pathChars, watchable, GOTO_SCRIPT, parseGoto } from "./lib/navigate.js";
import { EDIT_MAX_BYTES, PROBE_SCRIPT, VERIFY_SCRIPT, parseProbe, parseVerify, verifiedEditable, probeFileGuarded, saveFile, saveCopy, bufferBytes, statusText, copyName, createHistory, mirrorName, scpSender } from "./lib/textedit.js";
import { equalBytes, bytesToBase64, base64ToBytes } from "./lib/textcodec.js";
import { writeClipboard } from "./lib/pasteboard.js";
import { createNameDialog, nameView } from "./ui/namedialog.js";
import { createPermsDialog, permsView, showProbe, PERMS_SIZE } from "./ui/permsdialog.js";
import { loaded, failed, canApply, setRecursive, counted, needsCount } from "./lib/permsstate.js";
import { formatChange, mismatchText } from "./lib/perms.js";
import { renameSpec, newFolderSpec } from "./lib/namespecs.js";
import { createGotoDialog, gotoView } from "./ui/gotodialog.js";
import { GOTO_LIST_SCRIPT, GOTO_INDEX_SCRIPT, parseEntries, LIST_BYTES, INDEX_BYTES, INDEX_MS } from "./lib/pathsearch.js";
import { transfersBar } from "./ui/bar.js";
import { checkBox } from "./ui/checkbox.js";
import { selectionBar } from "./ui/selbar.js";
import { selectionRequest, pathsText, barLabel } from "./lib/selactions.js";
import { menuView } from "./ui/menu.js";
import { conflictView } from "./ui/conflict.js";
import { editTools, promptBar, statusBar } from "./ui/edit.js";
import { createSettingsDialog, settingsView, submitSettings, tilde } from "./ui/settings.js";

// The preview lives in ./preview/ and is only ever loaded here, with import(): a deleted or broken folder
// gives null and files open as plain source. A failure is not remembered, so putting the folder back works at the next click.
let previewModule = null;
const loadPreview = async () => (previewModule ??= await import("./preview/index.js").catch(() => null));

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
// The settings before the config file was read (and in copies that never read it): today's defaults.
// Rows as drag sources (#102); overridable per instance (this.drag) for tests. Remote-row drags depend on the Herdr host.
export const DRAG = Object.freeze({ rows: true });
const DEFAULTS = { ...numbers(null), node_path: "", svg_check: true, hide_system_files: true, hide_dotfiles: false, double_click_files: false, double_click_apps: true, double_click_folders: true, multi_select: false, select_toggle_click: "cmd", select_range_click: "shift", show_sizes: true };
const MB = 1024 * 1024;
// How much of the open file a refresh flight reloads at its end (refresh opts.file, this.fileWanted): TEXT only reads and
// compares text (a watch batch that did not name the file: no exec), ALL also probes an image or PDF again (a change
// signal), NAMED also reads a file in an error state again (Refresh, a watch batch that names it, the opt-in timer): a
// change signal names no path, so it never re-reads a file that could not be shown (one more read over SSH each time).
const FILE_TEXT = 1, FILE_ALL = 2, FILE_NAMED = 3;
// How long a clicked file link (link.js, shared filer-pro.link) waits for a panel copy that shows its machine.
const LINK_WAIT_MS = 5000;
const lf = (text) => String(text ?? "").replace(/\r\n?/g, "\n");
// The save baseline of a file saved above 1 MiB (bigSaved: { path, size, hash, text, eol, mode }), as enterEdit and
// saveFile use it: the bytes are the text in the file's line ends. null when the text cannot be encoded.
function bigInfo(big) {
  const eol = big.eol === "CRLF" ? "CRLF" : "LF", bytes = bufferBytes(big.text, { eol });
  return bytes ? { bytes, hash: big.hash, text: big.text, eol, mode: big.mode ?? null, size: big.size } : null;
}
// A wait for a timer: herdr gives a job about 0.5 s; a timer starts a new job, an awaited resolved promise does not.
const pauseOf = (cx) => () => new Promise((r) => cx.timer.after(0, () => r()));
// Title of the error toast per failed request action.
const FAILED = { download: "Download failed", upload: "Upload failed", copy: "Copy failed", paste: "Paste failed", rename: "Rename failed", mkdir: "New folder failed", delete: "Delete failed", clip: "Copy failed", extract: "Extract failed" };

// perFolder: the setting list_per_folder; the listing returns at most one entry more, so a cut folder is noticed.
// hide: the settings hide_system_files and hide_dotfiles; the listing leaves those entries out before it counts.
// real (local subfolders): the listing also gives the folder's real path (cd -P), set as entries.real ("" unknown).
// sizes (setting show_sizes, issue #58): files carry size, from one batched stat in the same call (lib/tree.js).
async function directory(path, on, perFolder, hide, real = false, sizes = false) {
  if (!on && window()?.platform === "windows") {
    const r = await exec("powershell", ["-NoProfile", "-Command", psListCommand(path, perFolder, hide, sizes)]);
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    return psEntries(JSON.parse(r.stdout || "[]"));
  }
  const r = await exec("sh", ["-c", LIST_SCRIPT, "files", path, String(perFolder), ...hideArgs(hide), ...(real || sizes ? [real ? "1" : "0"] : []), ...(sizes ? ["1"] : [])], { on });
  if (r.code === LIST_DENIED) throw Object.assign(new Error(NO_LIST_MESSAGE), { denied: true });
  if (r.code !== 0) throw Object.assign(new Error(r.stderr || "Cannot list this folder"), { missing: folderMissing(r) });
  const out = parseListing(r.stdout);
  const entries = markBundles(out, { on, platform: window()?.platform }); // macOS packages (lib/bundles.js), local only
  entries.real = out.real;
  return entries;
}

// False once this build of the mod was reloaded or closed. Herdr ends an old build's async loop only at its next cx use
// (AsyncContext throws then); a loop that only awaits nextCommand() or watchFolder() calls this after every wait, so it
// stops instead of running on with the old code. cx.phase() is a plain read: no redraw, no side effect.
function live(cx) {
  try { cx.phase(); return true; } catch { return false; }
}

// Herdr releases after 0.1.17 offer pickFiles; read from the namespace, a named import of a missing export fails at link time.
const canUpload = () => typeof herdr.pickFiles === "function";

export default class FilerPro extends View {
  init(_props, cx) {
    if (props()?.overlay) {
      this.batchId = shared("filer-pro.pending")?.batch ?? null;
      if (props().view === "rename" || props().view === "mkdir") {
        this.fileOps = createFileOps({ exec, localPlatform: () => window()?.platform });
        const spec = props().view === "rename" ? renameSpec({ name: baseName(props().path), isDir: props().isDir === true }) : newFolderSpec();
        this.dialog = createNameDialog(spec, { onSubmit: (name, cx) => this.submitName(name, cx) }, cx);
      }
      if (props().view === "goto") {
        // The suggestions' scripts run on the tree's machine, from its shown folder (lib/pathsearch.js).
        const p = props(), on = p.machine ?? null, root = p.root ?? "";
        const run = (script, args, bytes, timeout) => exec("sh", ["-c", script, ...args], { on, ...(timeout ? { timeout } : {}) }).then((r) => parseEntries(r, bytes));
        this.gotoIo = {
          list: (dir) => run(GOTO_LIST_SCRIPT, ["goto-list", dir, root], LIST_BYTES),
          index: () => run(GOTO_INDEX_SCRIPT, ["goto-index", root], INDEX_BYTES, INDEX_MS),
          go: (value, cx) => this.submitGoto(value, cx),
        };
        this.dialog = createGotoDialog(p.value ?? "", this.gotoIo, cx);
      }
      if (props().view === "permissions") {
        this.fileOps = createFileOps({ exec, localPlatform: () => window()?.platform });
        this.perms = createPermsDialog({ name: baseName(props().path), isDir: props().isDir === true }, cx);
        this.loadPermissions(cx);
      }
      if (props().view === "settings") {
        // Every InputState of the dialog is created here, from the snapshot the opener stored (openSettings).
        this.settings = createSettingsDialog(shared("filer-pro.settings"), cx);
      }
      if (props().view === "file") {
        // The fullscreen copy of one file: reads it itself with the panel's show(), under a fixed context.
        this.context = { key: null, cwd: props().root, on: props().machine ?? null, fixed: true, tree: "follow" };
        this.root = this.context.cwd; this.on = this.context.on;
        this.fullView = true; this.pdfFocus = cx.focus_handle(); this.spread = false; // the dialog always starts with Single page
        bindZoomKeys(cx, shared, setShared, Date.now);
        this.fileTree = this.trees.follow;
        this.show(props().path, cx, { mode: props().mode, page: props().page, pages: props().pages, force: props().force });
        this.startFullscreen(cx);
      }
      return;
    }
    if (props()?.button) {
      // The tab bar shows a button only for ids in workspace.panels.
      // The renamed predecessor entry is dropped once its layout blocks are gone (only a mod can change shared values).
      const panels = withoutLegacy(withPanel(shared("workspace.panels"), "filer-pro"), layout());
      if (panels !== shared("workspace.panels")) setShared("workspace.panels", panels);
      this.button = true;
      // `<mod>.<command>` reaches only shown copies: when the panel is hidden, this copy answers "reveal".
      cx.spawn(async (cx) => {
        for (;;) {
          let command;
          try { command = await nextCommand(); } catch { await cx.sleep(1000); continue; }
          if (!live(cx)) return;
          if (command === "reveal" && !panelShown(layout(), "filer-pro")) this.revealLast();
        }
      });
      return;
    }
    this.cfg = DEFAULTS;
    // The jobs' timer (the sliced member check of an archive) runs on the AsyncContext of a spawned task. The init cx is an AsyncContext too (gpui-kit.d.ts) and may be held across awaits until this build is reloaded or closed, so using it directly would be equivalent; this is kept as it is, not for a documented need.
    let timers = null;
    cx.spawn(async (acx) => { timers = acx; });
    const base = createFileOps({ exec, localPlatform: () => window()?.platform });
    this.jobs = createJobs({
      fileOps: base, exec, hc, readTextFile, localPlatform: () => window()?.platform, getShared: shared, setShared, notify, now: Date.now, appHome, home, settings: () => this.cfg,
      newId: () => (Math.random().toString(36).slice(2) + "00000000").slice(0, 8), after: (ms, fn) => (timers ?? cx).timer.after(ms, () => fn()),
    });
    this.fileOps = { ...base, ...createMoveOps({ exec, localPlatform: () => window()?.platform, check: base.check, trashDir: platform.trashDir(home()) }) };
    this.reload = createReloadGate({ now: Date.now, at: shared("filer-pro.changed")?.at ?? null });
    this.doc = null; this.mode = "source"; this.previewer = null; this.previewWidth = 0; this.colorKey = null; this.perf = null; this.diagrams = null;
    this.configSeen = shared("filer-pro.config")?.at ?? null;
    this.gotoSeen = shared("filer-pro.goto")?.id ?? null; // an old Show as Root request is not applied again
    this.packageSeen = shared("filer-pro.package")?.id ?? null; // an old Show Package Contents request is not applied again
    this.selectSeen = shared("filer-pro.select")?.id ?? null; // an old Select Files request is not applied again
    this.selected = new Set(); this.anchor = null; this.base = null; this.selecting = false; // the selection (lib/selection.js)
    this.cfgPending = true; // the lower tree waits for the config: its start folder is a setting
    cx.spawn(async (cx) => {
      const cfg = this.cfg = await loadConfig(readTextFile, appHome, home);
      this.cfgPending = false;
      // The first listing ran with the defaults: other list settings reload the tree once more (no timer to wait for).
      if (["list_per_folder", "list_total", "tree_depth", "hide_system_files", "hide_dotfiles", "show_sizes"].some((k) => cfg[k] !== DEFAULTS[k])) this.refreshAll(cx);
      this.version = await this.readVersion();
      if (cfg.perf) await this.startPerf(cx);
    });
    this.saved = new Map();
    this.nav = new Map(); // the shown root per terminal while it differs from the terminal's folder (lib/navigate.js)
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    // The optional periodic reload, every refresh_seconds (setting, 0 = off, the default: issue #31, no exec while idle):
    // a 1 s tick that checks the time itself, so a changed interval applies without a restart. It skips while a reload
    // runs, so a slow machine never gets a second one stacked. The config is read again on the way (hand edits).
    this.refreshedAt = Date.now();
    cx.timer.every(1000, cx => {
      const every = this.conf.refresh_seconds;
      if (!every || this.anyLoading() || Date.now() - this.refreshedAt < every * 1000) return;
      this.refreshedAt = Date.now();
      this.reloadConfig(cx, { file: FILE_NAMED });
    });
    cx.timer.every(250, cx => { this.checkShow(cx); this.pollLink(cx); this.pollReload(cx); this.pollSizes(cx); this.checkConfig(cx); this.mirrorUnsaved(cx); this.pollFull(cx); });
    this.drive(cx);
  }

  // The trees of this copy: follow is the upper one (the terminal's folder), pinned the lower one on this computer.
  // Lazy: tests build views with Object.create(FilerPro.prototype).
  get trees() { return (this._trees ??= { follow: createTree("follow"), pinned: null }); }

  // The tree the open file came from (show opts.tree) and its place: a file of the lower tree stays readable while the
  // upper tree follows the focus elsewhere. Without an open file (or in tests that never set it) the upper tree.
  fileSide() {
    const tree = this.fileTree ?? this.trees.follow;
    return { tree, root: tree.root, on: tree.on, context: tree.context };
  }

  // Does the open file belong to this tree (or is none open)? Only then a tree switch may touch the file and its buffer.
  ownsFile(tree) { return !this.file || this.fileSide().tree === tree; }

  // The current settings of this copy: the config read last, or the defaults before the first read.
  get conf() { return this.cfg ?? DEFAULTS; }

  // Reads the config again, then reloads the tree, so new list limits apply to the folders already shown.
  // opts (refresh): file also reloads the open file, force probes it again even when its text is unchanged.
  reloadConfig(cx, opts, trees = null) {
    cx.spawn(async (cx) => {
      try { this.cfg = await loadConfig(readTextFile, appHome, home); } catch {}
      if (trees) for (const tree of trees) this.refresh(cx, opts, tree);
      else this.refreshAll(cx, opts);
      cx.notify();
    });
  }

  // The settings dialog saved (shared filer-pro.config): read the config at once instead of at the next periodic reload.
  checkConfig(cx) {
    const at = shared("filer-pro.config")?.at ?? null;
    if (at === this.configSeen) return;
    this.configSeen = at;
    this.reloadConfig(cx);
  }

  // Opens the settings dialog with a snapshot of the config: the parsed file (unknown keys, ~/ as written), what
  // loadConfig made of it, the installed version and the config path to show. The dialog's init reads it from shared, synchronously.
  async openSettings() {
    let raw = null, broken = false;
    try {
      const text = await readTextFile(`${appHome()}/filer-pro.json`).catch(() => null);
      raw = text == null ? null : JSON.parse(text);
      broken = text != null && (raw === null || typeof raw !== "object" || Array.isArray(raw));
    } catch { broken = true; raw = null; }
    const config = await loadConfig(readTextFile, appHome, home);
    const version = await this.readVersion();
    setShared("filer-pro.settings", { config, raw: broken ? null : raw, broken, version, home: home(), configPath: tilde(`${appHome()}/filer-pro.json`, home()) });
    openOverlay({ mod: "filer-pro", props: { view: "settings" }, kind: "dialog", modal: true, width: 620, height: 0.86 });
  }

  // Perf mode ("perf": true): timings in memory, rewritten to PERF_FILE every 5 s (only documented file calls are used).
  // Off by default: then there is no timer, no measurement and no file.
  async startPerf(cx) {
    await fs.mkdir(`${appHome()}/${PERF_DIR}`, { recursive: true }).catch(() => {});
    const perf = createPerf({ now: Date.now }), probe = lagProbe({ now: Date.now, perf, interval: 100 });
    this.perf = perf;
    cx.timer.every(100, () => probe());
    cx.timer.every(5000, () => { if (perf.drain().length) fs.writeFile(`${appHome()}/${PERF_FILE}`, perf.text()).catch(() => {}); });
  }

  // Exactly one mod copy (the lease holder) recovers and ticks jobs and handles request files.
  drive(cx) {
    if (props()?.overlay) return;
    const me = (Math.random().toString(36).slice(2) + "00000000").slice(0, 8);
    const dir = `${appHome()}/filer-pro/requests`;
    const jobs = this.jobs;
    const wakers = [];
    const nap = () => new Promise((resolve) => wakers.push(resolve));
    let holding = false, busy = false, scanning = false, again = false;
    const updates = createUpdateGate(Date.now);

    const scan = async () => {
      if (scanning) { again = true; return; }
      scanning = true;
      try {
        do {
          again = false;
          // fs.readdir, not an `ls` exec: this safety scan runs every 2 s and must not start a process (issue #31).
          const names = ((await fs.readdir(dir).catch(() => null)) ?? []).filter((n) => !n.startsWith(".")).sort(); // as ls -1
          const have = new Set(names);
          for (const name of names) {
            if (!name.endsWith(".json") || name.endsWith(".result.json")) continue;
            const id = name.slice(0, -5);
            if (have.has(`${id}.claim`) || have.has(`${id}.result.json`)) continue;
            if (!(await claim(dir, id, writeTextFile))) continue;
            // Not awaited: a request that waits for the dialog must not block the `answer` request.
            const ui = id.startsWith("ui-");
            processRequest(dir, id, {
              readTextFile: (path) => readTextFile(path).catch(() => null),
              writeResult: (path, text) => fs.writeFile(path, text),
              removeClaim: (path) => exec("rm", ["-f", "--", path], { on: null }),
              handle: async (req) => {
                let out;
                const failed = FAILED[req.action];
                try {
                  out = await handleRequest(req, {
                    jobs, getShared: shared, setShared, loadConfig: () => loadConfig(readTextFile, appHome, home),
                    ask: (pending) => this.ask(pending), newBatchId: () => this.newId(),
                    fileOps: this.fileOps, now: Date.now, sleep: (ms) => cx.sleep(ms),
                    // "Don't show again" in the warning before a copy between machines: written like the Settings dialog does.
                    saveConfig: async (edits) => {
                      const out = await saveSettings(edits, { readTextFile, writeTextFile, path: `${appHome()}/filer-pro.json` });
                      if (out.ok) setShared("filer-pro.config", { at: Date.now() });
                      return out;
                    },
                  });
                } catch (e) {
                  if (ui) notify({ title: failed ?? "Request failed", body: String(e?.message ?? e), level: "error" });
                  throw e;
                }
                if (ui && out.errors) {
                  if (req.action === "delete" && out.errors.length > 1) notify(deleteErrorToast(out.errors)); // one toast for a delete of several items (#99)
                  else for (const e of out.errors) notify({ title: failed, body: e.error, level: "error" });
                } else if (ui && !out.ok && out.error !== "Cancelled") notify({ title: failed ?? "Request failed", body: out.error, level: "error" });
                const toast = ui && out.ok ? successToast(req, out) : null;
                if (toast) notify(toast);
                if (ui && out.ok) for (const t of moveToasts(out)) notify(t);
                return out;
              },
            }).then(() => ui && exec("rm", ["-f", "--", `${dir}/${id}.json`, `${dir}/${id}.claim`, `${dir}/${id}.result.json`], { on: null })).catch(() => {});
          }
        } while (again);
      } finally { scanning = false; }
    };

    let cleaned = false;
    const beat = () => {
      wakers.splice(0).forEach((w) => w());
      const next = leaseNext(shared("filer-pro.lease"), me, Date.now());
      if (!next.mine) { holding = false; updates.take(false); return; }
      if (next.write) setShared("filer-pro.lease", { owner: next.owner, at: next.at });
      if (!cleaned) { cleaned = true; for (const k of staleLegacyKeys(shared)) setShared(k, null); }
      if (updates.take(true)) cx.spawn(async (cx) => { try { await this.updatePass(cx); } catch {} finally { updates.done(); } });
      if (holding) { scan().catch(() => {}); return; }
      holding = true;
      busy = true;
      jobs.recover().catch(() => {}).then(() => { busy = false; return scan(); }).catch(() => {});
    };

    beat();
    cx.timer.every(2000, () => beat());
    cx.timer.every(1000, () => {
      if (!holding || busy) return;
      busy = true;
      const keep = this.conf.keep_done_seconds * 1000; // the same setting as clearFinished's, not a second number
      if (Object.values(shared("filer-pro.jobs") || {}).some(j => (j.state === "done" || j.state === "cancelled") && Date.now() - j.finishedAt > keep)) jobs.clearFinished(keep);
      jobs.tick().catch(() => {}).then(() => { busy = false; });
    });
    cx.timer.every(300, () => this.checkAnswer());
    // Both loops check cx after every wait (live): they would outlive a reload of the mod otherwise.
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", dir], { on: null }).catch(() => {});
      if (!live(cx)) return;
      if (holding) scan().catch(() => {});
      for (;;) {
        try { await watchFolder(dir); } catch { await nap(); if (!live(cx)) return; continue; }
        if (!live(cx)) return;
        if (holding) scan().catch(() => {});
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        let command;
        try { command = await nextCommand(); } catch { await nap(); if (!live(cx)) return; continue; }
        if (!live(cx)) return;
        if (command === "scan" && holding) scan().catch(() => {});
        else if (command === "reveal") this.revealLast();
      }
    });
  }

  // The installed version from this mod's own mod.json (null when unreadable: then no check and no hint).
  readVersion() {
    return readTextFile(`${appHome()}/${BASE}/mod.json`).then(localVersion, () => null);
  }

  // Lease holder, at most hourly (lib/update.js): reads the config fresh, so update_check false means no request;
  // a request goes out only when the last one is 24 h old. The result goes to shared, for every panel copy.
  async updatePass(cx, fetchFn = globalThis.fetch) {
    const cfg = await loadConfig(readTextFile, appHome, home);
    const local = cfg.update_check ? await this.readVersion() : null;
    const out = await updateCheck({ enabled: cfg.update_check, state: shared("filer-pro.update"), local, now: Date.now(), fetch: () => fetchLatest(fetchFn, (ms) => cx.sleep(ms)) });
    if (out.state !== undefined) setShared("filer-pro.update", out.state);
  }

  // The Filer Pro button beside the tab bar's Files and Changes (props { button: true }).
  toolbar(t) {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    // panel-body is a stack (one panel at a time) or a column (panels stacked, each toggled).
    const stack = body?.type === "stack", ids = stack ? [body?.active] : (body?.children ?? []).filter((c) => !c.hidden).map((c) => c.id);
    const on = !!panel && !panel.hidden && ids.includes("filer-pro");
    return h_flex().size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-filer-pro").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => {
          if (!panel || !body) { notify({ title: "Filer Pro", body: "Add the filer-pro block to panel-body", level: "error" }); return; }
          if (stack) {
            if (on) run("layout.hide", { id: "panel" });
            else { run("layout.select", { stack: "panel-body", child: "filer-pro" }); run("layout.show", { id: "panel" }); }
            return;
          }
          const now = panel?.hidden ? [] : ids, want = on ? now.filter((x) => x !== "filer-pro") : [...now, "filer-pro"];
          if (!want.length) { run("layout.hide", { id: "panel" }); return; }
          for (const c of body.children) run(want.includes(c.id) ? "layout.show" : "layout.hide", { id: c.id });
          run("layout.show", { id: "panel" });
        })
        .child(svg(`${BASE}/folder-bolt.svg`).size(14).flex_none()).child("Filer Pro"));
  }

  // Shows the last download in the Finder (toast action "filer-pro.reveal").
  revealLast() {
    const last = shared("filer-pro.last_download");
    if (last) { const [cmd, args] = platform.revealArgs(last); exec(cmd, args).catch(() => {}); }
  }

  newId() { return (Math.random().toString(36).slice(2) + "00000000").slice(0, 8); }

  // A UI action is a request file for the lease holder: one code path for clicks and test requests.
  async request(fields) {
    const action = fields.action ?? "download";
    await fs.writeFile(`${appHome()}/filer-pro/requests/ui-${this.newId()}.json`, JSON.stringify({ action, ...fields }))
      .catch((e) => notify({ title: FAILED[action] ?? "Request failed", body: String(e?.message ?? e), level: "error" }));
  }

  // Lease holder: shows the dialog and waits for shared("filer-pro.answer") of this batch (5 minutes at most).
  ask(pending) {
    const turn = (this.asking ?? Promise.resolve()).then(() => new Promise((resolve) => {
      setShared("filer-pro.answer", null);
      setShared("filer-pro.pending", pending);
      // The warning before a copy between machines has a route strip and a footer checkbox: a little taller.
      const overlay = openOverlay({ mod: "filer-pro", props: { view: "conflict" }, kind: "dialog", modal: true, width: 440, height: pending.choices?.includes("move") ? 290 : pending.choices?.includes("copy") ? 270 : pending.choices?.includes("delete") && pending.item?.count >= 2 ? 330 : 240 });
      this.waiter = { batch: pending.batch, overlay, at: Date.now(), resolve };
    }));
    this.asking = turn.catch(() => {});
    return turn;
  }

  checkAnswer() {
    const w = this.waiter, a = shared("filer-pro.answer");
    if (!w) return;
    const answered = a?.batch === w.batch, expired = Date.now() - w.at > 300000;
    if (!answered && !expired) return;
    this.waiter = null;
    setShared("filer-pro.pending", null);
    setShared("filer-pro.answer", null);
    try { closeOverlay(w.overlay); } catch {}
    w.resolve(answered ? { choice: a.choice, apply_to_all: a.apply_to_all === true } : { choice: "cancel" });
  }

  // Overlay copies draw only their own view (menu, conflict).
  overlayView(cx) {
    const t = theme(), p = props();
    const close = () => { try { closeOverlay(p.overlay); } catch {} };
    if (p.view === "menu") {
      const send = (fields) => {
        this.request(p.machine ? { machine: p.machine, path: p.path, ...fields } : { action: "copy", paths: [p.path], ...(fields.dest_dir ? { folder: fields.dest_dir } : {}) });
        close();
      };
      const act = (fields) => { this.request({ ...(p.machine ? { machine: p.machine } : {}), ...fields }); close(); };
      const sized = p.isDir === true ? shared("filer-pro.sizes")?.[sizeKey(p.machine, p.path)] : undefined;
      const ed = p.editor ?? editorMenu(null);
      const state = { editor: ed.name, editorFile: !p.machine || ed.remote, editorFolder: !p.machine || ed.remoteFolder, paste: pasteState(shared("filer-pro.clipboard"), p.machine ?? null, p.folder), ...transferState({ machine: p.machine, pickFiles: canUpload(), peerMachine: p.uploadTo, lowerShown: typeof p.downloadDir === "string" }), ...rowMenuState({ name: typeof p.path === "string" ? baseName(p.path) : "", isDir: p.isDir, machine: p.machine, platform: window()?.platform, bundle: p.bundle, contents: p.contents, selecting: p.selecting, count: p.count }), hideDotfiles: p.hidden === true,
        size: sizeDetail(sized, Date.now()), sizeTitle: sizeNote(sized, Date.now()), sizing: busy(sized, Date.now()) };
      const items = p.scope === "root" ? rootMenuItems(state) : rowMenuItems(state);
      // Open and Open in Preview: locally after the checks in open.js (the popup closes once open returned);
      // remote the file is downloaded first (download_folder, conflict dialog) and opened by afterDownload.
      const openWith = (app) => {
        // A local macOS package (lib/bundles.js) opens like a double click in the Finder; Open in Preview is dimmed for it.
        if (!p.machine && p.bundle === true && app === "default") { openBundle(p.path, { exec, notify, platform }).finally(close); return; }
        if (!p.machine) { openChecked(p.path, { app }, { exec, notify, platform }).finally(close); return; }
        this.request({ machine: p.machine, path: p.path, reveal: app === "preview" ? "preview" : "open" });
        close();
      };
      const many = p.count >= 2 && Array.isArray(p.items) && p.items.length >= 2;
      const runSelection = (action, dest) => { this.request(selectionRequest(action, { on: p.machine ?? null, root: p.root, items: p.items, dest })); close(); };
      const toClipboard = (text, cx) => { writeClipboard(text, { cx, exec, notify, platform }).finally(close); };
      // Open in <editor> and Edit in Terminal (lib/editors.js): the popup closes once the lookup and the start returned. The name
      // comes with the props (an overlay copy never reads the config); the click loads the config itself, so the editor that
      // starts is the configured one. The free-area entry opens the shown root (p.root) as a folder.
      const config = () => loadConfig(readTextFile, appHome, home);
      const editor = (action, title, deps, target = { path: p.path }) => {
        action({ machine: p.machine ?? null, ...target }, { loadConfig: config, notify, ...deps })
          .catch((e) => notify({ title: `${title} failed`, body: String(e?.message ?? e), level: "error" })).finally(close);
      };
      return menuView(t, items, {
        open: () => openWith("default"),
        open_preview: () => openWith("preview"),
        open_editor: () => editor(openInEditor, `Open in ${ed.name}`, { hc, exec, home }, p.scope === "root" ? { path: p.root, folder: true } : { path: p.path }),
        edit_terminal: () => editor(editInTerminal, "Edit in Terminal", { focused, spaces, run }),
        // dimmed on a machine (rowMenuItems remote): Show in Finder would download first; Cmd+click still does.
        // The folder menu (scope root, local trees only) shows the tree's folder.
        reveal: () => {
          if (p.machine) { close(); return; }
          const [cmd, args] = platform.revealArgs(p.scope === "root" ? p.root : p.path);
          Promise.resolve(exec(cmd, args)).catch(() => {}).finally(close);
        },
        // The panel that shows the package expands or collapses it (pollPackage).
        // The panel that shows the folder runs it (pollSizes); the result shows in the size column and here.
        calculate_size: () => { setShared("filer-pro.sizes", requestSize(shared("filer-pro.sizes"), p.machine, p.path, this.newId(), Date.now())); close(); },
        // The panel that shows the folder makes it the root (pollGoto).
        show_as_root: () => { setShared("filer-pro.goto", { id: this.newId(), machine: p.machine ?? null, path: p.path, ...(p.tree ? { tree: p.tree } : {}) }); close(); },
        // The panel that shows the root turns the mode on (pollSelect); a free area start (scope root) has no row.
        select_files: () => { setShared("filer-pro.select", { id: this.newId(), mode: "start", machine: p.machine ?? null, root: p.root, path: p.scope === "root" ? null : p.path, ...(p.tree ? { tree: p.tree } : {}) }); close(); },
        package_contents: () => { setShared("filer-pro.package", { id: this.newId(), machine: p.machine ?? null, path: p.path, show: p.contents !== true, ...(p.tree ? { tree: p.tree } : {}) }); close(); },
        download: () => send({}),
        download_to: () => { pickFolder({ prompt: "Download here" }).then(dir => { if (dir) send({ dest_dir: dir }); else close(); }).catch(close); },
        // p.folder is the drop target of the row (its folder, or the tree's root); the request is the one a drop sends. Cancel sends nothing.
        upload: () => { Promise.resolve(herdr.pickFiles({ prompt: "Upload", multiple: true })).then((paths) => { const r = uploadRequest({ on: p.machine ?? null, folder: p.folder, paths }); if (r) this.request(r); close(); }).catch(close); },
        upload_to: () => { const r = uploadRequest({ on: p.uploadTo, folder: p.uploadDir, paths: many ? p.items.map((i) => i.path) : [p.path] }); if (r) this.request(r); close(); },
        download_here: () => (many ? runSelection("download_to", p.downloadDir) : send({ dest_dir: p.downloadDir })),
        upload_folder: () => { Promise.resolve(pickFolder({ prompt: "Upload" })).then((dir) => { const r = dir ? uploadRequest({ on: p.machine ?? null, folder: p.folder, paths: [dir] }) : null; if (r) this.request(r); close(); }).catch(close); },
        extract_here: () => act({ action: "extract", path: p.path, how: "here" }),
        extract_to: () => act({ action: "extract", path: p.path, how: "to" }),
        copy: () => act({ action: "clip", path: p.path, is_dir: p.isDir === true, root: p.root }),
        cut: () => act({ action: "clip", path: p.path, is_dir: p.isDir === true, cut: true, root: p.root }),
        paste: () => act({ action: "paste", folder: p.folder, root: p.root }),
        copy_path: (cx) => toClipboard(shellPath(p.path), cx),
        copy_relative_path: (cx) => toClipboard(shellPath(relativePath(p.root, p.path)), cx),
        new_folder: () => { close(); openOverlay({ mod: "filer-pro", props: { view: "mkdir", machine: p.machine, path: p.folder }, kind: "dialog", modal: true, width: 440, height: 220 }); },
        // isDir only picks the selection: a package's name is selected without its extension, as for a file.
        rename: () => { close(); openOverlay({ mod: "filer-pro", props: { view: "rename", machine: p.machine, path: p.path, root: p.root, isDir: p.isDir === true && p.bundle !== true }, kind: "dialog", modal: true, width: 440, height: 220 }); },
        permissions: () => { close(); openOverlay({ mod: "filer-pro", props: { view: "permissions", machine: p.machine, path: p.path, root: p.root, isDir: p.isDir === true }, kind: "dialog", modal: true, ...PERMS_SIZE }); },
        delete: () => act({ action: "delete", path: p.path, root: p.root }),
        // Show Hidden Files (#112): flips hide_dotfiles in the config file like the Settings dialog saves it; every panel copy
        // then reads the config again and reloads its trees (checkConfig). p.hidden: the setting when the menu opened.
        toggle_hidden: () => {
          saveSettings({ hide_dotfiles: p.hidden !== true }, { readTextFile, writeTextFile, path: `${appHome()}/filer-pro.json` })
            .then((out) => { if (out.ok) setShared("filer-pro.config", { at: Date.now() }); else notify({ title: "Show Hidden Files", body: out.error, level: "error" }); })
            .catch((e) => notify({ title: "Show Hidden Files", body: String(e?.message ?? e), level: "error" })).finally(close);
        },
        // The menu for several rows (#99): p.items is the collapsed selection; Paste and the rest above stay as they are.
        ...(many ? {
          download: () => runSelection("download"),
          download_to: () => { pickFolder({ prompt: "Download here" }).then((dir) => { if (dir) runSelection("download_to", dir); else close(); }).catch(close); },
          copy: () => runSelection("copy"),
          cut: () => runSelection("cut"),
          delete: () => runSelection("delete"),
          copy_path: (cx) => toClipboard(pathsText(p.items), cx),
          clear_selection: () => { setShared("filer-pro.select", { id: this.newId(), mode: "clear", machine: p.machine ?? null, root: p.root, ...(p.tree ? { tree: p.tree } : {}) }); close(); },
        } : {}),
      });
    }
    if (p.view === "settings" && this.settings) {
      return settingsView(t, this.settings, {
        onCancel: close,
        onSave: (cx) => submitSettings(this.settings, { readTextFile, writeTextFile, path: `${appHome()}/filer-pro.json` }, cx).then((saved) => {
          if (!saved) return;
          setShared("filer-pro.config", { at: Date.now() }); // every panel copy reads the config again (checkConfig)
          close();
        }),
        onCheck: (cx) => this.checkNow(cx),
        // The update prompt of the gold box: to the clipboard, then a short toast (a failure has its own).
        onCopy: (text, cx) => writeClipboard(text, { cx, exec, notify, platform }).then((r) => {
          if (r.ok) notify({ title: "Copied", body: "Paste it to your agent in Herdr.", level: "success", timeout: 2500 });
        }),
        onChoose: (cx, key) => this.chooseFolder(cx, key),
      }, shared("filer-pro.update"));
    }
    if (p.view === "rename" || p.view === "mkdir") return nameView(t, this.dialog, { onCancel: close, onSubmit: (name, cx) => this.submitName(name, cx) });
    if (p.view === "goto") return gotoView(t, this.dialog, this.gotoIo, { onCancel: close });
    if (p.view === "permissions" && this.perms) {
      return permsView(t, this.perms, {
        onCancel: close,
        onApply: (cx) => this.applyPermissions(cx),
        onRecursive: (cx) => this.toggleRecursive(cx),
      });
    }
    if (p.view === "file") return this.fileOverlay(t, cx);
    const pending = shared("filer-pro.pending");
    if (p.view !== "conflict" || !pending) return div();
    return conflictView(t, pending, { all: this.all }, {
      onChoose: (choice) => { setShared("filer-pro.answer", { batch: pending.batch, choice, apply_to_all: this.all === true }); close(); },
      onToggleAll: (cx) => { this.all = !this.all; cx.notify(); },
    });
  }

  // Settings dialog, Check now: one request to GitHub from this copy, also with the daily check off (a click asks
  // for it). A result is stored in shared filer-pro.update for the panels while the daily check is on (the lease
  // holder's next pass then sees a fresh check); a failure keeps the last known release.
  checkNow(cx, fetchFn = globalThis.fetch) {
    const s = this.settings;
    if (!s || s.check.phase === "checking") return;
    s.check = { phase: "checking" };
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await fetchRelease(fetchFn, (ms) => cx.sleep(ms));
      if (r.error) s.check = { phase: "failed" };
      else {
        const state = { at: Date.now(), local: s.version, latest: r.tag };
        if (s.version && shared("filer-pro.settings")?.config?.update_check !== false) setShared("filer-pro.update", state);
        s.check = { phase: "done", state };
      }
      cx.notify();
    });
  }

  // Settings dialog, Choose…: the system folder picker; a folder in the home folder is written with ~/.
  chooseFolder(cx, key = "download_folder") {
    const f = this.settings?.fields[key];
    if (!f) return;
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Choose" }).catch(() => null);
      if (!dir) return;
      f.value = tilde(dir, this.settings.home);
      f.input.set_value(f.value);
      f.error = null;
      cx.notify();
    });
  }

  // The rename and new-folder dialogs do the work themselves (not through a request file): they must show a
  // refusal in their own error line and stay open with the typed name, and only a success closes them.
  async submitName(name, cx) {
    const p = props(), r = this.dialog, mkdir = p.view === "mkdir";
    if (r.busy) return;
    r.busy = true; r.error = null; cx?.notify();
    let out;
    try { out = mkdir ? await this.fileOps.mkdir({ on: p.machine ?? null, path: p.path, name }) : await this.fileOps.rename({ on: p.machine ?? null, path: p.path, root: p.root, name }); }
    catch (e) { out = { ok: false, error: String(e?.message ?? e) }; }
    r.busy = false;
    // Also after a failure: on a machine it may still have happened (lib/requests.js changedAfter).
    if (!out.ok) { setShared("filer-pro.changed", { at: Date.now() }); r.error = out.error; cx?.notify(); return; }
    // expand: the panel opens the parent folder, so the new folder is visible.
    setShared("filer-pro.changed", { at: Date.now(), ...(mkdir ? { expand: { machine: p.machine ?? null, folder: p.path } } : {}) });
    const toast = successToast({ action: mkdir ? "mkdir" : "rename", path: p.path }, out);
    if (toast) notify(toast);
    try { closeOverlay(p.overlay); } catch {}
  }

  // Go to Path: the dialog resolves the typed path on the tree's machine and stays open with a message when nothing is
  // there; a hit goes to the panel through shared("filer-pro.goto") with jump (pollGoto), like Show as Root.
  async submitGoto(text, cx) {
    const p = props(), r = this.dialog;
    if (r.busy) return;
    r.busy = true; r.error = null; cx?.notify();
    let out;
    try { out = parseGoto(await exec("sh", ["-c", GOTO_SCRIPT, "goto", text.trim(), p.root ?? ""], { on: p.machine ?? null })); }
    catch (e) { out = { error: String(e?.message ?? e) }; }
    r.busy = false;
    if (out.error) { r.error = out.error; cx?.notify(); return; }
    setShared("filer-pro.goto", { id: this.newId(), machine: p.machine ?? null, path: out.folder, file: out.file, tree: p.tree, jump: true });
    try { closeOverlay(p.overlay); } catch {}
  }

  // Permissions dialog: read the mode and owner of the entry (behind a link: of its target).
  loadPermissions(cx) {
    const p = props(), s = this.perms;
    cx.spawn(async (cx) => {
      let out;
      try { out = await this.fileOps.permissions({ on: p.machine ?? null, path: p.path }); }
      catch (e) { out = { ok: false, error: String(e?.message ?? e) }; }
      if (!out.ok) failed(s, out.error);
      else { loaded(s, out); showProbe(s, s); }
      cx.notify();
    });
  }

  // "Apply to enclosed items": the first tick counts the entries inside (bounded, may stay unknown) for the notes; Apply
  // does not wait for it.
  toggleRecursive(cx) {
    const p = props(), s = this.perms;
    setRecursive(s, !s.recursive);
    if (needsCount(s)) {
      s.counting = true;
      cx.spawn(async (cx) => {
        let n = null;
        try { n = await this.fileOps.permissionsCount({ on: p.machine ?? null, path: p.path }); } catch {}
        counted(s, n);
        cx.notify();
      });
    }
    cx.notify();
  }

  // Apply: writes at once (the warnings were shown live). A refusal stays in the dialog; a result that differs from the
  // request (the system dropped or kept a bit) is reported as a warning after the row reloaded.
  async applyPermissions(cx) {
    const p = props(), s = this.perms;
    if (!canApply(s)) return;
    s.busy = true; s.error = null; cx?.notify();
    let out;
    try { out = await this.fileOps.chmod({ on: p.machine ?? null, path: p.path, root: p.root, mode: s.mode, recursive: s.recursive }); }
    catch (e) { out = { ok: false, error: String(e?.message ?? e) }; }
    s.busy = false;
    // Also after a failure: a recursive change may have run halfway. perms names the entry, so the copy whose open file
    // it covers probes it again (edit check and mode, issue #41); every other copy only compares its text.
    setShared("filer-pro.changed", { at: Date.now(), perms: { machine: p.machine ?? null, path: p.path, recursive: s.recursive === true } });
    if (!out.ok) { s.error = out.error; cx?.notify(); return; }
    const name = baseName(p.path);
    if (out.mismatch) notify({ title: "Permissions differ from the request", body: mismatchText(name, out.requested, out.mode), level: "warning" });
    else notify({ title: "Permissions changed", body: `${name}: ${formatChange(s.original, s.mode)}${s.recursive ? " (with everything inside)" : ""}`, level: "success" });
    try { closeOverlay(p.overlay); } catch {}
  }

  // Esc or closing the dialog without a choice counts as Cancel.
  // A dirty edit buffer is written to unsaved/ first (the app closes the dialog or panel without asking).
  async close() {
    const e = this.edit;
    if (e) {
      if (e.dirty) await this.keepUnsaved(e);
      else this.dropMirror(e);
      this.edit = null;
      this.releaseEdit(e);
    }
    if (props()?.view === "file") {
      // saved: a file saved above 1 MiB here, which the panel cannot read back; it takes this text over (pollFull).
      if (props().full) { this.fullState = "closed"; setShared("filer-pro.fullscreen", { id: props().full, state: "closed", at: Date.now(), saved: this.bigSaved?.path === this.file ? this.bigSaved : null }); }
      this.code?.release(); this.code = null; this.file = null; this.doc = null; this.loader = null; return;
    }
    if (props()?.view !== "conflict") return;
    const a = closeAnswer(this.batchId, shared("filer-pro.pending"), shared("filer-pro.answer"));
    if (a) setShared("filer-pro.answer", a);
  }

  // Local only (a machine has no folder watch; it reloads on the triggers of refresh, issue #31). The watch is
  // recursive and reports everything below the root, also ignored folders: only a batch that can change what the
  // panel shows refreshes it (watchPlan, issue #42: the root's and the expanded folders' entries, the open file,
  // the git index, HEAD and refs), through the same gate as filer-pro.changed (at most one refresh per second, a
  // later change caught up by the 250 ms tick). The open file is read again only when the batch names it.
  watch(root, cx, tree = this.trees.follow) {
    if (tree.on || tree.watched === root || !watchable(root, home())) return;
    tree.watched = root;
    const context = tree.context;
    cx.spawn(async cx => {
      try {
        // herdr watches the canonical root (/tmp/x arrives as /private/tmp/x, symlinks resolved): resolved once per
        // watch, so its paths compare. Without it (null) the root as given is compared; a path under neither falls
        // back to a full refresh (watchPlan).
        let real = null;
        const resolved = this.realRoot(root).then((r) => { real = r; });
        while (tree.context === context) {
          const paths = await watchFolder(root);
          await resolved;
          if (!this.current(context)) continue;
          let plan = watchPlan(paths, this.watchOpts(root, real, tree));
          // A path with the open file's name below another folder: the file's folder may be a symlink. Its real path is
          // resolved once per open file (one exec), then the file is matched exactly (watchOpts).
          const open = this.fileSide().tree === tree ? this.file : null;
          if (plan.file === "text" && open?.includes("/") && tree.fileReal?.file !== open) {
            const dir = await this.realRoot(joinPath(root, parentOf(open)));
            if (!this.current(context)) continue;
            if (this.file === open) { tree.fileReal = { file: open, dir }; plan = watchPlan(paths, this.watchOpts(root, real, tree)); }
          }
          if (!plan.refresh) continue;
          const file = !open ? 0 : plan.file === "named" ? FILE_NAMED : plan.file === "text" ? FILE_TEXT : 0;
          tree.fileWanted = Math.max(tree.fileWanted ?? 0, file);
          this.reload.mark();
          if (this.reload.take(tree.loading)) this.refresh(cx, {}, tree);
        }
      }
      catch { if (tree.context === context) tree.watched = null; }
    });
  }

  // Local only. The root watch never reports the .git of a repository above the root (the root is a subfolder of it,
  // also through a symlink), so git add, commit, reset --soft or restore --staged there would leave the marks stale.
  // While the prefix is not "", the folders of that .git are watched too (gitWatchDirs: the common dir, which holds a
  // linked worktree's git dir, and a git dir elsewhere); only index, HEAD, refs/ and packed-refs refresh (gitWatchHit),
  // through the same gate as the root watch. place comes from the refresh's rev-parse: no exec of its own. A new place
  // starts new loops; the old ones, and all of them after a root change or at the repository top, end at their next batch.
  watchGit(place, cx, tree = this.trees.follow) {
    const dirs = tree.on ? [] : gitWatchDirs(place);
    const id = dirs.join("\n");
    if ((tree.gitWatch?.id ?? "") === id) return;
    if (!dirs.length) { tree.gitWatch = null; return; }
    const watch = { id }, context = tree.context;
    tree.gitWatch = watch;
    for (const dir of dirs) cx.spawn(async cx => {
      try {
        while (tree.context === context && tree.gitWatch === watch) {
          const paths = await watchFolder(dir);
          if (tree.gitWatch !== watch || !this.current(context) || !gitWatchHit(paths, place)) continue;
          this.reload.mark();
          if (this.reload.take(tree.loading)) this.refresh(cx, {}, tree);
        }
      }
      catch { if (tree.gitWatch === watch) tree.gitWatch = null; }
    });
  }

  // What watchPlan compares a batch with: the root (as given and as resolved), every expanded folder whose real path
  // lies elsewhere (a symlinked folder, from its listing) and, once resolved, the open file's real folder. A link
  // target outside the root is never reported (herdr watches the root only), so a change there shows at the next
  // refresh.
  watchOpts(root, real, tree = this.trees.follow) {
    const base = real ?? root, file = this.fileSide().tree === tree ? this.file : null, f = tree.fileReal;
    const links = [...(tree.realFolders ?? [])].filter(([rel, p]) => tree.folders.has(rel) && watchRel(p, [base]) !== rel);
    const fileKnown = Boolean(file && f?.file === file && f.dir);
    if (fileKnown) links.push([parentOf(file), f.dir]);
    return { roots: [root, real], links, folders: [...tree.folders, ...tree.pending], file, fileKnown, hide: this.conf };
  }

  // The root as the file system names it (cd -P), or null (local Windows, or the folder cannot be entered).
  async realRoot(root) {
    if (window()?.platform === "windows") return null;
    try {
      const r = await exec("sh", ["-c", 'cd -P -- "$1" && pwd -P', "sh", root]);
      const out = r?.code === 0 ? String(r.stdout ?? "").replace(/\n$/, "") : "";
      return out.startsWith("/") ? out : null;
    } catch { return null; }
  }

  // An overlay copy has a fixed context: the focused terminal may change while it is open.
  current(context) {
    const tree = this.treeOf(context);
    return Boolean(tree) && tree.context === context && (context.fixed || this.target().key === context.key);
  }

  // The tree a context belongs to (the lower tree's context says so; every other one is the upper tree's).
  treeOf(context) { return context?.tree === "pinned" ? this.trees.pinned : this.trees.follow; }

  // The focused terminal's location ({ cwd, on, space }) and the root shown for it: its folder, or the folder navigated
  // to from there with Up or Go to / (issue #59), until Back to the terminal's folder (a cd there does not end it). key: the context key
  // (the location, plus the root while it differs), so the tree state is kept per location and shown root (this.saved).
  target() {
    const loc = location(), pane = paneId(focused()), nav = this.nav ??= new Map();
    const root = shownRoot(nav, pane, loc), away = Boolean(pane && nav.has(pane));
    // While navigated the key leaves out the terminal's folder: a cd there does not move or reload the tree.
    return { ...loc, root, away, key: JSON.stringify(away ? { on: loc.on, space: loc.space, root } : loc) };
  }

  // Shows root instead of the current one for the focused terminal (Up, Go to /; the terminal's own folder ends the
  // override). Expanded folders, packages and the open file are carried over where they lie inside
  // the new root (lib/navigate.js carry). Refused while the open file has unsaved changes.
  navigate(root, cx, tree = this.trees.follow) {
    if (!root || !tree.context || root === tree.root) return;
    const own = this.ownsFile(tree);
    if (own && this.edit?.dirty) { notify({ title: "Filer Pro", body: "Unsaved changes in the open file", level: "error" }); return; }
    if (tree.id === "pinned") {
      // One root for all spaces and copies (shared); nothing is carried, the selection ends with the old root.
      const stored = readLocalTree(shared(LOCAL_TREE_KEY)), next = writeLocalTree(stored, { root });
      if (next !== stored) setShared(LOCAL_TREE_KEY, next);
      tree.want = root;
      this.refresh(cx, {}, tree);
      cx.notify();
      return;
    }
    if (!setRoot(this.nav ??= new Map(), paneId(focused()), location(), root)) return;
    const state = carry({ folders: tree.folders, packages: tree.packages, selected: tree.selected, file: own ? this.file : null, lastOpened: tree.lastOpened }, tree.root, root);
    this.carried = { key: this.target().key, ...state, selecting: tree.selecting === true }; // the anchor is not carried
    this.refresh(cx, {}, tree);
    cx.notify();
  }

  async loadFolder(path, context) {
    const tree = this.treeOf(context);
    if (!tree) return;
    const { on, cwd: root } = context;
    let entries;
    try {
      entries = await directory(path ? joinPath(root, path) : root, on, this.conf.list_per_folder, this.conf, Boolean(path) && !on, this.conf.show_sizes === true);
    } catch (e) {
      // A folder that cannot be read or searched shows a note instead of looking empty (issue #49); the root has the message below the tree.
      if (e?.denied && this.current(context) && (!path || tree.folders.has(path))) { tree.entries.set(path, Object.assign([], { denied: true })); return; }
      // An open subfolder that was renamed or deleted just leaves the tree, with everything below it.
      if (path && e?.missing && this.current(context)) { pruneFolder(tree.folders, tree.entries, path); return; }
      throw e;
    }
    if (!this.current(context) || (path && !tree.folders.has(path))) return;
    // The folder's real path (local): a folder reached through a symlink matches the folder watch's paths (watchOpts).
    if (path) { tree.realFolders ??= new Map(); if (entries.real?.startsWith("/")) tree.realFolders.set(path, entries.real); else tree.realFolders.delete(path); }
    const { list_per_folder: perFolder, list_total: total } = this.conf;
    const used = [...tree.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    tree.entries.set(path, entries.slice(0, Math.max(0, Math.min(perFolder, total - used))).sort((a, b) => Number(sortsAsFolder(b)) - Number(sortsAsFolder(a)) || a.name.localeCompare(b.name)));
    if (entries.length > perFolder || used + entries.length > total) tree.limited = true;
  }

  // Reloads the tree (listing and git marks) of the shown folder; opts.file also the open file afterwards (reloadOpen),
  // opts.force probes it even when its text is unchanged. One flight at a time: a call during a reload is remembered
  // and runs once when it ends, so triggers never stack and none is lost (issue #31). All in cx.spawn: a slow machine
  // never blocks drawing.
  refresh(cx, { file = 0, force = false } = {}, tree = this.trees.follow) {
    const pinned = tree.id === "pinned";
    // cwd: the shown root (the terminal's folder or the one navigated to); listing, git and the watch use it. The lower
    // tree never looks at the terminal: its root is the one asked for (navigate, syncPinned) or the one it has.
    const want = tree.want ?? tree.context?.cwd ?? null;
    const { root: cwd, on, key: next } = pinned ? { root: want, on: null, key: pinnedContext(want).key } : this.target();
    if (pinned && !cwd) return;
    if (next !== tree.context?.key) {
      // A file opened from the other tree is not touched by a switch of this one.
      const own = this.ownsFile(tree);
      if (own && this.edit?.dirty) return; // the buffer stays with its file until it is saved or discarded
      if (!pinned && tree.context) this.saved.set(tree.context.key, { folders: tree.folders, packages: tree.packages, selected: tree.selected, selecting: tree.selecting === true, file: own ? this.file : this.saved.get(tree.context.key)?.file ?? null, lastOpened: tree.lastOpened });
      // A navigation carries the tree along (navigate); a switch of terminal or folder restores what was left there.
      const saved = pinned ? null : this.carried?.key === next ? this.carried : this.saved.get(next);
      if (!pinned) this.carried = null;
      tree.context = pinned ? pinnedContext(cwd) : { key: next, cwd, on, tree: "follow" }; tree.root = cwd; tree.on = on; tree.entries = new Map(); tree.realFolders = new Map(); tree.fileReal = null; tree.folders = new Set(saved?.folders); tree.packages = new Set(saved?.packages);
      tree.pending = new Set(); tree.marks = {}; if (own) this.show(null); tree.watched = null; tree.gitWatch = null; tree.error = null; tree.limited = false;
      tree.loading = false; tree.again = false; tree.fileWanted = 0; tree.fileForce = false; tree.lastOpened = saved?.lastOpened ?? null;
      // anchor and base are not restored. The other tree's live selection wins over a restored one (one selection at a time).
      const other = [this.trees.follow, this.trees.pinned].some((o) => o && o !== tree && (o.selected?.size || o.anchor || o.selecting === true));
      this.setSelection({ selected: new Set(other ? null : saved?.selected) }, tree); tree.selecting = !other && saved?.selecting === true;
      if (own && saved?.file) this.show(saved.file, cx, { tree }); // read fresh: no file reload needed
      file = 0; force = false;
    }
    if (this.fileSide().tree !== tree) { file = 0; force = false; } // only the open file's tree reloads it
    tree.fileWanted = Math.max(tree.fileWanted ?? 0, file === true ? FILE_ALL : file || 0);
    if (force) tree.fileForce = true;
    if (!cwd) return;
    if (tree.loading) { tree.again = true; return; }
    const context = tree.context;
    tree.loading = true;
    tree.limited = false;
    cx.spawn(async cx => {
      try {
        // An open folder that a hide setting now hides leaves the tree, with everything below it (it would still use up list_total).
        for (const path of [...tree.folders]) if (hiddenPath(path, this.conf)) pruneFolder(tree.folders, tree.entries, path);
        for (const path of ["", ...tree.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        // Locally the same exec also names the git dir and common dir (watchGit); a machine keeps the plain call.
        const top = await exec("git", on ? ["rev-parse", "--show-prefix"] : GIT_PLACE_ARGS, { cwd, on }).catch(() => null);
        const marks = {};
        let place = null;
        if (top?.code === 0) {
          place = on ? null : gitPlace(top.stdout);
          const prefix = place ? place.prefix : gitPrefix(top.stdout.split("\n")[0] + "\n");
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, this.conf.list_total)) {
            const xy = entry.slice(0, 2), rel = rootRelative(prefix, entry.slice(3));
            if (rel !== null) marks[joinPath(tree.root, rel)] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        tree.marks = marks; tree.error = null; this.watch(cwd, cx, tree); this.watchGit(place, cx, tree);
        this.pruneSelected(tree); // a row deleted or renamed outside the panel leaves the selection
      } catch (e) { if (this.current(context)) tree.error = String(e); }
      finally {
        if (tree.context === context) tree.loading = false;
        cx.notify();
        // The end of a flight: a trigger from meanwhile runs the next one; else the open file follows (after the tree,
        // so this copy never has two commands on a machine at once).
        if (tree.context === context && this.current(context)) {
          if (tree.again) { tree.again = false; this.refresh(cx, {}, tree); }
          else if (tree.fileWanted) {
            const opts = { force: Boolean(tree.fileForce), textOnly: tree.fileWanted === FILE_TEXT, named: tree.fileWanted === FILE_NAMED };
            tree.fileWanted = 0; tree.fileForce = false;
            if (this.fileSide().tree === tree) this.reloadOpen(cx, opts);
          }
        }
      }
    });
  }

  // A click on a folder row (issue #90): it toggles; with double_click_folders the second press of a double click shows the
  // folder as root instead (lib/clicks.js folderClick). A package whose contents are shown keeps the plain toggle.
  clickFolder(path, bundle, e, cx, tree = this.trees.follow) {
    const action = folderClick(e, this.conf.double_click_folders === true && !bundle);
    if (action === "toggle") this.toggle(path, cx, tree);
    else if (action === "root") this.navigate(joinPath(tree.root, path), cx, tree);
  }

  // The only writer of the selection fields of a tree.
  setSelection({ selected, anchor = null, base = null } = {}, tree = this.trees.follow) {
    tree.selected = new Set(selected);
    tree.anchor = anchor;
    tree.base = base;
  }

  clearSelected(tree = this.trees.follow) { this.setSelection(clearSelection(), tree); }

  // Only one tree holds a selection at a time (one selection bar): a click or a menu in a tree ends the other one's,
  // checkbox mode included. -> true when something was cleared.
  dropOtherSelection(tree) {
    let cleared = false;
    for (const other of [this.trees.follow, this.trees.pinned]) {
      if (!other || other === tree || !(other.selected?.size || other.anchor || other.selecting === true)) continue;
      this.clearSelected(other); other.selecting = false; cleared = true;
    }
    return cleared;
  }

  // The tree that holds the selection (or the checkbox mode), if any: the one the selection bar belongs to.
  selectionTree() {
    return this.shownTrees().find((t) => t.selected?.size || t.anchor || t.selecting === true) ?? null;
  }

  // The selection as actions see it: a folder stands for what lies inside it, in tree order (rows that are not shown last).
  selectedItems(tree = this.trees.follow) {
    const shown = this.visible(tree).filter((r) => !r.entry.note).map((r) => r.path);
    const rest = [...(tree.selected ?? [])].filter((p) => !shown.includes(p)).sort();
    return collapse([...shown.filter((p) => tree.selected?.has(p)), ...rest])
      .map((p) => ({ path: joinPath(tree.root, p), isDir: this.entryAt(p, tree)?.dir === true }));
  }

  // Drops selected rows that the loaded listings no longer hold; the anchor goes with its row.
  pruneSelected(tree = this.trees.follow) {
    if (!tree.selected?.size) return;
    const next = prune(tree.selected, tree.entries);
    if (next.size === tree.selected.size) return;
    const real = (p) => p != null && Boolean(this.entryAt(p, tree)) && !this.entryAt(p, tree).note;
    this.setSelection({ selected: next, anchor: real(tree.anchor) ? tree.anchor : null, base: tree.base && new Set([...tree.base].filter((p) => next.has(p))) }, tree);
  }

  // A click on a tree row with several rows selectable (lib/clicks.js rowClick, lib/selection.js).
  clickRow(path, dir, bundle, e, cx, tree = this.trees.follow) {
    const kind = rowClick(e, { multi: this.conf.multi_select === true, selecting: tree.selecting === true, toggleKey: this.conf.select_toggle_click, rangeKey: this.conf.select_range_click, remoteBinary: Boolean(tree.on) && !dir && isBinaryName(path) });
    if (kind !== "reveal") this.dropOtherSelection(tree);
    if (kind === "toggle" || kind === "range") {
      const order = this.visible(tree).filter((r) => !r.entry.note).map((r) => r.path);
      this.setSelection(applyClick({ selected: tree.selected ?? new Set(), anchor: tree.anchor ?? null, base: tree.base ?? null }, kind, path, order), tree);
      cx.notify();
    } else if (kind === "reveal") this.reveal(path, tree);
    else if (kind === "row") {
      if (tree.selected?.size || tree.anchor) { this.clearSelected(tree); cx.notify(); } // a lone anchor (toggled off) goes too
      if (dir) this.clickFolder(path, bundle, e, cx, tree); else this.clickFile(path, bundle, e, cx, tree);
    }
  }

  toggle(path, cx, tree = this.trees.follow) {
    if (tree.folders.has(path)) {
      for (const folder of [...tree.folders]) if (folder === path || folder.startsWith(path + "/")) {
        tree.folders.delete(folder);
        tree.entries.delete(folder);
      }
      // A collapsed package is a file row again (lib/bundles.js), and so is every package shown below it.
      for (const p of [...(tree.packages ?? [])]) if (p === path || p.startsWith(path + "/")) tree.packages.delete(p);
      this.pruneSelected(tree); // rows below the folder are hidden now
    } else {
      tree.folders.add(path);
      if (!tree.entries.has(path) && !tree.pending.has(path)) {
        const context = tree.context;
        tree.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) tree.error = String(e); }
          finally { if (tree.context === context) tree.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Show Package Contents (show true) expands a macOS package like a folder; Hide (false) collapses it, and it is a
  // file row again. path: relative to the root.
  showPackage(path, show, cx, tree = this.trees.follow) {
    tree.packages ??= new Set();
    if (show) {
      tree.packages.add(path);
      if (!tree.folders.has(path)) this.toggle(path, cx, tree);
    } else if (tree.folders.has(path)) this.toggle(path, cx, tree);
    else tree.packages.delete(path);
  }

  // The menu copy asks through shared("filer-pro.package") = { id, machine, path, show }: this copy applies it once,
  // when it shows that machine and a folder above the path. Called from render, where cx.notify() throws (and the
  // host shows that as an error toast): showPackage runs in a task, whose cx may redraw.
  pollPackage(cx) {
    const r = shared("filer-pro.package");
    if (!r?.id || r.id === this.packageSeen) return;
    this.packageSeen = r.id;
    const tree = this.requestTree(r, (t) => Boolean(expandPath({ machine: r.machine ?? null, folder: r.path }, t.root, t.on)));
    if (!tree) return;
    const rel = expandPath({ machine: r.machine ?? null, folder: r.path }, tree.root, tree.on);
    cx.spawn(async (cx) => this.showPackage(rel, r.show === true, cx, tree));
  }

  // The tree a shared request (Show as Root, Show Package Contents, Select Files) is for: the tree the menu came from
  // (r.tree), else the upper tree first, else the lower one, never both. hit(tree): does that tree show the request's folder?
  requestTree(r, hit) {
    const trees = this.shownTrees();
    if (r.tree === "follow" || r.tree === "pinned") { const t = trees.find((x) => x.id === r.tree); return t && hit(t) ? t : null; }
    return trees.find(hit) ?? null;
  }

  // The lower tree's shared state (lib/treestate.js readLocalTree) and the trees on screen: the upper one, and the lower one while shown.
  localTree() { return readLocalTree(shared(LOCAL_TREE_KEY)); }
  // Menu fields for transfers between the trees (#111): the other tree's place as props, the entries as transferState().
  peerProps(tree) {
    const up = this.trees.follow, low = this.trees.pinned, both = this.shownTrees().length > 1;
    if (tree.id === "pinned") return up?.on && up.root ? { uploadTo: up.on, uploadDir: up.root } : {};
    return up.on && both && low?.root ? { downloadDir: low.root } : {};
  }
  transfers(tree) {
    const peer = this.peerProps(tree);
    return { props: peer, state: transferState({ machine: tree.on, pickFiles: canUpload(), peerMachine: peer.uploadTo, lowerShown: Boolean(peer.downloadDir) }) };
  }
  shownTrees() { const p = this.trees.pinned; return p?.context && this.localTree().shown ? [this.trees.follow, p] : [this.trees.follow]; }

  // Show as Root (issue #90): the menu copy asks through shared("filer-pro.goto") = { id, machine, path }; the panel that shows
  // that machine and a folder above the path makes it the root (navigate), once. Called from render, so it runs in a task.
  pollGoto(cx) {
    const r = shared("filer-pro.goto");
    if (!r?.id || r.id === this.gotoSeen) return;
    this.gotoSeen = r.id;
    // Go to Path (jump): any folder of the tree's machine, then the file in it, as a Cmd-click on a terminal link (pollLink).
    const tree = this.requestTree(r, (t) => (r.jump ? (r.machine ?? null) === (t.on ?? null) : Boolean(expandPath({ machine: r.machine ?? null, folder: r.path }, t.root, t.on))));
    if (!tree) return;
    cx.spawn(async (cx) => {
      this.navigate(r.path, cx, tree);
      if (!r.file) return;
      if (tree.root !== r.path) { notify({ title: "Filer Pro", body: `Cannot show ${joinPath(r.path, r.file)}`, level: "error" }); return; }
      this.show(r.file, cx, { tree });
      cx.notify();
    });
  }

  // Select Files (issue #98): the menu copy asks through shared("filer-pro.select") = { id, mode, machine, root, path }. The panel that
  // shows that machine and root applies it once: "start" turns the checkbox mode on and adds the row (no path keeps the selection),
  // "clear" empties the selection. Called from render, so it runs in a task.
  pollSelect(cx) {
    const r = shared("filer-pro.select");
    if (!r?.id || r.id === this.selectSeen) return;
    this.selectSeen = r.id;
    const relIn = (t) => (r.path ? expandPath({ machine: r.machine ?? null, folder: r.path }, t.root, t.on) : null);
    const tree = this.requestTree(r, (t) => (r.machine ?? null) === (t.on ?? null) && r.root === t.root && (!r.path || Boolean(relIn(t))));
    if (!tree) return;
    const rel = relIn(tree);
    cx.spawn(async (cx) => {
      if (r.mode === "clear") this.clearSelected(tree);
      else if (r.mode === "start") {
        this.dropOtherSelection(tree);
        tree.selecting = true;
        if (rel) {
          const next = new Set(tree.selected).add(rel);
          this.setSelection({ selected: next, anchor: rel, base: next }, tree);
        } else this.setSelection({ selected: tree.selected }, tree);
      }
      cx.notify();
    });
  }

  // Calculate Size (issue #58): the menu copy asks through shared filer-pro.sizes (lib/sizes.js requestSize). The panel
  // copy that shows the folder claims the request and runs SIZE_SCRIPT there (one find, never following links), with
  // FOLDER_SIZE_MS as the limit (the script stops find on the machine at that limit, lib/sizes.js; exec waits SIZE_GRACE_MS longer): a bigger tree is "Too large to calculate", a failure a toast. Called every 250 ms.
  // Another copy's claim or result redraws this one too (the value changed since the last tick).
  pollSizes(cx) {
    const map = shared("filer-pro.sizes");
    if (map !== this.sizesSeen) { this.sizesSeen = map; if (this.conf.show_sizes) cx.notify(); }
    const trees = this.shownTrees().filter((t) => t.root);
    if (!map || !trees.length) return;
    const got = claimSizes(map, (machine, path) => trees.some((t) => (machine ?? null) === (t.on ?? null) && expandPath({ machine, folder: path }, t.root, t.on) !== null), Date.now());
    if (!got) return;
    setShared("filer-pro.sizes", got.map);
    for (const { key, machine, path, id } of got.claimed) cx.spawn(async (cx) => {
      const start = Date.now();
      let outcome;
      try { outcome = sizeResult({ result: await exec("sh", sizeArgs(path, FOLDER_SIZE_MS), { on: machine, timeout: FOLDER_SIZE_MS + SIZE_GRACE_MS }), ms: Date.now() - start }); }
      catch (e) { outcome = sizeResult({ error: e, ms: Date.now() - start }); }
      setShared("filer-pro.sizes", storeSize(shared("filer-pro.sizes"), key, id, outcome));
      if (outcome.state === "failed") notify({ title: "Calculate Size failed", body: outcome.error, level: "error" });
      else if (outcome.state === "toolarge") notify({ title: "Calculate Size", body: `${TOO_LARGE}: ${baseName(path)}`, level: "info" });
      cx.notify();
    });
    cx.notify();
  }

  // The loaded entry of a path relative to the root, or undefined.
  entryAt(path, tree = this.trees.follow) {
    const name = baseName(path);
    return tree.entries?.get(parentOf(path) ?? "")?.find((e) => e.name === name);
  }

  // A Ctrl/Cmd-click on a file link in a terminal (link.js): the copy that shows the clicked terminal's machine shows the
  // file, below the shown root when it lies there, else from its own folder (navigate, as Show as Root). Once, and only
  // while the click is fresh: a copy that shows another machine leaves it to the others.
  pollLink(cx) {
    const r = shared("filer-pro.link");
    if (!r?.id || r.id === this.linkSeen || !(Date.now() - (r.at ?? 0) <= LINK_WAIT_MS)) return;
    const t = this.target();
    if ((r.machine ?? null) !== (t.on ?? null)) return;
    this.linkSeen = r.id;
    if (t.key !== this.context?.key) this.refresh(cx);
    if (this.edit?.dirty) { notify({ title: "Filer Pro", body: "Unsaved changes in the open file", level: "error" }); return; }
    const rel = expandPath({ machine: r.machine ?? null, folder: r.path }, this.root, this.on);
    if (rel === null) {
      this.navigate(parentOf(r.path), cx);
      if (this.root !== parentOf(r.path)) { notify({ title: "Filer Pro", body: `Cannot show ${r.path}`, level: "error" }); return; }
    }
    this.show(rel ?? baseName(r.path), cx, { tree: this.trees.follow });
    cx.notify();
  }

  // Request actions open and mode (askPanel in lib/requests.js): this copy answers when it shows the machine
  // and a folder above the file (the shown root, also one navigated to). It never changes what the panel follows.
  checkShow(cx) {
    const s = shared("filer-pro.show");
    if (!s?.id || s.id === this.showSeen) return;
    this.showSeen = s.id;
    if (this.target().key !== this.context?.key) this.refresh(cx);
    const bus = { getShared: shared, setShared };
    const side = this.fileSide();
    const plan = panelPlan({ on: this.on, root: this.root, file: this.file }, s);
    if (!plan.hit) { answerShow(bus, s.id, false, { ok: false, error: plan.error }); return; }
    if (s.action === "mode" && this.edit) { answerShow(bus, s.id, true, { ok: false, error: "Leave edit mode first" }); return; }
    if (s.action !== "mode" && this.edit?.dirty) { answerShow(bus, s.id, true, { ok: false, error: "Unsaved changes in the open file" }); return; }
    if (s.action === "mode") {
      if (this.doc?.kind === "image" || this.doc?.kind === "pdf") { answerShow(bus, s.id, true, { ok: false, error: this.doc.kind === "pdf" ? "PDFs have no source view" : "Images have no source view", mode: "preview" }); return; }
      const out = modeResult(joinPath(side.root, this.file), s.mode, Boolean(this.previewer && this.doc));
      if (out.ok) { this.mode = out.mode; cx.notify(); }
      answerShow(bus, s.id, true, out);
      return;
    }
    answerShow(bus, s.id, true, null); // taken, the file is loading
    this.show(plan.rel, cx, { tree: this.trees.follow, mode: s.mode, onDone: (state) => answerShow(bus, s.id, true, openResult(s.path, s.mode, state)) });
    cx.notify();
  }

  // opts (request action open): mode "source" keeps the source although a preview exists; onDone(state)
  // gets { error, mode, preview } once the file is on screen (or could not be shown).
  show(path, cx, opts = {}) {
    if (opts.tree) this.fileTree = opts.tree;
    this.leaveEdit(); this.editCheck = null; this.bigSaved = null;
    if (path !== this.file || !this.zoom) this.zoom = this.fullView ? "page" : "width"; // the zoom stays while the same file is shown again; a new file starts at Page (dialog) or Width (panel)
    this.doc2 = null; this.sharp = new Map();
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.openable = false; this.shownText = null; this.docText = null; this.waiting = null;
    if (path) this.fileSide().tree.lastOpened = path; // marked in the tree after back (show(null) keeps it)
    this.doc = null; this.mode = "source"; this.previewer = null; this.previewWidth = 0; this.previewHeight = 0; this.colorKey = null;
    this.page = opts.page ?? 1; this.pages = opts.pages ?? null; this.force = Boolean(opts.force); this.loader = null; this.loadKey = null; this.loadName = null;
    if (!path || !cx) return;
    // A macOS package is a folder: the viewer never reads it as a file (a double click opens it, see rows()).
    if (this.entryAt(path, this.fileSide().tree)?.bundle) {
      this.fileError = "This is a package: use Open, or Show Package Contents";
      cx.notify();
      opts.onDone?.({ error: this.fileError, mode: "source" });
      return;
    }
    // A known binary extension (lib/binary.js) is never read: no 1 MiB over SSH, no launch either. Locally the
    // message has an Open button; whoever wants to start an app does it before show() (clickFile).
    if (isBinaryName(path)) {
      this.fileError = BINARY_MESSAGE; this.openable = !this.fileSide().on;
      cx.notify();
      opts.onDone?.({ error: this.fileError, mode: "source" });
      return;
    }
    const { context, root, on } = this.fileSide();
    cx.spawn(async cx => {
      try {
        // Read at every click: "preview": false works from the next file on, without a restart.
        const cfg = await loadConfig(readTextFile, appHome, home), kind = previewKind(path);
        this.fileCfg = cfg; // the limits this file was prepared with: diagrams and page turns use the same
        let previewer = kind && cfg.preview ? await loadPreview() : null;
        if (this.file !== path || !this.current(context)) return;
        // The fullscreen dialog opened from an edit session: it shows and edits the handed-over buffer without reading
        // the file (which may be above 1 MiB now), before the image branch (an SVG being edited is text).
        if (this.handover?.path === path && this.showHandover(path, cx)) {
          if (previewer && kind !== "image" && kind !== "pdf") {
            cx.notify(); // the source is on screen
            try { await this.preparePreview(path, this.shownText, previewer, cx, "source"); }
            catch { this.previewer = null; this.doc = null; }
          }
          return;
        }
        if ((kind === "image" || kind === "pdf") && previewer) {
          // Images and PDFs never go through readTextFile: the probe decides, the file or its page lands in the cache.
          const loader = kind === "pdf"
            ? (this.pdfs ??= previewer.createPdfs({ exec, hc, exists: fs.exists, unlink: fs.unlink, mkdir: fs.mkdir, readFile: fs.readFile, appHome, platform: window()?.platform }))
            : (this.images ??= previewer.createImages({ exec, hc, exists: fs.exists, unlink: fs.unlink, appHome }));
          if (kind === "pdf" && this.fullView && this.spread) this.page = previewer.spreadStart(this.page); // a spread starts at its first page
          const doc = await loader.load({ on, path: joinPath(root, path), page: this.page, pages: this.pages, force: opts.force, ...this.loadLimits(cfg) });
          if (this.file !== path || !this.current(context)) return;
          if (doc.load) { this.showHint(previewer, doc, path, cx); return; }
          if (doc.error && (doc.final || extOf(path) !== "svg")) { this.fileError = doc.error; return; }
          if (!doc.error) {
            this.previewer = previewer; this.doc = doc; this.mode = "preview"; if (doc.pages) { this.page = doc.page; this.pages = doc.pages; }
            if (doc.kind === "pdf") this.pdfReady(previewer, cx);
            return;
          }
          previewer = null; // an SVG without a size: its source in the editor
        }
        // r: { ok: true, text, edit } | { ok: false, message, binary }. On a machine one bounded exec (lib/readfile.js)
        // gives the text and the edit decision (issue #39); opts.read is that result when reloadOpen already has it.
        // Locally readTextFile (no exec) and the edit probe; when it fails (over 1 MiB, not UTF-8, unreadable) the
        // same bounded exec, locally, says why or shows a file that is not UTF-8 with U+FFFD.
        let r = on ? opts.read ?? null : null;
        if (!r && !on) {
          try {
            const text = await readTextFile(joinPath(root, path), { on });
            // null: gone, or its folder cannot be searched; the bounded read below tells which (issue #49).
            r = text === null ? null
              : text.includes("\0") ? { ok: false, ...nulReason(text) } : { ok: true, text, edit: null };
          } catch {}
        }
        r ??= await this.readGuarded(joinPath(root, path), on, cfg, cx);
        if (this.file !== path || !this.current(context)) return;
        if (!r.ok) { this.fileError = r.message; this.openable = r.binary && !on; return; }
        const text = r.text;
        this.shownText = text; // what reloadOpen compares with
        this.code = EditorState.new(this.editorOptions(path, text.length > cfg.source_max_chars ? text.slice(0, cfg.source_max_chars) + "\n… (file truncated)" : text, true));
        if (text.length > cfg.source_max_chars) this.editCheck = { state: "refused", reason: "Display truncated" };
        else if (r.edit) this.applyEdit(path, r.edit, cx);
        else this.checkEdit(path, cfg, cx);
        if (previewer) {
          // The source is on screen now; the preview follows in small steps, so typing and drawing never wait for it.
          cx.notify(); // the source is on screen
          try { await this.preparePreview(path, text, previewer, cx, opts.mode === "source" ? "source" : "preview"); }
          catch { this.previewer = null; this.doc = null; }
        }
      } catch (e) { if (this.file === path && this.current(context)) this.fileError = `Cannot show this file: ${String(e?.message ?? e)}`; }
      finally {
        cx.notify();
        const mine = this.file === path && this.current(context);
        opts.onDone?.(mine ? { error: this.fileError, mode: this.mode, preview: Boolean(this.doc) } : { error: "Another file was opened meanwhile", mode: "source" });
      }
    });
  }

  // The Markdown or HTML preview of text, prepared in small steps, so typing and drawing never wait for it. It replaces
  // the shown one only while the file and the text on screen are still the ones it was made from; this.docText is that
  // text, so a preview never lags behind the source (own save, reload of a clean edit buffer). mode: set with it.
  async preparePreview(path, text, previewer, cx, mode = null) {
    const { context } = this.fileSide(), cfg = this.fileCfg ?? DEFAULTS;
    const alive = () => this.file === path && this.current(context) && this.shownText === text;
    const doc = await previewer.prepareAsync(text, { kind: previewKind(path), mermaid: cfg.mermaid, maxChars: cfg.preview_max_chars, maxDiagrams: cfg.max_diagrams }, {
      sleep: () => cx.sleep(1), alive, now: Date.now, onStep: (ms) => this.perf?.sample("preview.prepare", ms, { file: path }),
    });
    if (!doc || !alive()) return false;
    this.previewer = previewer; this.doc = doc; this.docText = text;
    if (mode) this.mode = mode;
    if (doc.diagrams) this.renderDiagrams(cx);
    return true;
  }

  // The text on screen changed in place: the Markdown or HTML preview follows (in the background). force: prepare it
  // again although it was made from this text (Refresh).
  syncPreview(cx, force = false) {
    const path = this.file, text = this.shownText, previewer = this.previewer, doc = this.doc;
    if (!path || text === null || !previewer || !doc || doc.kind === "image" || doc.kind === "pdf") return;
    if (!force && this.docText === text) return;
    cx.spawn(async (cx) => {
      try { await this.preparePreview(path, text, previewer, cx); } catch {}
      cx.notify();
    });
  }

  // The options of the source editor, read only for the display and editable for the edit mode.
  editorOptions(path, value, readonly) {
    const t = theme();
    return { language: langOf(path), readonly, soft_wrap: true, value, font_family: settings().font_family, font_size: 12,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } };
  }

  // Is the read-only editor what the viewer shows (no preview, image, PDF or error in its place)?
  sourceShown() {
    if (!this.code || this.fileError || this.loader) return false;
    return !(this.previewer && this.doc && (this.mode === "preview" || this.doc.kind === "image" || this.doc.kind === "pdf"));
  }

  // The bounded read of a file (lib/readfile.js), guarded: always resolves, also when the runtime interrupts a job.
  readGuarded(full, on, cfg, cx) {
    const after = (ms, f) => cx.timer.after(ms, () => f());
    return new Promise((done) => readFileGuarded({ exec, on, path: full, maxChars: cfg.source_max_chars, after, localPlatform: window()?.platform }, done));
  }

  // The edit decision that came with the read (no second probe). A fullscreen handover is taken first.
  applyEdit(path, edit, cx) {
    if (this.takeHandover(path, cx)) return;
    if (!this.fileSide().on && window()?.platform === "windows") { this.editCheck = { state: "refused", reason: "Editing is not available on Windows" }; return; }
    this.editCheck = edit.ok ? { state: "ok", info: edit.info } : { state: "refused", reason: edit.reason };
  }

  // The dialog's show() with a handover: the buffer's file text read-only, edit mode with the buffer on top, no read.
  // A buffer above 1 MiB verifies by size and hash on a reload, as after a save there (bigSaved). -> false when the
  // handover could not be taken; nothing of it stays and show() reads the file instead.
  showHandover(path, cx) {
    const h = this.handover, text = h.info?.text;
    if (typeof text !== "string") { this.handover = null; return false; }
    this.shownText = text;
    this.code = EditorState.new(this.editorOptions(path, text, true));
    if (this.takeHandover(path, cx)) {
      const size = Number(h.info.size);
      if (size > EDIT_MAX_BYTES && h.info.hash) this.bigSaved = { path, size, hash: h.info.hash, text, eol: h.info.eol, mode: h.info.mode };
      return true;
    }
    this.code.release(); this.code = null; this.shownText = null; this.editCheck = null;
    return false;
  }

  // Probes the open file in the background (lib/textedit.js): this.editCheck says whether Edit is possible and why not.
  checkEdit(path, cfg, cx) {
    if (this.takeHandover(path, cx)) return;
    const { context, root, on } = this.fileSide();
    if (!on && window()?.platform === "windows") { this.editCheck = { state: "refused", reason: "Editing is not available on Windows" }; return; }
    const check = this.editCheck = { state: "checking" };
    cx.spawn(async (cx) => {
      // Guarded: an interrupted, failed or unanswered check still ends, as a refusal with its reason, never "Checking…".
      const after = (ms, f) => cx.timer.after(ms, () => f());
      const r = await new Promise((done) => probeFileGuarded({ exec, on, path: joinPath(root, path), maxChars: cfg.source_max_chars, after }, done));
      if (this.editCheck !== check || this.file !== path || !this.current(context)) return;
      this.editCheck = r.ok ? { state: "ok", info: r.info } : { state: "refused", reason: r.reason };
      cx.notify();
    });
  }

  // Edit on: a second, editable EditorState with the file's text (the read-only one stays for the display).
  // from (the fullscreen handover, see openFull): { text, id, mirrorPath, wroteFile } of the panel's buffer, so the
  // unsaved text, its dirty state and its mirror file carry over. -> true when edit mode is on.
  enterEdit(cx, from = null) {
    const c = this.editCheck;
    if (this.edit || c?.state !== "ok" || !this.sourceShown() || this.full) return false;
    const info = c.info, text = from ? from.text : info.text, state = EditorState.new(this.editorOptions(this.file, text, false));
    // An editor that rewrites the text (tabs, line ends) would make every file look changed.
    if (state.value() !== text) {
      state.release();
      this.editCheck = { state: "refused", reason: "The editor changes this file's text" };
      cx.notify();
      return false;
    }
    const history = createHistory();
    history.reset(info.text);
    if (text !== info.text) history.record(text, 0); // one Undo step back to the file's text
    const e = this.edit = { state, history, info, dirty: text !== info.text, applying: null, prompt: null, message: null, modeBefore: null, busy: false, copy: null,
      mirrored: null, mirrorAt: 0, wroteFile: Boolean(from?.wroteFile), id: from?.id ?? this.newId(), context: this.fileSide().context, wasFixed: Boolean(this.fileSide().context?.fixed) };
    e.mirrorPath = from?.mirrorPath ?? `${appHome()}/filer-pro/unsaved/${mirrorName(e.id, baseName(this.file))}`;
    if (this.fileSide().context) this.fileSide().context.fixed = true; // the file stays open while the focus moves
    state.on("change", (_ev, cx) => this.editChanged(cx));
    // The dialog has no other timer (it stays passive until editing starts): this one runs the mirror for it.
    if (props()?.overlay && !this.mirrorTimer) { this.mirrorTimer = true; cx.timer.every(2000, (cx) => this.mirrorUnsaved(cx)); }
    cx.notify();
    return true;
  }

  // ---- fullscreen handover: the dialog edits, the panel is read-only while it is open
  //
  // Maximize hands the panel's edit buffer to the fullscreen dialog (a separate mod copy) through shared values:
  // "filer-pro.handover" { id, path, text, info (bytes as base64), mirrorPath, wroteFile } and "filer-pro.fullscreen"
  // { id, state: open | taken | closed, at } (the dialog renews `at` every 2 s). The panel keeps its buffer, with the
  // unsaved text written to its mirror file first, until the dialog reports "taken"; while the dialog is open the
  // panel's edit controls are dimmed ("Editing in full screen"). Once it reports "closed" (or goes quiet for 8 s) the
  // panel shows the file as it is on disk again.

  async openFull(cx) {
    if (this.full) return;
    const e = this.edit;
    if (e && (e.busy || e.prompt || e.copy)) return;
    const id = this.newId(), path = this.file;
    let mode = this.doc ? this.mode : "preview";
    // wasFixed: the pin from before edit mode (edit mode pins the panel itself)
    this.full = { id, path, at: Date.now(), took: false, handing: Boolean(e), wasFixed: e ? e.wasFixed : Boolean(this.fileSide().context?.fixed) };
    if (this.fileSide().context) this.fileSide().context.fixed = true; // the panel stays on the file while the dialog is open
    if (e) {
      mode = "source";
      if (e.dirty) await this.mirrorUnsaved(null, true); // the unsaved text is on disk before it changes hands
      const i = e.info;
      setShared("filer-pro.handover", { id, path, text: e.state.value(), mirrorPath: e.mirrorPath, wroteFile: e.wroteFile,
        info: { b64: bytesToBase64(i.bytes), hash: i.hash ?? null, text: i.text, eol: i.eol, mode: i.mode, size: i.size } });
    }
    setShared("filer-pro.fullscreen", { id, state: "opening", at: Date.now() });
    openOverlay({ mod: "filer-pro", props: { view: "file", machine: this.fileSide().on, root: this.fileSide().root, path, mode, page: this.page, pages: this.pages, force: this.force, full: id }, kind: "dialog", width: 0.86, height: 0.9 });
    cx.notify();
  }

  // The panel's side (250 ms timer): give up the buffer once the dialog took it, end read-only when it closed.
  pollFull(cx) {
    const f = this.full;
    if (!f) return;
    const s = shared("filer-pro.fullscreen"), mine = s?.id === f.id ? s : null;
    if (mine?.state === "taken" && !f.took) {
      f.took = true;
      const e = this.edit;
      if (e) { this.edit = null; this.releaseEdit(e); } // the mirror file now belongs to the dialog
      if (this.fileSide().context) this.fileSide().context.fixed = true; // still pinned while the dialog is open
      cx.notify();
    }
    if (mine?.state === "closed" || Date.now() - (mine?.at ?? f.at) > 8000) {
      this.full = null;
      if (this.fileSide().context) this.fileSide().context.fixed = f.wasFixed || Boolean(this.edit);
      if (shared("filer-pro.handover")?.id === f.id) setShared("filer-pro.handover", null);
      const saved = mine?.saved;
      if (!this.edit && this.file === f.path && saved?.path === f.path && typeof saved.text === "string") {
        // Saved above 1 MiB in the dialog: the panel takes the saved text over, and with it the save baseline for Edit
        // (else Edit would start from the text before the dialog and its save report a conflict); reloadOpen then
        // only checks size and hash, and the mode from that check decides Edit.
        this.bigSaved = saved;
        this.shownText = saved.text;
        this.code?.set_value(saved.text);
        const info = bigInfo(saved);
        this.editCheck = info ? { state: "ok", info } : { state: "refused", reason: "Text contains characters that cannot be saved as UTF-8" };
        this.syncPreview(cx);
      }
      if (!this.edit && this.file === f.path) this.reloadOpen(cx, { force: true });
      cx.notify();
    }
  }

  // The dialog's side: report open and alive; the handover is taken in checkEdit once the source is on screen.
  startFullscreen(cx) {
    const id = props().full;
    if (!id) return;
    const h = shared("filer-pro.handover");
    this.handover = h?.id === id && h.path === props().path ? h : null;
    this.fullState = "open";
    const report = () => setShared("filer-pro.fullscreen", { id, state: this.fullState, at: Date.now() });
    report();
    cx.timer.every(2000, () => { if (this.fullState !== "closed") report(); });
  }

  takeHandover(path, cx) {
    const h = this.handover;
    if (!h || h.path !== path) return false;
    this.handover = null;
    const bytes = base64ToBytes(h.info.b64);
    if (!bytes) return false;
    this.editCheck = { state: "ok", info: { bytes, hash: h.info.hash ?? undefined, text: h.info.text, eol: h.info.eol, mode: h.info.mode, size: h.info.size } };
    if (!this.enterEdit(cx, h)) return false;
    this.fullState = "taken";
    setShared("filer-pro.fullscreen", { id: props().full, state: "taken", at: Date.now() });
    return true;
  }

  // A file saved above 1 MiB that is still as saved (size and hash): the mode and write permission of that check decide
  // Edit (a chmod, issue #41), without another exec. A clean edit buffer that may no longer write ends edit mode; the
  // saved text stays on screen.
  keepBig(big, v) {
    big.mode = v.mode;
    const d = verifiedEditable(v), e = this.edit;
    if (e) e.info.mode = v.mode;
    if (!d.ok) { if (e) this.leaveEdit(); this.editCheck = { state: "refused", reason: d.reason }; return; }
    const c = this.editCheck?.info;
    const info = e ? e.info : c && c.hash === big.hash && c.text === big.text ? c : bigInfo(big);
    if (!info) { this.editCheck = { state: "refused", reason: "Text contains characters that cannot be saved as UTF-8" }; return; }
    info.mode = v.mode;
    this.editCheck = { state: "ok", info };
  }

  // The open file again as it is on disk (issue #31), without flicker and never over unsaved text. Runs at the end of a
  // refresh flight and when the fullscreen dialog closed (pollFull). Plain source (and every file in edit mode): read,
  // compare with the text on screen, set in place, probe again; a clean edit buffer takes the new text and save baseline.
  // Markdown and HTML that changed are shown anew; an image or PDF is probed and swapped only when its cache key (size,
  // mtime) changed. opts.force: probe although the text is unchanged (Refresh, after the dialog); opts.textOnly: leave
  // images and PDFs alone (their probe is an exec); opts.named: the trigger names this file (FILE_NAMED), so a file in
  // an error state is read again; on a bare change signal it is not. While a Load job runs nothing is read: the job
  // shows the file when it ends. One read at a time: a call meanwhile runs once afterwards. The Markdown or HTML preview
  // always follows the text on screen (syncPreview).
  reloadOpen(cx, { force = false, textOnly = false, named = false } = {}) {
    const path = this.file, context = this.fileSide().context, cfg = this.fileCfg, e = this.edit, code = this.code, doc = this.doc;
    const busy = (e) => Boolean(e && (e.dirty || e.busy || e.prompt || e.copy));
    if (!path || !context || this.full || busy(e) || this.waiting) return; // the save's hash check guards unsaved text
    if (this.fileLoading) {
      const prev = this.fileAgain;
      this.fileAgain = { force: force || Boolean(prev?.force), textOnly: textOnly && (prev ? prev.textOnly : true), named: named || Boolean(prev?.named) };
      return;
    }
    if (this.loader) { if (force) this.show(path, cx, { page: this.page, pages: this.pages }); return; }
    if (this.fileError) { if (force || named) this.show(path, cx, { mode: this.mode }); return; }
    if (!code && !doc) return; // the first read still runs
    const image = !e && (doc?.kind === "image" || doc?.kind === "pdf");
    if (image && textOnly) return;
    const root = this.fileSide().root, on = this.fileSide().on;
    // Anything that changed the view meanwhile (another file, edit mode, the dialog, a new show) ends this reload.
    const still = () => this.file === path && this.current(context) && !this.full && this.edit === e && !busy(e) && this.code === code && this.doc === doc && !this.loader;
    const retry = () => { if (this.file === path && this.current(context)) this.fileAgain ??= { force, textOnly, named }; };
    this.fileLoading = true;
    cx.spawn(async (cx) => {
      try {
        if (image) {
          const loader = doc.kind === "pdf" ? this.pdfs : this.images;
          if (!loader) return;
          const fresh = await loader.load({ on, path: joinPath(root, path), page: this.page, pages: this.pages, force: this.force, ...this.loadLimits(cfg ?? undefined) });
          if (!still()) { retry(); return; }
          if (fresh.error || fresh.load) { this.show(path, cx, { page: this.page, pages: this.pages, force: this.force }); return; }
          if (fresh.path !== doc.path) { this.sharp = new Map(); this.doc2 = null; this.doc = fresh; if (fresh.pages) { this.page = fresh.page; this.pages = fresh.pages; } }
          return;
        }
        const big = this.bigSaved;
        if (big?.path === path) {
          // Saved above 1 MiB in this session: herdr cannot read such a file, so the file is compared by size and hash
          // and the saved text stays. Anything else on disk ends it: the normal reload (and its message) follows.
          let v = null;
          try { const res = await exec("sh", ["-c", VERIFY_SCRIPT, "verify", joinPath(root, path)], { on }); v = res?.code === 0 ? parseVerify(res.stdout) : null; } catch {}
          if (!still()) { retry(); return; }
          if (v?.kind === "file" && v.size === big.size && v.hash === big.hash) { this.keepBig(big, v); this.syncPreview(cx); return; }
          this.bigSaved = null;
          this.show(path, cx, { mode: this.mode });
          return;
        }
        // On a machine one bounded read gives text and edit decision (issue #39); show() takes it over when the file
        // is shown anew, so a reload costs one exec there. Locally readTextFile; a file it refuses (one not UTF-8, shown
        // with U+FFFD) is read with the bounded exec only when the trigger names it or forces, not on every watch batch.
        let text = null, read = null;
        if (on && cfg) {
          read = await this.readGuarded(joinPath(root, path), on, cfg, cx);
          if (read.ok) text = read.text;
        } else {
          let failed = false;
          try { text = await readTextFile(joinPath(root, path), { on }); } catch { failed = true; }
          if (failed && cfg && !force && !named) { if (!still()) retry(); return; }
          if (failed && cfg) { read = await this.readGuarded(joinPath(root, path), on, cfg, cx); text = read.ok ? read.text : null; }
        }
        if (!still()) { retry(); return; }
        const again = { mode: this.mode, read: on ? read : null };
        const same = text !== null && this.shownText !== null && lf(text) === lf(this.shownText);
        if (same && !force) return;
        if (!e && this.previewer && doc) {
          if (!same) { this.show(path, cx, again); return; }
          this.syncPreview(cx, force);
          // Markdown or HTML shown as source: a forced reload (a chmod, issue #41) probes the edit check again too.
          if (force && cfg && this.sourceShown()) { if (read?.edit) this.applyEdit(path, read.edit, cx); else this.checkEdit(path, cfg, cx); }
          return;
        }
        // Gone, binary or too long for the source view: shown anew (a clean edit buffer loses nothing).
        if (!cfg || text === null || text.includes("\0") || text.length > cfg.source_max_chars) { this.show(path, cx, again); return; }
        if (!same) { code.set_value(text); this.shownText = text; }
        if (!e) { if (read?.edit) this.applyEdit(path, read.edit, cx); else this.checkEdit(path, cfg, cx); return; }
        // A clean edit buffer: the probe (or the read's edit decision) gives the new text and the new save baseline.
        let r = read?.edit;
        if (!r) {
          const after = (ms, f) => cx.timer.after(ms, () => f());
          r = await new Promise((done) => probeFileGuarded({ exec, on, path: joinPath(root, path), maxChars: cfg.source_max_chars, after }, done));
          if (!still()) { retry(); return; }
        }
        if (!r.ok) { this.show(path, cx, again); return; } // no longer editable: shown anew
        const info = r.info;
        this.editCheck = { state: "ok", info }; // the same object as e.info, as enterEdit makes it
        const changed = info.text !== e.info.text;
        e.info = info;
        if (changed) {
          e.applying = info.text;
          e.state.set_value(info.text);
          e.history.reset(info.text);
          e.dirty = false; e.message = null;
        }
        this.syncPreview(cx);
      } finally {
        this.fileLoading = false;
        const again = this.fileAgain;
        this.fileAgain = null;
        cx.notify();
        if (again && this.file === path && this.current(context)) this.reloadOpen(cx, again);
      }
    });
  }

  // A change of the editable buffer. The value that undo or redo just set is not a new step.
  editChanged(cx) {
    const e = this.edit;
    if (!e) return;
    const v = e.state.value();
    if (v !== e.applying) e.history.record(v, Date.now());
    e.applying = null;
    e.dirty = v !== e.info.text;
    if (e.message?.error) e.message = null;
    cx.notify();
  }

  step(dir, cx) {
    const e = this.edit, v = e?.history[dir]();
    if (v == null) return;
    e.applying = v;
    e.state.set_value(v);
    e.dirty = v !== e.info.text;
    cx.notify();
  }

  // Ends edit mode without asking (the callers ask first); the unsaved mirror file goes with it.
  leaveEdit() {
    const e = this.edit;
    if (!e) return;
    this.edit = null;
    this.dropMirror(e);
    this.releaseEdit(e);
  }

  releaseEdit(e) {
    try { e.state.release(); e.copy?.input.release(); } catch {}
    if (e.context) e.context.fixed = e.wasFixed;
  }

  // Leaves edit mode, then runs then(cx). Unsaved changes: asks Save / Discard / Cancel first.
  requestLeave(then, cx) {
    const e = this.edit;
    if (!e) { then?.(cx); return; }
    if (e.busy) return;
    if (!e.dirty) { this.leaveEdit(); then?.(cx); cx.notify(); return; }
    e.prompt = { kind: "leave", then };
    cx.notify();
  }

  // The Cancel button: clean leaves at once, dirty asks whether to discard.
  cancelEdit(cx) {
    const e = this.edit;
    if (!e || e.busy) return;
    if (!e.dirty) { this.leaveEdit(); cx.notify(); return; }
    e.prompt = { kind: "discard", then: null };
    cx.notify();
  }

  // Writes the buffer into the file (lib/textedit.js saveFile). The saved bytes are the new baseline. after(cx) runs
  // once it is saved and the buffer is still clean. A failure keeps the buffer, edit mode and the message.
  save(cx, after) {
    const e = this.edit;
    if (!e || e.busy) return;
    const value = e.state.value(), bytes = bufferBytes(value, e.info);
    if (!bytes) { e.message = { text: "Text contains characters that cannot be saved as UTF-8", error: true }; cx.notify(); return; }
    e.busy = true; e.message = null; e.prompt = null;
    cx.notify();
    const file = this.file, full = joinPath(this.fileSide().root, file), on = this.fileSide().on;
    cx.spawn(async (cx) => {
      let r;
      try { r = await saveFile({ exec, on, path: full, info: e.info, bytes, stage: (b64) => this.stageLocal(b64), send: this.sender(), pause: pauseOf(cx), localPlatform: window()?.platform }); }
      catch (err) { r = { ok: false, error: String(err?.message ?? err) }; }
      e.busy = false;
      if (!r.ok) { e.message = { text: r.error, error: true }; cx.notify(); return; }
      const text = value.replace(/\r\n?/g, "\n"), modeBefore = e.info.mode;
      if (this.file === file) this.shownText = text; // the own write: a reload (watch event, signal) finds it unchanged
      Object.assign(e.info, { bytes: r.bytes, hash: r.hash, text, size: r.bytes.length });
      e.message = { text: "Saved", error: false };
      // The mode is read again; bytes that are not the ones just sent mean someone wrote in between. The probe sends no
      // bytes above 1 MiB (herdr cannot read such a file back either): size and sha256 stand in for them, and this
      // session keeps the saved text (bigSaved) instead of reading the file again.
      const big = r.bytes.length > EDIT_MAX_BYTES;
      this.bigSaved = big ? { path: file, size: r.bytes.length, hash: r.hash, text, eol: e.info.eol, mode: e.info.mode } : null;
      try {
        if (big) {
          const res = await exec("sh", ["-c", VERIFY_SCRIPT, "verify", full], { on });
          const v = res?.code === 0 ? parseVerify(res.stdout) : null;
          if (v?.kind === "file") {
            e.info.mode = v.mode;
            if (v.size !== r.bytes.length || v.hash !== r.hash) e.message = { text: "Changed by someone else right after saving", error: true };
          }
        } else {
          const res = await exec("sh", ["-c", PROBE_SCRIPT, "probe", full], { on });
          const p = res?.code === 0 ? parseProbe(res.stdout) : null;
          if (p?.kind === "file") {
            e.info.mode = p.mode;
            if (!equalBytes(p.bytes, r.bytes)) e.message = { text: "Changed by someone else right after saving", error: true };
          }
        }
      } catch {}
      if (e.message.error) this.bigSaved = null;
      else if (this.bigSaved) this.bigSaved.mode = e.info.mode; // as verified just now
      e.modeBefore = modeBefore;
      this.signalOwn();
      if (this.edit === e) {
        e.dirty = e.state.value() !== text;
        if (this.file === file) this.code?.set_value(text);
        if (!e.dirty) this.dropMirror(e);
      }
      if (this.file === file) this.syncPreview(cx); // the Markdown or HTML preview shows the saved text
      cx.notify();
      if (this.edit === e && !e.dirty && !e.message.error) after?.(cx);
    });
  }

  // filer-pro.changed from this copy's own write (save, save a copy): the other copies reload as usual; this one
  // reloads its tree but not the open file, its buffer already is the file (pollReload compares the `at`).
  signalOwn() {
    const at = Date.now();
    this.ownChanged = at;
    setShared("filer-pro.changed", { at });
  }

  // Every save stages the base64 in a file in a private folder under appHome, so the text is never in argv, where other
  // users could read it. Locally the save script decodes and removes it; for a machine sender() copies it there first.
  async stageLocal(b64) {
    const dir = `${appHome()}/filer-pro/edit`;
    await this.privateDir(dir);
    const path = `${dir}/${this.newId()}.b64`;
    await fs.writeFile(path, b64);
    return path;
  }

  // The scp copy of a staged save to a machine (lib/textedit.js scpSender): bin/transfer.sh with the SSH settings of the
  // config, as transfer jobs run it.
  sender() {
    return scpSender({ exec, hc, script: `${appHome()}/mods/filer-pro/bin/transfer.sh`, trashDir: platform.trashDir(home()), limits: () => this.fileCfg ?? this.conf, localPlatform: window()?.platform });
  }

  // A local folder only this user can enter (0700): herdr's fs.mkdir and fs.writeFile take no mode.
  async privateDir(dir) {
    const r = await exec("sh", ["-c", 'umask 077 && mkdir -p "$1" && chmod 700 "$1"', "private", dir]);
    if (r.code !== 0) throw new Error(r.stderr || "Cannot create a private folder");
  }

  // Save a Copy…: the name form is shown above the editor (an InputState is created here, in a click).
  openCopy(cx) {
    const e = this.edit;
    if (!e || e.busy || e.copy) return;
    const name = copyName(baseName(this.file));
    e.prompt = null;
    e.copy = createNameDialog({ title: "Save a Copy", button: "Save", id: "copy", value: name, selectEnd: stemEnd(name, false), check: (v) => validateName(v) },
      { onSubmit: (n, cx) => this.submitCopy(n, cx) }, cx);
    cx.notify();
  }

  closeCopy(cx) {
    const e = this.edit;
    if (!e?.copy) return;
    try { e.copy.input.release(); } catch {}
    e.copy = null;
    cx.notify();
  }

  // The copy goes into the file's folder and never replaces a file. The form stays open on an error.
  submitCopy(name, cx) {
    const e = this.edit, c = e?.copy;
    if (!c || c.busy) return;
    const bytes = bufferBytes(e.state.value(), e.info), dir = parentOf(joinPath(this.fileSide().root, this.file)), on = this.fileSide().on;
    c.busy = true; c.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let r;
      try { r = await saveCopy({ exec, on, dir, name, bytes, mode: e.info.mode, stage: (b64) => this.stageLocal(b64), send: this.sender(), pause: pauseOf(cx), localPlatform: window()?.platform }); }
      catch (err) { r = { ok: false, error: String(err?.message ?? err) }; }
      c.busy = false;
      if (!r.ok) { c.error = r.error; cx.notify(); return; }
      this.signalOwn(); // a new file beside the open one: the tree reloads, the open file is not read again
      if (this.edit === e && e.copy === c) { this.closeCopy(cx); e.message = { text: `Saved a copy as ${name}`, error: false }; }
      cx.notify();
    });
  }

  // The unsaved-text mirror: while the buffer is dirty it is copied to unsaved/ (at most every 1.5 s, only when it
  // changed), so a close without asking (Esc handled by the app, a crash) loses nothing.
  async mirrorUnsaved(_cx, force = false) {
    const e = this.edit;
    if (!e?.dirty || (e.writing && !force)) return;
    const v = e.state.value();
    if (v === e.mirrored || (!force && Date.now() - e.mirrorAt < 1500)) return;
    e.mirrorAt = Date.now();
    e.writing = true;
    try {
      await this.privateDir(parentOf(e.mirrorPath)); // fs has no mode option: the folder is made 0700 through sh
      await fs.writeFile(e.mirrorPath, v);
      e.mirrored = v; e.wroteFile = true;
    } catch {} finally { e.writing = false; }
  }

  dropMirror(e) {
    if (e.wroteFile) fs.unlink(e.mirrorPath).catch(() => {});
    e.wroteFile = false; e.mirrored = null;
  }

  // close() with a dirty buffer: one last write and a toast with the place.
  async keepUnsaved(e) {
    await this.mirrorUnsaved(null, true);
    if (e.wroteFile && e.mirrored === e.state.value()) notify({ title: "Unsaved changes kept", body: tilde(e.mirrorPath, home()), level: "warning" });
    else notify({ title: "Unsaved changes lost", body: `Could not write ${tilde(e.mirrorPath, home())}`, level: "error" });
  }

  // Header buttons of the edit mode (ui/edit.js), only while the plain source is shown.
  editTools(t) {
    if (!this.sourceShown()) return [];
    if (this.full) return editTools(t, { check: { state: "refused", reason: "Editing in full screen" }, edit: null }, {});
    return editTools(t, { check: this.editCheck, edit: this.edit }, {
      onToggle: (cx) => (this.edit ? this.requestLeave(null, cx) : this.enterEdit(cx)),
      onUndo: (cx) => this.step("undo", cx), onRedo: (cx) => this.step("redo", cx),
      onCancel: (cx) => this.cancelEdit(cx), onSave: (cx) => this.save(cx), onCopy: (cx) => this.openCopy(cx),
    });
  }

  // The editor with the prompt or the name form above and the status line below.
  editView(t) {
    const e = this.edit, p = e.prompt;
    return v_flex().flex_1().min_h(0)
      .when(Boolean(p), el => el.child(promptBar(t, p, baseName(this.file), {
        onSave: (cx) => { e.prompt = null; this.save(cx, (cx) => { this.leaveEdit(); p.then?.(cx); cx.notify(); }); },
        onDiscard: (cx) => { this.leaveEdit(); p.then?.(cx); cx.notify(); },
        onCancel: (cx) => { e.prompt = null; cx.notify(); },
      })))
      .when(Boolean(e.copy), el => el.child(div().h(190).flex_none().child(nameView(t, e.copy, { onCancel: (cx) => this.closeCopy(cx) }))))
      .child(Editor.new(e.state).flex_1().min_h(0))
      .child(statusBar(t, statusText(e.info, e.modeBefore), e.message));
  }

  // The fullscreen dialog's keys: cmd-s, cmd-z and cmd-shift-z while editing; Esc asks before it closes over unsaved text.
  fileKey(ev, cx, close) {
    const e = this.edit, stroke = ev.keystroke ?? ev.key;
    if (e && ["cmd-s", "cmd-z", "cmd-shift-z"].includes(stroke)) {
      if (stroke === "cmd-s") this.save(cx); else this.step(stroke === "cmd-z" ? "undo" : "redo", cx);
      cx.stop_propagation();
      return;
    }
    if (ev.key !== "escape" && stroke !== "escape") return;
    if (e?.copy) return; // the name form has its own Esc
    cx.stop_propagation();
    if (!e?.prompt) this.requestLeave(close, cx);
  }

  // The size limits of images and PDFs in bytes and the SSH options of their download from a machine, from the settings
  // of the open file (per call: the loaders live per view).
  loadLimits(cfg = this.fileCfg ?? DEFAULTS) {
    const ssh = { ssh_connect_timeout: cfg.ssh_connect_timeout, ssh_alive_interval: cfg.ssh_alive_interval, ssh_alive_count: cfg.ssh_alive_count };
    return { maxImage: cfg.image_max_mb * MB, cacheLimit: cfg.image_cache_mb * MB, maxLocal: cfg.pdf_local_max_mb * MB, maxRemote: cfg.pdf_remote_max_mb * MB, svgCheck: cfg.svg_check, ssh };
  }

  // A file over the limit: a running preview job for its loads folder is joined (the panel's, while the dialog opens);
  // else the panel shows the Load button, the dialog points to the panel (it never starts jobs; only a local PDF needs none).
  showHint(previewer, doc, path, cx) {
    this.fileError = doc.error; this.loadKey = doc.key; this.loadName = doc.name;
    const running = previewer.previewJob(shared("filer-pro.jobs"), `${appHome()}/${previewer.loadDir(doc.key)}`);
    if (running) this.waitLoad(previewer, running.id, path, cx);
    else if (this.viaJob(doc.name) && props()?.overlay) this.fileError = doc.error + " · Load it in the panel";
    else this.loader = previewer;
  }

  // Does Load run as a transfer job? Everything from a machine and every local image; a local PDF is rastered from the file itself.
  viaJob(name) { return Boolean(this.fileSide().on) || extOf(name ?? "") !== "pdf"; }

  // The Load button: lifts the size limit for the shown file. Other loads go first (a running preview job keeps its
  // folder); a local PDF is shown with force, anything else the transfer job copies (fetchLoad).
  loadLarge(cx) {
    const previewer = this.loader, key = this.loadKey, name = this.loadName, path = this.file, context = this.fileSide().context;
    if (!previewer || !key) return;
    this.loader = null; cx.notify();
    cx.spawn(async (cx) => {
      await previewer.clearLoads({ exec, appHome, jobs: shared("filer-pro.jobs") }).catch(() => {});
      if (this.file !== path || !this.current(context)) return;
      if (this.viaJob(name)) this.fetchLoad(previewer, key, name, path, cx);
      else this.show(path, cx, { force: true, page: this.page, pages: this.pages });
    });
  }

  // The Load job (panel only): joins a running job for the folder, shows a file that is already there, else starts
  // the transfer job into loads/<key>/<name> (transfers bar, progress, ✕ cancels) and waits. Quiet job: no toast.
  fetchLoad(previewer, key, name, path, cx) {
    const { context, root, on } = this.fileSide(), destDir = `${appHome()}/${previewer.loadDir(key)}`, dest = `${destDir}/${name}`;
    this.fileError = "Loading… · progress in the transfers bar"; this.loader = null; cx.notify();
    cx.spawn(async (cx) => {
      const running = previewer.previewJob(shared("filer-pro.jobs"), destDir);
      if (running) { this.waitLoad(previewer, running.id, path, cx); return; }
      if (await fs.exists(dest)) { if (this.file === path && this.current(context)) this.show(path, cx, { force: true, page: this.page, pages: this.pages }); return; }
      await exec("mkdir", ["-p", destDir], { on: null }).catch(() => {});
      // Locally the job copies with cp -P: a link is resolved first, so a real file lands in loads/.
      const src = on ? joinPath(root, path) : await previewer.resolveFile({ exec, path: joinPath(root, path) });
      const job = await this.jobs.start({ direction: on ? "down" : "local", machine: on, src, destDir, choice: "new", preview: true, as: name });
      this.waitLoad(previewer, job.id, path, cx);
    });
  }

  // Polls the job until it ends or the file changes; then loadOutcome (images.js) decides: show with force, or the
  // error with the Load button again.
  // One wait at a time (this.waiting): a newer one or show() ends the older loop, so a job's end shows the file once.
  waitLoad(previewer, id, path, cx) {
    const context = this.fileSide().context, wait = this.waiting = { id, path };
    this.fileError = "Loading… · progress in the transfers bar"; this.loader = null; cx.notify();
    cx.spawn(async (cx) => {
      let j = shared("filer-pro.jobs")?.[id];
      while (j?.state === "running" && this.waiting === wait && this.file === path && this.current(context)) { await cx.sleep(250); j = shared("filer-pro.jobs")?.[id]; }
      if (this.waiting !== wait) return;
      this.waiting = null;
      if (this.file !== path || !this.current(context)) return;
      const out = previewer.loadOutcome(j);
      if (out.show) { this.show(path, cx, { force: true, page: this.page, pages: this.pages }); return; }
      const dialog = this.viaJob(this.loadName) && props()?.overlay; // the dialog never starts jobs: it points to the panel, as showHint does
      this.fileError = dialog ? out.error + " · Load it in the panel" : out.error; this.loader = dialog ? null : previewer;
      cx.notify();
    });
  }

  // A PDF is on screen: in the dialog focus for the zoom keys (again after 600 ms, as the permissions dialog does), then the
  // second page of a spread (dialog) or the sharper render for the size it is drawn at.
  pdfReady(previewer, cx) {
    if (this.pdfFocus) { this.pdfFocus.focus(); cx.timer.after(600, () => this.pdfFocus?.focus()); }
    if (this.fullView && this.spread) this.showPages(this.page, cx, true);
    else this.sharpen(cx);
  }

  // Previous/Next: the counter jumps at once, the old page stays until the new one is rastered or found in the cache.
  turnPage(n, cx) { this.showPages(n, cx, false); }

  // Shows page n (in the dialog's spread mode the spread holding it). again: also when n is the page already shown (spread
  // toggled, the dialog just opened). A newer turn (turnGen) drops an older one. Both pages of a spread land together;
  // when only the second fails, the first is shown alone.
  showPages(n, cx, again) {
    const path = this.file, context = this.fileSide().context, on = this.fileSide().on, previewer = this.previewer;
    if (!this.pdfs || !this.pages || n < 1 || n > this.pages) return;
    const two = Boolean(this.fullView && this.spread);
    if (two) n = previewer.spreadStart(n);
    if (!again && n === this.page) return;
    this.page = n; cx.notify();
    const gen = this.turnGen = (this.turnGen ?? 0) + 1;
    const list = two ? previewer.spreadPages(n, this.pages) : [n];
    cx.spawn(async (cx) => {
      const docs = await Promise.all(list.map((page) => this.pdfs.load({ on, path: joinPath(this.fileSide().root, path), page, pages: this.pages, force: this.force, ...this.loadLimits() })));
      if (this.file !== path || this.page !== n || gen !== this.turnGen || !this.current(context)) return;
      const bad = docs.find((d) => d.load) ?? (docs[0].error ? docs[0] : null);
      if (bad?.load) this.showHint(previewer, bad, path, cx); // the loaded copy was cleared meanwhile
      else if (bad) this.fileError = bad.error;
      else {
        const ok = docs.filter((d) => !d.error);
        this.doc = ok[0]; this.doc2 = ok[1] ?? null; this.fileError = null;
        const shown = new Set(ok.map((d) => d.page));
        this.sharp = new Map([...(this.sharp ?? [])].filter(([page]) => shown.has(page)));
        this.sharpen(cx);
      }
      cx.notify();
    });
  }

  // The pages on screen: one, or two in the dialog's spread mode.
  shownPdf() { return this.fullView && this.spread && this.doc2 ? [this.doc, this.doc2] : [this.doc]; }
  pdfLayout() { return this.previewer.layout(this.shownPdf(), this.zoom, this.previewWidth, this.previewHeight ?? 0); }

  // A sharper render for the size the page is drawn at (panel and dialog), 250 ms after the first request of a burst (zoom steps, width changes, page
  // turns); the timer reads the state when it fires. The old bitmap stays on screen until the new one is there.
  sharpen(cx) {
    if (this.doc?.kind !== "pdf" || !this.previewer || this.sharpTimer) return;
    this.sharpTimer = true;
    cx.timer.after(250, (tcx) => { this.sharpTimer = false; this.sharpNow(tcx ?? cx); }); // the timer's own cx: the caller's task may be over
  }

  sharpNow(cx) {
    const previewer = this.previewer, path = this.file, context = this.fileSide().context, on = this.fileSide().on, root = this.fileSide().root;
    if (this.doc?.kind !== "pdf" || !previewer || !this.pdfs) return;
    const docs = this.shownPdf(), lay = this.pdfLayout();
    this.sharp ??= new Map(); this.sharpening ??= new Set();
    const name = (p) => p.slice(p.lastIndexOf("/") + 1);
    docs.forEach((doc, i) => {
      const need = previewer.renderSize(lay.items[i], doc);
      if (!need) return;
      const cur = this.sharp.get(doc.page);
      if (cur && cur.base === doc.path && cur.size >= need) return;
      const key = `${doc.page}:${need}`;
      if (this.sharpening.has(key)) return;
      this.sharpening.add(key);
      const keep = docs.flatMap((d) => [d.path, this.sharp.get(d.page)?.path]).filter(Boolean).map(name);
      const tiers = previewer.RENDER_TIERS.filter((s) => s <= need).sort((a, b) => b - a);
      cx.spawn(async (cx) => {
        try {
          let got = null, record = false;
          for (const size of tiers) {
            const r = await this.pdfs.load({ on, path: joinPath(root, path), page: doc.page, pages: this.pages, force: this.force, size, keep, ...this.loadLimits() });
            if (r.error && r.tooLarge) { record = true; continue; } // the next lower tier; none fits: no retry (path null)
            record = !r.error && !r.load;
            if (record) got = r.path;
            break; // another error: the base bitmap stays
          }
          if (!record || this.file !== path || !this.current(context)) return;
          const shown = this.shownPdf().find((d) => d.page === doc.page);
          if (!shown || shown.path !== doc.path) return;
          const old = this.sharp.get(doc.page);
          if (old && old.base === doc.path && old.size >= need) return;
          this.sharp.set(doc.page, { size: need, path: got, base: doc.path });
          cx.notify();
        } finally { this.sharpening.delete(key); }
      });
    });
  }

  // dir: "in" | "out" (stepped from the effective percent) or a preset: "page", "width", "actual" (100 %). Dialog only.
  zoomBy(dir, cx) {
    if (!this.fullView || this.doc?.kind !== "pdf" || !this.previewer) return;
    const next = dir === "actual" ? 100 : dir === "page" || dir === "width" ? dir : this.previewer.zoomStep(this.zoom, this.pdfLayout().percent, dir);
    if (next === this.zoom) return;
    this.zoom = next; cx.notify(); this.sharpen(cx);
  }

  // Single page or Two pages (dialog only, not remembered): the page layout is independent of the zoom.
  setLayout(spread, cx) {
    if (!this.fullView || spread === this.spread) return;
    this.spread = spread;
    this.showPages(this.page, cx, true);
  }

  onWheel(e, cx) {
    const { acc, dir } = this.previewer.wheelZoom(this.wheel ?? 0, e);
    this.wheel = acc;
    if (dir) this.zoomBy(dir, cx);
  }

  // Draws the diagrams of the open preview one after the other (a Node child process, see preview/diagrams.js).
  // A run ends when the document changes or the theme's colors do.
  renderDiagrams(cx) {
    const doc = this.doc, t = theme(), key = this.previewer.colorKey(t);
    this.colorKey = key;
    this.diagrams ??= this.previewer.createDiagrams({ exec, readTextFile, writeFile: fs.writeFile, mkdir: fs.mkdir, unlink: fs.unlink, appHome, now: Date.now, perf: this.perf });
    cx.spawn(async (cx) => {
      const cfg = this.fileCfg ?? DEFAULTS;
      await this.diagrams.renderAll(doc.parts, t, () => this.doc === doc && this.colorKey === key, () => cx.notify(), { maxDiagrams: cfg.max_diagrams, maxChars: cfg.max_diagram_chars, node: cfg.node_path });
      cx.notify();
    });
  }

  // Header buttons of the preview module: Preview/Source and Open in browser (local HTML).
  previewTools(t) {
    if (!this.previewer || !this.doc || !this.file || this.edit) return [];
    const full = Boolean(this.fullView), pdf = this.doc.kind === "pdf";
    return this.previewer.tools(this.doc, { mode: this.mode, canOpen: !this.fileSide().on, page: this.page, pages: this.pages, full, spread: Boolean(this.spread), percent: pdf ? this.pdfLayout().percent : 100, preset: this.previewer.presetOf(this.zoom) }, t, {
      onToggle: (cx) => { this.mode = this.mode === "preview" ? "source" : "preview"; cx.notify(); },
      onOpen: (cx) => cx.spawn(async () => { await openRegularFile(joinPath(this.fileSide().root, this.file), { exec, notify, platform }); }),
      onPage: (n, cx) => this.turnPage(n, cx),
      onZoom: (dir, cx) => this.zoomBy(dir, cx),
      onLayout: (spread, cx) => this.setLayout(spread, cx),
    });
  }

  viewer(t) {
    if (this.loader) return this.loader.largeNote(this.fileError, t, (cx) => this.loadLarge(cx));
    // An image or a PDF page has no EditorState: its view comes first and ignores mode (a "mode" request may set source).
    if (!this.fileError && this.previewer && this.doc && (this.mode === "preview" || this.doc.kind === "image" || this.doc.kind === "pdf")) {
      // A PDF gets its own pages view (panel and dialog): items are the laid-out pages, each with the sharper bitmap once it exists.
      const pdf = this.doc.kind === "pdf" ? {
        items: this.pdfLayout().items.map((item, i) => {
          const doc = this.shownPdf()[i], hit = this.sharp?.get(doc.page);
          return { ...item, path: hit?.path && hit.base === doc.path ? hit.path : doc.path };
        }),
        focus: this.pdfFocus,
      } : undefined;
      return this.previewer.view(this.doc, { t, font: settings().font_family, file: this.file, width: this.previewWidth, pdf },
        {
          onWidth: (w, cx, h = 0) => {
            if (w === this.previewWidth && h === (this.previewHeight ?? 0)) return;
            this.previewWidth = w; this.previewHeight = h;
            if (this.doc?.kind === "pdf") this.sharpen(cx);
            cx.notify();
          },
          onZoom: (dir, cx) => this.zoomBy(dir, cx),
          onWheel: (e, cx) => this.onWheel(e, cx),
        });
    }
    if (!this.code && this.openable && this.fileError) return this.binaryView(t);
    if (!this.code) return div().p(12).text_color(t.dim).child(this.fileError || ({ image: "Loading image…", pdf: "Loading PDF…" }[previewKind(this.file)] ?? "Loading file…"));
    if (this.edit) return this.editView(t);
    const editor = Editor.new(this.code).flex_1().min_h(0);
    if (this.editCheck?.state !== "ok") return editor;
    return v_flex().flex_1().min_h(0).child(editor).child(statusBar(t, statusText(this.editCheck.info, null), null));
  }

  // Icon and name of the open file: the panel's header (end: right-aligned before the buttons) and the dialog's title.
  // In the panel without an open file: the shown folder's name (its path is in the location line, #112).
  fileTitle(t, dark, end) {
    const name = this.file ?? this.root?.split(/[\\/]/).pop() ?? "";
    return h_flex().flex_1().min_w(0).overflow_hidden().gap(6).items_center().text_size(12).text_color(t.dim).when(end, el => el.justify_end())
      .when(Boolean(this.file), el => el.child(image(icon(this.file, false, false, dark)).size(14).flex_none()))
      .child(div().min_w(0).truncate().child((this.edit?.dirty ? "● " : "") + name));
  }

  // The folder navigation of a tree in its location line: Go to /, Back to the terminal's folder and Up one level, always
  // all three so no icon moves (issue #85); the lower tree has no terminal, so no Back. Go to / and Up are dimmed at the top
  // (and, in the upper tree, without a terminal to key the navigation to), Back unless the tree is navigated away from the
  // terminal's folder.
  navButtons(t, tree = this.trees.follow) {
    const nav = this.navState(tree), pre = tree.id === "pinned" ? "local-" : "";
    return [
      this.navButton(`${pre}files-top`, "slash", `Go to ${nav.top ?? "/"}`, t, nav.up ? (cx) => this.navigate(nav.top, cx, tree) : null),
      ...(tree.id === "pinned" ? [] : [this.navButton("files-back-terminal", "folder-tree", "Back to the terminal's folder", t, nav.away ? (cx) => this.navigate(nav.here, cx, tree) : null)]),
      this.navButton(`${pre}files-up`, "corner-left-up", "Up one level", t, nav.up ? (cx) => this.navigate(nav.up, cx, tree) : null),
      this.navButton(`${pre}files-goto`, "search", "Go to Path…", t, tree.root && (pre || paneId(focused())) ? () => this.openGoto(tree) : null),
    ];
  }

  // The Go to Path dialog for a tree, filled with its folder (from ~ on this computer) and a /, so it lists that folder.
  openGoto(tree) {
    const shown = tree.on ? tree.root : headerPath(tree.root, home()), value = shown.endsWith("/") ? shown : `${shown}/`;
    openOverlay({ mod: "filer-pro", props: { view: "goto", machine: tree.on, root: tree.root, tree: tree.id, value }, kind: "dialog", modal: true, width: 520, height: 430 });
  }

  // A tree's navigation state: the shown root, its parent and the top (up null at the top, and in the upper tree also
  // without a terminal), the terminal's folder and whether the upper tree is navigated away from it.
  navState(tree = this.trees.follow) {
    if (tree.id === "pinned") return { root: tree.root, up: upOf(tree.root), top: topOf(tree.root), here: null, away: false };
    const here = location().cwd, pane = paneId(focused());
    const away = Boolean(pane && this.nav?.has(pane) && tree.root && here && tree.root !== here);
    return { root: tree.root, up: pane ? upOf(tree.root) : null, top: topOf(tree.root), here, away };
  }

  // A small icon button of a location line (a 12px glyph in a 20px hit area); without onClick dimmed.
  navButton(id, glyph, label, t, onClick) {
    return div().id(id).w(LINE.hit).h(LINE.hit).flex_none().flex().items_center().justify_center().rounded(6).tooltip(label).accessibility_label(label)
      .when(Boolean(onClick), el => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(svg(`${BASE}/${glyph}.svg`).size(LINE.icon).text_color(onClick ? t.muted : t.dim));
  }

  // The menu for the folder a tree shows (#112): the Folder actions button and a right click in the free area open it.
  folderMenu(tree) {
    const state = { paste: { enabled: false }, selecting: tree.selecting === true, remote: Boolean(tree.on), hideDotfiles: this.conf.hide_dotfiles === true, ...this.transfers(tree).state };
    return { mod: "filer-pro", props: { view: "menu", scope: "root", tree: tree.id, machine: tree.on, root: tree.root, folder: tree.root, selecting: tree.selecting === true, editor: editorMenu(this.conf), hidden: state.hideDotfiles }, kind: "popup", at: "pointer", width: MENU_WIDTH, height: menuHeight(rootMenuItems(state)) };
  }

  // The line above each tree, always shown (#112): where it is (a machine, or This Mac), its folder, the navigation and the
  // Folder actions button. The folder is cut at the front to the measured width; the buttons never shrink.
  locationLine(t, tree) {
    const pinned = tree.id === "pinned", pre = pinned ? "local-" : "";
    const name = tree.on ?? "This Mac", where = tree.root ? (tree.on ? tree.root : headerPath(tree.root, home())) : "";
    const w = (this.lineWidths ??= {})[tree.id] ?? 200;
    return h_flex().id(`${pre}files-line`).h(LINE.height).flex_none().px(LINE.padX).gap(LINE.gap).items_center().text_size(LINE.text).border_b(1).border_color(t.border)
      .child(svg(`${BASE}/${tree.on ? "server" : "laptop"}.svg`).size(LINE.icon).flex_none().text_color(t.muted))
      .child(div().flex_none().font_medium().text_color(t.foreground).child(name))
      .child(h_flex().id(`${pre}files-line-path`).flex_1().min_w(0).overflow_hidden().text_color(t.dim)
        .on_size_change((size, cx) => {
          const next = Math.floor(size.width / 8) * 8;
          if (next !== (this.lineWidths ??= {})[tree.id]) { this.lineWidths[tree.id] = next; cx.notify(); }
        })
        .when(Boolean(where), el => el.tooltip(tree.root).child(div().min_w(0).truncate().child("· " + frontTruncate(where, pathChars(w, LINE.text))))))
      .children(this.navButtons(t, tree))
      .child(div().w(1).h(12).mx(3).flex_none().bg(t.border))
      .child(this.navButton(`${pre}files-actions`, "ellipsis", "Folder actions", t, (cx) => { if (tree.root) { this.dropOtherSelection(tree); openOverlay(this.folderMenu(tree)); cx.notify(); } }))
      .when(pinned, el => el.child(this.localClose(t)));
  }

  // The × at the right end of the lower tree's line: hides the lower tree, the same state change as the header toggle.
  localClose(t) {
    return div().id("local-files-close").w(LINE.hit).h(LINE.hit).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Hide This Mac").accessibility_label("Hide This Mac")
      .on_click((_e, cx) => { const state = this.localTree(); setShared(LOCAL_TREE_KEY, writeLocalTree(state, { shown: false })); cx.notify(); })
      .child(svg(`${BASE}/x.svg`).size(LINE.icon).text_color(t.muted));
  }

  // A header button in the style of the preview's Source/Preview button; `child` is a text or an element.
  tool(id, child, t, onClick) {
    return div().id(id).px(7).py(2).rounded(6).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx)).child(child);
  }

  // The Refresh button in the header: reads the config again (hand edits), then reloads every shown tree and the open file
  // (issue #31: without refresh_seconds nothing polls; this is how an outside change on a machine shows).
  refreshButton(t) {
    return div().id("files-refresh").w(24).h(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Refresh all trees").accessibility_label("Refresh all trees")
      .on_click((_e, cx) => {
        const trees = [...new Set([...this.shownTrees(), this.fileSide().tree])]; // the open file's tree, also when it is hidden
        // Calculated folder sizes are a snapshot (lib/sizes.js): Refresh drops those of the shown folder and below.
        for (const tree of trees) {
          const sizes = shared("filer-pro.sizes"), next = dropSizes(sizes, tree.on, tree.root, Date.now());
          if (next !== sizes) setShared("filer-pro.sizes", next);
        }
        this.reloadConfig(cx, { file: FILE_NAMED, force: true }, trees);
      })
      .child(svg(`${BASE}/refresh-cw.svg`).size(14).text_color(t.muted));
  }

  // The file actions of the selection bar (#99): icon buttons that run the same requests as the menu for several rows.
  // Dimmed and without a click while nothing is selected (the Select Files mode).
  selectionButtons(t, tree = this.trees.follow) {
    const items = this.selectedItems(tree);
    return [["download", "download.svg"], ["copy", "copy.svg"], ["cut", "scissors.svg"], ["delete", "trash.svg"]].map(([action, glyph]) => {
      const label = barLabel(action, items.length);
      const on = items.length > 0;
      return div().id(`files-selection-${action}`).w(24).h(24).flex_none().flex().items_center().justify_center().rounded(6)
        .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.request(selectionRequest(action, { on: tree.on, root: tree.root, items })); cx.notify(); }))
        .when(!on, (el) => el.opacity(0.4))
        .tooltip(label).accessibility_label(label)
        .child(svg(`${BASE}/${glyph}`).size(14).text_color(t.muted));
    });
  }

  // The Settings button in the panel header while no file is open (and, while an update is out, also with a file open):
  // a gear in a 24px hit area, muted at rest.
  // state: gearState (lib/update.js). While a newer release is out: gold icon, a light gold background, a gold dot top
  // right and a slow shine (a gold layer whose opacity loops every 2.4 s, natively: no render runs for it).
  gear(t, state = { update: false, tip: "Settings" }) {
    const on = state.update === true;
    return div().id("files-settings").relative().w(24).h(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .when(on, (e) => e.bg(gold("1a")))
      .hover((s) => s.bg(on ? gold("33") : t.hover)).tooltip(state.tip).accessibility_label(on ? `Settings, ${state.tip}` : "Settings")
      .on_click(() => { this.openSettings().catch((e) => notify({ title: "Settings", body: String(e?.message ?? e), level: "error" })); })
      .when(on, (e) => e.child(div().id("files-settings-shine").absolute().top(0).left(0).size(24).rounded(6).bg(gold("38")).loop("opacity", { from: 0.15, to: 1, period: 2400 })))
      .child(svg(`${BASE}/settings.svg`).size(14).text_color(on ? GOLD : t.muted))
      .when(on, (e) => e.child(div().id("files-settings-dot").absolute().top(2).right(2).size(6).rounded(3).bg(GOLD)));
  }

  // The fullscreen dialog (props view "file"): the same header buttons and viewer as the panel, plus Close. Esc closes a
  // dialog through the app; the root hears it too in case the editor holds the keyboard (as the name dialog does).
  fileOverlay(t, cx) {
    const p = props(), dark = Boolean(settings().dark);
    if (this.doc?.diagrams && this.previewer && this.colorKey !== this.previewer.colorKey(t)) this.renderDiagrams(cx);
    const close = () => { try { closeOverlay(p.overlay); } catch {} };
    return v_flex().id("files-full").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => this.fileKey(e, cx, close))
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(this.fileTitle(t, dark, false))
        .children(this.previewTools(t))
        .children(this.editTools(t))
        .child(div().id("files-full-close").h(22).px(7).flex_none().flex().items_center().rounded(6).border_1().border_color(t.border)
          .text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Close").accessibility_label("Close")
          .on_click((_e, cx) => this.requestLeave(close, cx)).child("Esc")))
      .child(this.viewer(t));
  }

  // A click on a file row or a macOS package row (local only, lib/bundles.js) under double_click_files or
  // double_click_apps, read at each click (lib/clicks.js fileClick). "select" marks the row as the tree marks the last
  // opened file; "open" shows a file in the viewer and starts a package like the Finder does (lib/open.js openBundle).
  clickFile(path, bundle, event, cx, tree = this.trees.follow) {
    // Local archives and Office documents (lib/binary.js) are apps for the click: double_click_apps decides. A single
    // click shows the message with an Open button; the double click starts the default app (binaryView). On a machine
    // nothing is ever downloaded or opened by a click: the regular file click shows the message (show() skips the read).
    if (!bundle && !tree.on && isBinaryName(path)) {
      const a = fileClick(event, this.conf.double_click_apps);
      if (a === "open") { tree.lastOpened = path; cx.notify(); this.openBinary(path, tree); }
      else if (a) this.show(path, cx, { tree });
      return;
    }
    const action = fileClick(event, bundle ? this.conf.double_click_apps : this.conf.double_click_files);
    if (action === "open" && !bundle) { this.show(path, cx, { tree }); return; }
    if (!action) return;
    tree.lastOpened = path; cx.notify();
    if (action === "open") openBundle(joinPath(tree.root, path), { exec, notify, platform }).catch(() => {});
  }

  // Opens a local file with the default app after the checks of lib/open.js (like Open in the menu). Never on a machine.
  openBinary(path, tree = this.fileSide().tree) {
    if (tree.on) return;
    openChecked(joinPath(tree.root, path), { app: "default" }, { exec, notify, platform }).catch(() => {});
  }

  // The message of a file that is not text. Locally (openable) with an Open button, and a double click on it (the first
  // click showed this view in place of the tree) starts the default app when double_click_apps is on.
  binaryView(t) {
    const path = this.file, tree = this.fileSide().tree;
    return v_flex().id("files-binary").flex_1().min_h(0).p(12).gap(8).items_start().text_color(t.dim)
      .on_click((e, cx) => { if (this.openable && this.file === path && this.conf.double_click_apps && e.click_count === 2) this.openBinary(path, tree); })
      .child(div().child(this.fileError))
      .when(this.openable, el => el.child(this.tool("files-open-binary", "Open", t, (cx) => { cx.stop_propagation(); this.openBinary(path, tree); })));
  }

  // Cmd+click: remote rows are downloaded and shown in the Finder, local rows are only shown there.
  reveal(path, tree = this.trees.follow) {
    if (tree.on) { this.request({ machine: tree.on, path: joinPath(tree.root, path), reveal: true }); return; }
    const [cmd, args] = platform.revealArgs(joinPath(tree.root, path));
    exec(cmd, args).catch(() => {});
  }

  // Dropped Finder items: upload (remote tree) or local copy into the folder the drop landed on.
  // A drop that equals the last remote drag is that drag, never local paths (#102); remote-looking paths are refused.
  drop(paths, rowPath, rowIsDir, tree = this.trees.follow) {
    const plan = dropPlan({ press: this.press, paths, dest: { on: tree.on, root: tree.root, rowPath, rowIsDir } });
    if (plan.kind === "requests") { this.press = null; for (const r of plan.requests) this.request(r); return; }
    const local = () => { const r = dropRequest({ on: tree.on, root: tree.root, rowPath, rowIsDir, paths }); if (r) this.request(r); };
    if (plan.kind === "local") return local();
    Promise.all(paths.map((p) => fs.exists(p))).then((ok) => {
      if (ok.every(Boolean)) local();
      else notify({ title: "Drop refused", body: "This drag came from a machine. Drag it again from its row.", level: "error" });
    }).catch(() => notify({ title: "Drop refused", body: "Could not check the dropped paths.", level: "error" }));
  }

  anyLoading() { return this.shownTrees().some((t) => t.loading); }

  // Reloads every tree on screen (a change signal, the periodic timer, a new config).
  refreshAll(cx, opts) { for (const tree of this.shownTrees()) this.refresh(cx, opts, tree); }

  // The visible tree rows under the list settings; rows() and the spacer of an open file use the same (issue #5).
  visible(tree = this.trees.follow) {
    return visibleRows(tree.entries, tree.folders, { limit: this.conf.list_total, maxDepth: this.conf.tree_depth, isDir: (entry, path) => treeDir(entry, path, tree.packages) });
  }

  // The tree rows; the last opened file is marked with t.selected (issue #5). With show_sizes (issue #58) a size column
  // sits right-aligned directly left of the git mark, which then keeps a fixed slot at the edge so the sizes line up.
  rows(t, dark, tree = this.trees.follow) {
    const sizes = this.conf.show_sizes === true ? shared("filer-pro.sizes") ?? {} : null, font = sizes ? settings().font_family : null;
    const boxes = tree.selecting === true, none = !tree.selected?.size && !boxes;
    const pre = tree.id === "pinned" ? "local-" : ""; // element ids of the lower tree
    const sel = tree.selected?.size > 1 ? this.selectedItems(tree) : null;
    return this.visible(tree).map(({ path, entry, depth }) => {
      if (entry.note) return h_flex().id(`${pre}file-${path}-note`).h(ROW_H).flex_none().pl(8 + (boxes ? 16 + 7 : 0) + depth * 18 + 19).pr(8).items_center().text_size(12).text_color(t.dim).child(div().flex_1().min_w(0).truncate().child(entry.name));
      const open = tree.folders.has(path), mark = tree.marks[joinPath(tree.root, path)];
      // A macOS package acts as a file until its contents are shown (lib/bundles.js); `dir` decides chevron, click and drop.
      const dir = treeDir(entry, path, tree.packages), bundle = entry.bundle === true, contents = bundle && dir;
      // The last opened file is marked only while no selection competes with it. In checkbox mode the box leads the row and
      // a spacer (pulled back over the row gap) carries the depth, so the boxes line up in one column.
      const picked = tree.selected?.has(path) === true, current = path === tree.lastOpened && none;
      // Dragging a selected row drags the whole selection of its tree; a remote press is remembered for the drop.
      const items = picked && sel ? sel : [{ path: joinPath(tree.root, path), isDir: entry.dir === true }];
      const spec = dragSpec({ on: tree.on, paths: items.map((i) => i.path) });
      const drag = this.drag ?? DRAG;
      return h_flex().id(`${pre}file-${path}`).tooltip(entry.name).h(ROW_H).flex_none().pl(boxes ? 8 : 8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(picked || current, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .when(boxes, el => el.role("check_box").accessibility_label(`${entry.name}, ${picked ? "checked" : "not checked"}`))
        .on_click((e, cx) => { cx.stop_propagation(); this.clickRow(path, dir, bundle, e, cx, tree); })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          // A menu on a row outside the selection ends the selection, except in checkbox mode; the other tree's ends too.
          if (this.dropOtherSelection(tree)) cx.notify();
          if (tree.selecting !== true && tree.selected?.size && !tree.selected.has(path)) { this.clearSelected(tree); cx.notify(); }
          // Several rows (a folder and what lies inside it count once) get the short menu for all of them (#99).
          const items = picked ? this.selectedItems(tree) : [];
          const multi = items.length >= 2 ? { items, count: items.length } : {};
          const xfer = this.transfers(tree);
          const menuState = { paste: { enabled: false }, ...xfer.state, ...rowMenuState({ name: entry.name, isDir: entry.dir, machine: tree.on, platform: window()?.platform, bundle, contents, selecting: tree.selecting === true, count: multi.count }) };
          openOverlay({ mod: "filer-pro", props: { view: "menu", tree: tree.id, machine: tree.on, root: tree.root, path: joinPath(tree.root, path), isDir: entry.dir, bundle, contents, selecting: tree.selecting === true, folder: dropTarget(tree.root, path, dir), editor: editorMenu(this.conf), ...xfer.props, ...multi }, kind: "popup", at: "pointer", width: MENU_WIDTH, height: menuHeight(rowMenuItems(menuState)) });
        })
        .on_drop((e, cx) => this.drop(e.paths, path, dir, tree))
        .when(Boolean(spec) && drag.rows !== false, el => el.drag_paths(spec.paths, { on: spec.on })
          .on_mouse_down("left", () => { this.press = pressMemory(tree.on, spec.paths, items.map((i) => i.isDir), Date.now()); }))
        .when(boxes, el => el.child(checkBox(t, picked)).when(depth > 0, e => e.child(div().w(depth * 18).flex_none().ml(-7))))
        .child(this.chevron(path, dir, open, t, tree))
        .child(image(bundle && !dir ? bundleIcon(entry.name, dark) : icon(path, entry.dir, open, dark)).size(16).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(sizes), el => el.child(this.sizeCell(path, entry, sizes, font, t, tree)))
        .when(Boolean(mark) || Boolean(sizes), el => el.child(div().text_size(11).when(Boolean(sizes), m => m.w(12).flex_none().flex().justify_center()).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark ?? "")));
    });
  }

  // The chevron of a row. In checkbox mode a click on it only opens or closes the folder (a double click does nothing more).
  chevron(path, dir, open, t, tree = this.trees.follow) {
    if (!dir) return div().w(12).flex_none();
    const glyph = svg(`${BASE}/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim);
    if (tree.selecting !== true) return glyph;
    return div().id(`${tree.id === "pinned" ? "local-" : ""}chevron-${path}`).w(12).flex_none().on_click((e, cx) => { cx.stop_propagation(); if (!(e?.click_count > 1)) this.toggle(path, cx, tree); }).child(glyph);
  }

  // The size of a row (lib/sizes.js sizeCell): text 11, dim, in the terminal font so the digits line up; a spinner
  // while Calculate Size runs on the folder.
  sizeCell(path, entry, sizes, font, t, tree = this.trees.follow) {
    const calc = Boolean(tree.on) || window()?.platform !== "windows"; // Calculate Size is dimmed on local Windows
    const cell = sizeCell(entry, entry.dir ? sizes[sizeKey(tree.on, joinPath(tree.root, path))] : undefined, Date.now(), calc);
    const el = div().id(`${tree.id === "pinned" ? "local-" : ""}file-${path}-size`).flex_none().flex().justify_end().text_size(11).text_color(t.dim).when(Boolean(font), e => e.font_family(font));
    if (cell.spin) return el.child(svg(`${BASE}/loader-circle.svg`).size(11).text_color(t.dim).spin(900));
    return el.when(Boolean(cell.title), e => e.tooltip(cell.title)).child(cell.text);
  }

  // A rename, a delete or a finished job changed the file system: reload the tree and the open file soon.
  // The gate (lib/reload.js) makes a burst of signals one reload and catches up a signal from during a load.
  pollReload(cx) {
    const changed = shared("filer-pro.changed");
    if (this.reload.signal(changed?.at ?? null)) {
      for (const tree of this.shownTrees()) {
        const open = expandPath(changed?.expand, tree.root, tree.on);
        if (open) tree.folders.add(open);
      }
      // Kept on the copy, not passed along: take() may only let the reload through later (gap, running load). The open
      // file's own tree reloads it.
      const file = this.fileSide();
      if (changed?.at !== this.ownChanged) file.tree.fileWanted = Math.max(file.tree.fileWanted ?? 0, FILE_ALL);
      // A chmod of the open file, its folder or (recursive) a folder above it: probe it again even when its text is
      // unchanged, so the edit check and mode follow (issue #41). Kept like fileWanted until the next flight ends.
      if (permsCover(changed?.perms, { on: file.on, root: file.root, file: this.file })) file.tree.fileForce = true;
    }
    if (this.context && this.reload.take(this.anyLoading())) this.refreshAll(cx);
  }

  // The lower tree follows the shared state (filer-pro.localtree): shown or not, and its root. It never looks at the focus.
  // Hidden, its context is dropped, which ends its watch loops. While the config is not read, nothing is listed (the start
  // folder is a setting). A file open from it keeps the tree until the file is closed.
  syncPinned(cx) {
    const state = this.localTree(), pinned = this.trees.pinned;
    if (!state.shown) {
      if (!pinned?.context) return;
      if (this.file && this.fileSide().tree === pinned) { if (this.edit?.dirty) return; this.show(null); }
      this.clearSelected(pinned); pinned.selecting = false;
      pinned.context = null; pinned.watched = null; pinned.gitWatch = null; pinned.loading = false;
      return;
    }
    if (this.cfgPending === true) return;
    const start = startFolder(this.conf, home());
    // The setting changed since the root was taken from it: the lower tree goes back to the new start folder.
    if (start && state.seed !== start) {
      const reset = state.seed != null || state.root == null;
      setShared(LOCAL_TREE_KEY, writeLocalTree(state, reset ? { seed: start, root: null } : { seed: start }));
      if (reset) state.root = null;
    }
    const root = state.root ?? start;
    if (!root) return;
    const tree = this.trees.pinned ??= createTree("pinned");
    if (tree.context?.key !== pinnedContext(root).key) { tree.want = root; this.refresh(cx, {}, tree); }
  }

  // The header toggle for the lower tree (Show This Mac / Hide This Mac): a button in the frame of the navigation buttons.
  localToggle(t) {
    const on = this.localTree().shown, label = on ? "Hide This Mac" : "Show This Mac";
    return div().id("files-local-toggle").w(24).h(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover)).tooltip(label).accessibility_label(label)
      .on_click((_e, cx) => { const state = this.localTree(); setShared(LOCAL_TREE_KEY, writeLocalTree(state, { shown: !state.shown })); cx.notify(); })
      .child(svg(`${BASE}/panel-bottom.svg`).size(14).text_color(on ? t.foreground : t.muted));
  }

  // One tree's scroll container: its rows, the free-area menu and the drop target. It stays mounted while a file is open, at
  // zero height with a spacer of the same content height: GPUI keeps a scroll offset only for elements rendered every frame (issue #5).
  treeView(t, dark, tree) {
    const pinned = tree.id === "pinned";
    return v_flex().id(pinned ? "files-tree-local" : "files-tree").min_h(0).overflow_y_scrollbar()
      .when(!this.file, el => el.flex_1().p(TREE_PAD).children(this.rows(t, dark, tree)))
      .when(Boolean(this.file), el => el.flex_none().h(0).p(0).child(div().flex_none().h(this.visible(tree).length * ROW_H + 2 * TREE_PAD)))
      .on_drop((e, cx) => this.drop(e.paths, null, false, tree))
      .on_click((_e, cx) => {
        if (this.dropOtherSelection(tree)) cx.notify();
        if (tree.selecting !== true && (tree.selected?.size || tree.anchor)) { this.clearSelected(tree); cx.notify(); }
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        if (!tree.root) return;
        if (this.dropOtherSelection(tree)) cx.notify();
        openOverlay(this.folderMenu(tree));
      })
      .when(Boolean(tree.error) || !tree.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(tree.error || (tree.entries.get("")?.denied ? NO_LIST_MESSAGE : tree.loading ? "Loading files…" : tree.root ? "No files" : "No folder"))))
      .when(tree.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child(limitText(this.conf.list_per_folder, this.conf.list_total))));
  }

  // One tree with its location line (#112: shown without the lower tree too). With a file open the frame has no height,
  // the tree stays mounted (treeView) and the line is left out.
  singleView(t, dark, tree) {
    return v_flex().min_h(0).when(Boolean(this.file), el => el.flex_none()).when(!this.file, el => el.flex_1().child(this.locationLine(t, tree)))
      .child(this.treeView(t, dark, tree));
  }

  // The two trees in a vertical split: a frame that measures the height, the resizable group inside. The group is drawn
  // once the height or the stored sizes are known (its panels need a start size). With a file open the frame has no
  // height but keeps its structure, so each tree keeps its scroll offset.
  splitView(t, dark, trees, local) {
    const frame = v_flex().id("files-split-frame").min_h(0).on_size_change((size, cx) => {
      const h = Math.floor(size.height);
      if (h > 0 && h !== this.splitHeight) { this.splitHeight = h; cx.notify(); }
    }).when(Boolean(this.file), el => el.flex_none().h(0).overflow_hidden()).when(!this.file, el => el.flex_1());
    const first = local.sizes ? local.sizes[0] : this.splitHeight ? Math.round(this.splitHeight * DEFAULT_SPLIT) : null;
    if (first === null) return frame;
    const panel = (tree, size) => {
      const el = resizable_panel().size_range(MIN_TREE_PX);
      return (size ? el.size(size) : el).child(v_flex().size_full().min_h(0).child(this.locationLine(t, tree)).child(this.treeView(t, dark, tree)));
    };
    return frame.child(v_resizable("files-split").size_full()
      .on_resize((sizes, cx) => {
        const state = this.localTree(), next = writeLocalTree(state, { sizes: [sizes[0], sizes[1]] });
        if (next !== state) setShared(LOCAL_TREE_KEY, next);
      })
      .child(panel(trees[0], first))
      .child(panel(trees[1], null)));
  }

  render(cx) {
    if (props()?.overlay) return this.overlayView(cx);
    if (this.button) return this.toolbar(theme());
    const t0 = this.perf ? Date.now() : 0;
    if (this.target().key !== this.context?.key) this.refresh(cx);
    this.pollReload(cx);
    this.pollPackage(cx);
    this.pollGoto(cx);
    this.pollSelect(cx);
    this.syncPinned(cx);
    const t = theme(), dark = Boolean(settings().dark);
    if (this.doc?.diagrams && this.previewer && this.colorKey !== this.previewer.colorKey(t)) this.renderDiagrams(cx);
    // update_check false makes the gear plain at once; the stored result is cleared by the next hourly pass.
    const gear = gearState(shared("filer-pro.update"), this.version, Boolean(this.conf.update_check));
    const bar = transfersBar(shared("filer-pro.jobs"), t, { onCancel: (id) => this.jobs.cancel(id).catch(() => {}), onDismiss: (id) => this.jobs.dismiss(id) });
    const trees = this.shownTrees(), local = this.localTree(), selTree = this.selectionTree() ?? this.trees.follow;
    const sel = this.file ? null : selectionBar(t, { count: selTree.selected?.size ?? 0, selecting: selTree.selecting === true }, {
      onDone: (cx) => { selTree.selecting = false; this.clearSelected(selTree); cx.notify(); },
      onClear: (cx) => { this.clearSelected(selTree); cx.notify(); },
      actions: this.selectionButtons(t, selTree),
    });
    const root = v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.requestLeave((cx) => { this.show(null); cx.notify(); }, cx)).child("←")))
        .child(svg(`${BASE}/folder-bolt.svg`).size(14).flex_none())
        .child(div().flex_none().font_semibold().child("Filer Pro"))
        .child(this.fileTitle(t, dark, true))
        .child(this.refreshButton(t))
        .when(!this.file, el => el.child(this.localToggle(t)))
        // The gear while no file is open; with a file open only while an update is out, so the gold signal always shows.
        .when(!this.file || gear.update, el => el.child(this.gear(t, gear)))
        .children(this.previewTools(t))
        .children(this.editTools(t))
        .when(Boolean(this.file) && Boolean(this.full), el => el.child(div().id("files-full").px(7).py(2).rounded(6).text_color(t.dim).tooltip("Open in full screen").child(svg(`${BASE}/maximize.svg`).size(13))))
        .when(Boolean(this.file) && !this.full, el => el.child(this.tool("files-full", svg(`${BASE}/maximize.svg`).size(13), t, (cx) => this.openFull(cx)))))
      .child(trees.length > 1 ? this.splitView(t, dark, trees, local) : this.singleView(t, dark, this.trees.follow))
      .when(Boolean(sel), el => el.child(sel))
      .when(Boolean(bar), el => el.child(bar))
      .when(Boolean(this.file), el => el.child(this.viewer(t)));
    if (this.perf) this.perf.sample("render", Date.now() - t0);
    return root;
  }
}

// The upper tree's state stays reachable as plain fields of the view (this.root, this.entries, ...): many callers and
// tests read and assign them, and they all mean the tree that follows the terminal.
for (const name of TREE_FIELDS) {
  Object.defineProperty(FilerPro.prototype, name, { get() { return this.trees.follow[name]; }, set(v) { this.trees.follow[name] = v; }, configurable: true });
}
