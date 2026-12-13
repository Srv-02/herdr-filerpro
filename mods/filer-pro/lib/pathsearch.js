// Go to Path suggestions: what the typed text asks for, the scripts that list candidates on the tree's machine, and a
// fuzzy ranking. Pure, so it runs under node --test; the dialog (ui/gotodialog.js) does the I/O and keeps the caches.
import { GOTO_PRELUDE } from "./navigate.js";

// Suggestions shown at once; a folder listing is cut at LIST_BYTES, the search index at INDEX_BYTES (about 30,000 paths)
// and INDEX_DEPTH levels, and gives up after INDEX_MS: the dialog stays quick on / or a home folder over SSH.
export const SHOWN = 8, LIST_BYTES = 400_000, INDEX_BYTES = 2_000_000, INDEX_DEPTH = 8, INDEX_MS = 8000;

// The typed text -> { mode: "path", dir, partial } when it names a folder to complete in (it has a / or starts with ~;
// dir as typed, up to and with the last /), else { mode: "fuzzy", query }: a search below the shown root.
export function parseTyped(text) {
  const s = String(text ?? "").trim();
  if (s === "~") return { mode: "path", dir: "~/", partial: "" };
  if (!s.includes("/")) return { mode: "fuzzy", query: s };
  const i = s.lastIndexOf("/");
  return { mode: "path", dir: s.slice(0, i + 1), partial: s.slice(i + 1) };
}

// `sh -c GOTO_LIST_SCRIPT goto-list <dir as typed> <root>`: the entries of that folder, NUL-terminated, folders with a
// trailing /. Exit 1 when it is not there.
export const GOTO_LIST_SCRIPT = GOTO_PRELUDE + String.raw`
cd -- "$p" 2>/dev/null || exit 1
for f in * .[!.]* ..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  if [ -d "$f" ]; then printf '%s/\0' "$f"; else printf '%s\0' "$f"; fi
done | head -c ${LIST_BYTES}`;

// Folders that are never searched: tools' caches and stores, and ~/Library on a Mac (a home folder search would spend its
// whole budget there). They can still be reached by typing their path.
const PRUNE = [".git", "node_modules", ".Trash", ".cache", ".npm", ".pnpm-store", ".cargo", ".rustup", ".gradle", ".m2", "__pycache__", ".venv", "venv", ".tox", ".next", ".nuxt", "Pods", "DerivedData"];

// `sh -c GOTO_INDEX_SCRIPT goto-index <root>`: paths below the root (relative, NUL-terminated, folders with a trailing /), cut
// at INDEX_BYTES (the cut last piece has no NUL and is dropped). Level by level, so the budget goes to shallow paths
// first, not to the first deep folder find walks into (-path's * also matches /: ./*/* and not ./*/*/* is level 2).
// Folders are named by a batched -exec printf, not one process per folder. A find stopped by head ends the loop.
export const GOTO_INDEX_SCRIPT = String.raw`cd -- "$1" 2>/dev/null || exit 1
d=1 pat=./*
while [ "$d" -le ${INDEX_DEPTH} ]; do
  find . -maxdepth "$d" \( ${PRUNE.map((n) => `-name '${n}'`).join(" -o ")} -o -path ./Library \) -prune -o -path "$pat" ! -path "$pat/*" \( -type d -exec printf '%s/\0' {} + -o -print0 \) 2>/dev/null
  [ $? -gt 128 ] && break
  d=$((d + 1)) pat=$pat/*
done | head -c ${INDEX_BYTES}`;

// An exec result of GOTO_LIST_SCRIPT or GOTO_INDEX_SCRIPT -> { items: [{ name, lower, dir }], cut } or null when it failed.
// name has no ./ and no trailing /; cut: the output reached the byte limit, so there may be more.
export function parseEntries(r, limit) {
  if (r?.code !== 0 && !(r?.stdout && r?.code === 141)) return null; // 141: find stopped by head (SIGPIPE)
  const out = String(r.stdout ?? ""), pieces = out.split("\0");
  pieces.pop(); // after the last NUL: empty, or a piece cut by head
  const items = [];
  for (let p of pieces) {
    if (p.startsWith("./")) p = p.slice(2);
    const dir = p.endsWith("/");
    if (dir) p = p.slice(0, -1);
    if (p) items.push({ name: p, lower: p.toLowerCase(), dir });
  }
  return { items, cut: out.length >= limit };
}

