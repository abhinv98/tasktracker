// Which brand a brief with no brand is suggested for, and why. Run: npx tsx scripts/brandSuggest.check.ts
import assert from "node:assert";
import { brandsNamed, suggestBrand, type Evidence } from "../convex/lib/brandSuggest";

const brands = [
  { id: "mal", name: "Malpani Group" },
  { id: "ecu", name: "eCultify" },
  { id: "taj", name: "Taj" },
  { id: "tajh", name: "Taj Hotels" },
  { id: "mod", name: "Mad Over Donuts" },
  { id: "bom", name: "The Bombay Store" },
  { id: "sha", name: "Shah Foods" },
  { id: "shc", name: "Shah Clinic" },
  { id: "ola", name: "Ola" },
];
const all = new Set(brands.map((b) => b.id));
const none: Evidence = { title: "", description: "", assignees: [], manager: null, teams: [], creator: null };
const brief = (e: Partial<Evidence>) => ({ ...none, ...e });
const named = (text: string) => brandsNamed(text, brands).map((n) => n.brandId).sort();

// Names: whole words, any case, accents and punctuation ignored; a distinctive first word is a short form.
assert.deepEqual(named("Diwali creatives for MALPANI"), ["mal"]);
assert.deepEqual(named("malpani-group reel"), ["mal"]);
assert.deepEqual(named("ecultify.com revamp"), ["ecu"]);
assert.deepEqual(named("#MadOverDonuts launch"), ["mod"], "a hashtag is the name run together");
assert.deepEqual(named("Olaf poster, tajmahal shoot"), [], "inside a word is not a name");
assert.deepEqual(named("Taj Hotels Diwali"), ["tajh"], "the longer name wins over the one inside it");
assert.deepEqual(named("The Bombay Store window"), ["bom"]);
assert.deepEqual(named("the store window"), [], "'The' is no short form");
assert.deepEqual(named("Shah reels"), [], "two brands start with Shah, so it stands for neither");
assert.deepEqual(named("Shah Clinic and eCultify"), ["ecu", "shc"]);

// 1. The title decides, else the description, and the reason quotes what was found.
assert.deepEqual(suggestBrand(brief({ title: "Malpani Diwali post" }), brands, all), { brandId: "mal", reason: "'Malpani' is in the title" });
assert.deepEqual(suggestBrand(brief({ title: "Diwali post", description: "For eCultify's page" }), brands, all), {
  brandId: "ecu",
  reason: "'eCultify' is in the description",
});

const riya = { name: "Riya", brandIds: ["mal", "mal", "mal", "mal"] };
const om = { name: "Om", brandIds: ["mal", "mal", "mal"] };
const dev = { name: "Dev", brandIds: ["ecu", "ecu", "ecu"] };
const spread = { name: "Kiran", brandIds: ["mal", "ecu", "mal", "ola"] };

// 2. People who work only on one brand.
assert.deepEqual(suggestBrand(brief({ assignees: [riya, spread] }), brands, all), {
  brandId: "mal",
  reason: "its tasks are with Riya, who works only on Malpani Group",
});
assert.equal(suggestBrand(brief({ assignees: [riya, om] }), brands, all)?.reason, "its tasks are with Riya and Om, who work only on Malpani Group");
assert.equal(suggestBrand(brief({ assignees: [{ name: "New", brandIds: ["mal", "mal"] }] }), brands, all), null, "two tasks are too few");
assert.equal(suggestBrand(brief({ assignees: [spread] }), brands, all), null, "someone on several brands says nothing");
// Two brands in the title leave only those: someone loyal to one of them settles it, one loyal to a third does not.
assert.equal(suggestBrand(brief({ title: "Shah Clinic x eCultify", assignees: [dev] }), brands, all)?.brandId, "ecu");
assert.equal(suggestBrand(brief({ title: "Shah Clinic x eCultify", assignees: [riya] }), brands, all), null);
// People loyal to two brands leave those two for what follows.
assert.equal(suggestBrand(brief({ assignees: [riya, dev], manager: { name: "Anjali", brandIds: ["ola"] } }), brands, all), null);
assert.equal(suggestBrand(brief({ assignees: [riya, dev], manager: { name: "Anjali", brandIds: ["ecu"] } }), brands, all)?.brandId, "ecu");

// 3. A manager of exactly one brand.
assert.deepEqual(suggestBrand(brief({ manager: { name: "Anjali", brandIds: ["ecu"] } }), brands, all), {
  brandId: "ecu",
  reason: "its manager, Anjali, manages only eCultify",
});
assert.equal(suggestBrand(brief({ manager: { name: "Anjali", brandIds: ["ecu", "mal"] } }), brands, all), null);

// 4. A team whose recent briefs are almost all for one brand: 8 in 10 is, 7 in 10 is not.
const team = (n: number) => ({ name: "Social", brandIds: [...Array(n).fill("mal"), ...Array(10 - n).fill("ecu")] });
assert.deepEqual(suggestBrand(brief({ teams: [team(8)] }), brands, all), {
  brandId: "mal",
  reason: "8 of the Social team's last 10 briefs are for Malpani Group",
});
assert.equal(suggestBrand(brief({ teams: [team(7)] }), brands, all), null);

// 5. Its maker's recent briefs.
assert.deepEqual(suggestBrand(brief({ creator: { name: "Rahul", brandIds: ["ola", "ola", "ola", "ola", "mal"] } }), brands, all), {
  brandId: "ola",
  reason: "4 of the last 5 briefs Rahul made are for Ola",
});

// Strongest first: the title beats everything below it.
assert.equal(suggestBrand(brief({ title: "eCultify reel", assignees: [riya], manager: { name: "A", brandIds: ["mal"] } }), brands, all)?.brandId, "ecu");

// Only brands the caller may move into, none on hold; a weaker signal does not stand in for a stronger one.
const notMal = new Set(["ecu", "ola"]);
assert.equal(suggestBrand(brief({ title: "Malpani reel", manager: { name: "A", brandIds: ["ecu"] } }), brands, notMal), null);
assert.equal(suggestBrand(brief({ manager: { name: "A", brandIds: ["ecu"] } }), brands, notMal)?.brandId, "ecu");

// No honest signal, no suggestion.
assert.equal(suggestBrand(none, brands, all), null);
assert.equal(suggestBrand(brief({ title: "Quarterly review deck" }), brands, all), null);

console.log("brandSuggest: all checks pass");
