// The search dialog's ranking, marking and grouping. Run: npx tsx scripts/searchRank.check.ts
import assert from "node:assert";
import { groupHits, marks, metaOf, rankOf, ranker, searchable, shortDay, snippet, sortHits, words, type Hit } from "../convex/lib/searchRank";

// Exact beats the start of a name, which beats the start of a word, which beats inside a word, which beats
// every word somewhere in the rest. A code or a whole email typed is exact.
assert.equal(rankOf("c-26-494", ["Krutik Tikam", "C-26-494"]), 0);
assert.equal(rankOf("KRUTIK@EXAMPLE.COM", ["Krutik Tikam", "krutik@example.com"]), 0);
assert.equal(rankOf("krut", ["Krutik Tikam"]), 1);
assert.equal(rankOf("tik", ["Krutik Tikam"]), 2);
assert.equal(rankOf("utik", ["Krutik Tikam"]), 3);
assert.equal(rankOf("tikam developer", ["Krutik Tikam"], ["Full Stack Developer"]), 4);
assert.equal(rankOf("rahul", ["Krutik Tikam"], ["Full Stack Developer"]), null);
assert.equal(rankOf("  ", ["anything"]), null);
assert.equal(rankOf("a.b", ["axb"]), null, "typed text is not a pattern");
assert.equal(rankOf("26-004", ["AS-26-004"]), 2, "after punctuation is the start of a word");

// One search's ranker gives what rankOf gives, row after row.
const match = ranker("tik");
assert.deepEqual([match(["Krutik Tikam"]), match(["Tikam"]), match(["Rahul"])], [2, 1, null]);
// A search needs one word of two letters or more: lone letters match nearly everything.
assert.deepEqual(["kr", "a b", "a", " ", "a bc", "C-26-494"].map(searchable), [true, false, false, false, true, true]);

// The phrase is marked where it appears, in any case; failing that each word; overlapping marks join.
const joined = (q: string, t: string) => marks(t, q).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");
assert.equal(joined("krutik", "Krutik Tikam"), "[Krutik] Tikam");
assert.equal(joined("tik", "Krutik Tikam"), "Kru[tik] [Tik]am");
assert.equal(joined("tikam krutik", "Krutik Tikam"), "[Krutik] [Tikam]");
assert.equal(joined("kru krut", "Krutik"), "[Krut]ik");
assert.equal(joined("zzz", "Krutik"), "Krutik");

assert.equal(shortDay("2026-12-03"), "3 Dec");
assert.equal(shortDay(Date.UTC(2026, 11, 3, 20, 0)), "4 Dec", "India time, past midnight there");
assert.equal(shortDay(undefined), "");
assert.equal(metaOf("HR", "HR", "", undefined, false, "a@b.co"), "HR · a@b.co", "empty parts and repeats left out");
assert.equal(words("pending_review"), "Pending review");
assert.equal(words("in-progress"), "In progress");
assert.equal(snippet("short", "x"), "short");
const long = `${"a ".repeat(60)}the needle is here ${"b ".repeat(60)}`;
assert.ok(snippet(long, "needle").includes("needle") && snippet(long, "needle").startsWith("…") && snippet(long, "needle").endsWith("…"));

// Best first, then by kind, then as sent.
const h = (kind: Hit["kind"], rank: number, id: string, who?: string): Hit => ({ kind, id, title: id, meta: "", place: "", rank, ...(who ? { who: { key: who, name: who } } : {}) });
assert.deepEqual(sortHits([h("task", 2, "t"), h("brief", 2, "b"), h("candidate", 3, "c"), h("brief", 0, "b0")]).map((x) => x.id), ["b0", "b", "t", "c"]);

// One person in several places is one group, their candidate panel before their application; a person found
// once stays in their kind's group; groups come in the order of their best row.
const groups = groupHits([
  h("application", 1, "app", "krutik"),
  h("staff", 1, "staff", "krutika"),
  h("candidate", 2, "cand", "krutik"),
  h("interview", 2, "int", "krutik"),
  h("brief", 0, "brief"),
  h("application", 3, "other", "someone"),
]);
assert.deepEqual(
  groups.map((g) => [g.title, g.person, g.hits.map((x) => x.id)]),
  [
    ["Briefs", false, ["brief"]],
    ["krutik", true, ["cand", "int", "app"]],
    ["Staff", false, ["staff"]],
    ["Applications", false, ["other"]],
  ]
);
console.log("searchRank: ok");