const SEP = new Set(["/", "-", "_", ".", " "]);

// How well one word w (lower case) matches the candidate: -1 when its letters are not all in it, in order. As it is
// written (a substring) scores most, more at the start of a part and in the last part of the path; else letter by letter
// from the end (so the file name wins over the folders above it): more at the start of a part, a camelCase hump, right
// after the previous letter, and in the last part.
function word(w, { name, lower }) {
  const slash = lower.lastIndexOf("/"), at = lower.lastIndexOf(w);
  if (at >= 0) {
    let s = 10 + w.length * 4;
    if (at === 0 || SEP.has(name[at - 1])) s += 10;
    if (at > slash) s += 15;
    if (at === slash + 1) s += lower.length - at === w.length ? 60 : 25; // the whole name, or its start
    return s;
  }
  let i = lower.length - 1, s = 0, prev = -2;
  for (let k = w.length - 1; k >= 0; k--) {
    const c = w[k];
    while (i >= 0 && lower[i] !== c) i--;
    if (i < 0) return -1;
    let pts = 1;
    const before = i > 0 ? name[i - 1] : "/";
    if (SEP.has(before)) pts += 8;
    else if (before === before.toLowerCase() && name[i] !== name[i].toLowerCase()) pts += 6; // camelCase hump
    if (prev === i + 1) pts += 5;
    if (i > slash) pts += 3;
    s += pts; prev = i; i--;
  }
  return s;
}

// The candidate's score for the words of a query (normal()): -1 unless every word matches; shorter paths win a tie.
export function score(words, item) {
  let s = 0;
  for (const w of words) {
    const one = word(w, item);
    if (one < 0) return -1;
    s += one;
  }
  return s - item.lower.length * 0.05;
}

// A query as rank() takes it: lower case, one space between words ("filer nav" is two words).
const normal = (q) => String(q ?? "").toLowerCase().trim().replace(/\s+/g, " ");

// The best `limit` candidates for q -> { top: [{ item, score }], matched } with matched every candidate that matches
// (the next, longer query only looks at those). One pass; the top list is kept sorted by insertion.
export function rank(query, items, limit = SHOWN) {
  const words = normal(query).split(" ").filter(Boolean), top = [], matched = [];
  for (const item of items) {
    const s = score(words, item);
    if (s < 0) continue;
    matched.push(item);
    if (top.length === limit && s <= top[limit - 1].score) continue;
    let j = top.length;
    while (j > 0 && top[j - 1].score < s) j--;
    top.splice(j, 0, { item, score: s });
    if (top.length > limit) top.pop();
  }
  return { top, matched };
}

// A folder's entries without a query: folders first, then by name, dot entries after the others.
export function listed(items, limit = SHOWN) {
  const key = (e) => `${e.dir ? 0 : 1}${e.name.startsWith(".") ? 1 : 0}${e.lower}`;
  return [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).slice(0, limit);
}

// The suggestions for the typed text from the candidates of its source (a folder listing or the index): rows of
// { label, value, dir } where value is what Go to Path resolves (folders end in / so Tab can go on typing).
// prev: the last result for the same source ({ query, matched }), reused while the query only grows.
export function suggest(typed, items, prev = null) {
  const q = typed.mode === "path" ? typed.partial : typed.query;
  const value = (e) => `${typed.mode === "path" ? typed.dir : ""}${e.name}${e.dir ? "/" : ""}`;
  const row = (e) => ({ label: e.name + (e.dir ? "/" : ""), value: value(e), dir: e.dir });
  if (q === "") return { rows: typed.mode === "path" ? listed(items).map(row) : [], memo: null };
  const pool = prev && normal(q).startsWith(prev.query) ? prev.matched : items;
  const { top, matched } = rank(q, pool);
  return { rows: top.map((t) => row(t.item)), memo: { query: normal(q), matched } };
}
