// Go to Path dialog: the path field and its suggestions (lib/pathsearch.js). An InputState created in init (never in
// render). ↑/↓ pick a suggestion, Tab puts it in the field, Enter or a click goes there, Esc closes (the field has the
// focus, so the keys arrive on this block, as in the picker mod).
// io from main.js: list(dir) and index() -> Promise<{ items, cut } | null> run on the tree's machine; go(value, cx)
// resolves the value and closes the dialog, or sets state.error.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { BASE } from "../lib/icons.js";
import { parseTyped, suggest, SHOWN } from "../lib/pathsearch.js";
import { frontTruncate } from "../lib/navigate.js";
import { group } from "../lib/numbers.js";

const WAIT_MS = 60; // the typing pause before suggestions are worked out
export const ROW = 26;

export function createGotoDialog(value, io, cx) {
  const state = { value, error: null, focused: true, busy: false, handle: cx.focus_handle(), rows: [], rowsFor: null, pick: -1, note: "", seq: 0, lists: new Map(), index: null, memo: null };
  state.input = InputState.new({ value, placeholder: "A path, or a name to search below this folder" });
  state.input.set_selected_range({ start: 0, end: value.length });
  state.input.on("change", (_e, cx) => {
    if (state.input.value() === state.value) return;
    state.value = state.input.value(); state.error = null;
    update(state, io, cx, WAIT_MS);
    cx.notify();
  });
  state.input.on("submit", (_e, cx) => submitGoto(state, io, cx));
  state.input.on("focus", (_e, cx) => { state.focused = true; cx.notify(); });
  state.input.on("blur", (_e, cx) => { state.focused = false; cx.notify(); });
  state.input.focus();
  cx.timer.after(600, () => state.input.focus());
  update(state, io, cx, 0);
  return state;
}

// Works out the suggestions for the field as it is, after `wait` ms without typing. Each folder is listed once and the
// search index is built once per dialog; a result for older text is dropped (seq).
export function update(state, io, cx, wait) {
  const n = ++state.seq;
  cx.spawn(async (cx) => {
    if (wait) await cx.sleep(wait);
    if (n !== state.seq) return;
    const text = state.value, typed = parseTyped(text), key = typed.mode === "path" ? `p:${typed.dir}` : "index";
    if (typed.mode === "fuzzy" && typed.query === "") { show(state, text, [], -1, ""); cx.notify(); return; }
    let src = typed.mode === "path" ? state.lists.get(typed.dir) : state.index;
    if (!src) {
      src = (typed.mode === "path" ? io.list(typed.dir) : io.index()).catch(() => null);
      if (typed.mode === "path") state.lists.set(typed.dir, src); else state.index = src;
      if (typed.mode === "fuzzy") { state.note = "Searching…"; cx.notify(); }
    }
    const got = await src;
    if (n !== state.seq) return;
    if (!got) { show(state, text, [], -1, typed.mode === "fuzzy" ? "Cannot search this folder" : ""); cx.notify(); return; }
    const { rows, memo } = suggest(typed, got.items, state.memo?.key === key ? state.memo : null);
    state.memo = memo && { ...memo, key };
    const q = typed.mode === "path" ? typed.partial : typed.query;
    const note = rows.length === 0 && q ? "No matches" : got.cut && typed.mode === "fuzzy" ? `Searched the first ${group(got.items.length)} paths` : "";
    show(state, text, rows, rows.length && q ? 0 : -1, note);
    cx.notify();
  });
}

function show(state, text, rows, pick, note) {
  state.rows = rows; state.rowsFor = text; state.pick = pick; state.note = note;
}

// Enter and Go: the picked suggestion while it belongs to the text in the field, else the text itself.
export function submitGoto(state, io, cx) {
  if (state.busy) return;
  const row = state.rowsFor === state.value ? state.rows[state.pick] : null;
  const value = row?.value ?? state.value;
  if (value.trim()) io.go(value, cx);
}

// Tab: the picked suggestion (else the first) goes into the field, the cursor at its end; a folder lists its entries next.
export function complete(state, io, cx) {
  const row = state.rows[state.pick] ?? state.rows[0];
  if (!row || state.rowsFor !== state.value) return;
  state.input.set_value(row.value);
  state.input.set_selected_range({ start: row.value.length, end: row.value.length });
  state.value = row.value; state.error = null;
  update(state, io, cx, 0);
}

// The keys of the dialog -> true when handled.
export function gotoKey(state, io, e, cx, onCancel) {
  const n = state.rows.length;
  if (e.key === "escape") onCancel(cx);
  else if (e.key === "down" && n) state.pick = (state.pick + 1) % n;
  else if (e.key === "up" && n) state.pick = (Math.max(state.pick, 0) + n - 1) % n;
  else if (e.key === "tab" && !e.modifiers?.shift) complete(state, io, cx);
  else return false;
  return true;
}

// handlers: { onCancel(cx) }
export function gotoView(t, state, io, handlers) {
  const ok = !state.busy && state.value.trim() !== "";
  const button = (id, text, primary, enabled, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
    .border_1().border_color(primary && enabled ? t.solid : t.input).bg(primary && enabled ? t.solid : t.raised)
    .text_color(primary && enabled ? t.solid_foreground : enabled ? t.foreground : t.dim).text_size(12.5).font_medium()
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => action(cx))).child(text);
  const row = (r, i) => h_flex().id(`filer-pro-goto-row-${i}`).h(ROW).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
    .when(i === state.pick, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
    .tooltip(r.value).on_click((_e, cx) => io.go(r.value, cx))
    .child(svg(`${BASE}/${r.dir ? "folder" : "file"}.svg`).size(12).flex_none().text_color(t.muted))
    .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(frontTruncate(r.label, 70)));
  return v_flex().id("filer-pro-goto").track_focus(state.handle)
    .on_key_down((e, cx) => { if (gotoKey(state, io, e, cx, handlers.onCancel)) { cx.stop_propagation(); cx.notify(); } })
    .size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Go to Path"))
      .child(div().id("filer-pro-goto-esc").text_size(11).text_color(t.dim)
        .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Close").accessibility_label("Close").on_click((_e, cx) => handlers.onCancel(cx)).child("Esc")))
    .child(Input.new(state.input).h(32).px(10).rounded(8).border_1().border_color(state.focused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
    .child(v_flex().id("filer-pro-goto-rows").h(SHOWN * (ROW + 1)).flex_none().gap(1).children(state.rows.map(row)))
    .child(div().h(16).text_size(11).text_color(state.error ? t.ansi1 : t.dim).truncate().child(state.error ?? state.note ?? ""))
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().text_size(11).text_color(t.dim).child("↑↓ pick · Tab complete · Enter go"))
      .child(button("filer-pro-goto-cancel", "Cancel", false, true, handlers.onCancel))
      .child(button("filer-pro-goto-ok", "Go", true, ok, (cx) => submitGoto(state, io, cx))));
}
