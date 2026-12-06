// The brand a brief with no brand most likely belongs to, and why, in words. Plain evidence taken strongest
// first; no AI and no network. Nothing when the evidence is thin or points two ways. Used by
// briefs.brandSuggestions. Run: npx tsx scripts/brandSuggest.check.ts

export type BrandRef = { id: string; name: string };

/** A person's or a team's recent work elsewhere: the brand of each recent task or brief that has one, newest first. */
export type Track = { name: string; brandIds: string[] };

export type Evidence = {
  title: string;
  description: string;
  /** The people its tasks are with. */
  assignees: Track[];
  /** Its manager, with the brands they manage. */
  manager: Track | null;
  /** Its teams, with the brands of their recent briefs. */
  teams: Track[];
  /** Whoever made it, with the brands of the briefs they made recently. */
  creator: Track | null;
};

export type Suggestion = { brandId: string; reason: string };

/** Less recent work than this says nothing about a person or a team. */
const MIN_WORK = 3;
/** How many of a person's recent tasks are looked at. */
const TASK_WINDOW = 20;
/** How many of a team's or a maker's recent briefs are looked at. */
const BRIEF_WINDOW = 10;
/** "Almost all" of a team's or a maker's recent briefs. */
const ALMOST_ALL = 0.8;

/** First words too common to stand for a brand on their own. */
const COMMON = new Set(
  "the and for with from about into team brand brands group india indian private limited company corp global international world national new shri hotel hotels foods food cafe restaurant kitchen store stores studio studios media digital solutions services enterprises industries technologies tech labs club clinic hospital school academy realty properties developers fashion home homes health care beauty sports travel motors auto finance capital ventures official dr mr mrs".split(" ")
);

/** Lower case, accents dropped, anything that is not a letter or digit a space. */
const plain = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The ways a brief may name each brand: its full name; a name of several words run together (a hashtag); and its
 *  first word, when that is distinctive and no other brand starts with it. */
function namings(brands: BrandRef[]) {
  const full = brands.map((b) => plain(b.name));
  const first = full.map((f) => f.split(" ")[0]);
  const out: { brandId: string; form: string; shown: string }[] = [];
  brands.forEach((b, i) => {
    if (full[i].length < 3) return;
    out.push({ brandId: b.id, form: full[i], shown: b.name.trim() });
    if (!full[i].includes(" ")) return;
    out.push({ brandId: b.id, form: full[i].replace(/ /g, ""), shown: b.name.trim() });
    const word = first[i];
    if (word.length >= 4 && !COMMON.has(word) && !first.some((f, j) => j !== i && f === word)) {
      out.push({ brandId: b.id, form: word, shown: b.name.trim().split(/\s+/)[0].replace(/[^\p{L}\p{N}]+$/u, "") });
    }
  });
  return out;
}

/** The brands a text names, as whole words, each once. A name inside a longer one that also matched does not count:
 *  "Taj Hotels" names Taj Hotels, not Taj. */
export function brandsNamed(text: string, brands: BrandRef[]): { brandId: string; shown: string }[] {
  const t = ` ${plain(text)} `;
  const hits = namings(brands).filter((n) => t.includes(` ${n.form} `));
  const named = new Map<string, string>();
  for (const h of hits) {
    if (hits.some((o) => o.form !== h.form && ` ${o.form} `.includes(` ${h.form} `))) continue;
    if (!named.has(h.brandId)) named.set(h.brandId, h.shown);
  }
  return [...named].map(([brandId, shown]) => ({ brandId, shown }));
}

/** The brand most of this work is for, when there is enough of it and that brand has at least `share` of it. */
function mostly(brandIds: string[], share: number) {
  if (brandIds.length < MIN_WORK) return null;
  const counts = new Map<string, number>();
  for (const id of brandIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  const [id, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return n / brandIds.length >= share ? { id, n, of: brandIds.length } : null;
}

/** "Riya", "Riya and Om", "Riya, Om and 2 others". */
function people(names: string[]) {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} other${names.length > 3 ? "s" : ""}`;
}

/**
 * Signals, strongest first: a brand named in the title, else the description; the people its tasks are with work
 * only on one brand; its manager manages exactly one brand; its teams' recent briefs are almost all for one brand;
 * the briefs its maker made recently are almost all for one brand. The first signal that points at one brand
 * decides. One that points at several (two brands in the title, say) leaves only those for the signals after it.
 * The brand decided must be in `allowed` (brands the caller may move into, none on hold), else there is no
 * suggestion: a weaker signal does not get to overrule a stronger one.
 */
export function suggestBrand(e: Evidence, brands: BrandRef[], allowed: ReadonlySet<string>): Suggestion | null {
  const nameOf = new Map(brands.map((b) => [b.id, b.name.trim()]));
  let within: Set<string> | null = null;
  const fits = (id: string) => !within || within.has(id);
  /** One brand among these decides; several narrow what later signals may pick. */
  const settle = (ids: string[]) => {
    const set = new Set(ids.filter(fits));
    if (set.size > 1) within = set;
    return set.size === 1 ? [...set][0] : null;
  };
  const pick = (id: string, reason: string) => (allowed.has(id) ? { brandId: id, reason } : null);

  for (const where of ["title", "description"] as const) {
    const named = brandsNamed(e[where], brands);
    const id = settle(named.map((n) => n.brandId));
    if (id) return pick(id, `'${named.find((n) => n.brandId === id)!.shown}' is in the ${where}`);
    if (named.length > 0) break;
  }

  const loyal = e.assignees.flatMap((a) => {
    const m = mostly(a.brandIds.slice(0, TASK_WINDOW), 1);
    return m && fits(m.id) ? [{ who: a.name, id: m.id }] : [];
  });
  const byPeople = settle(loyal.map((l) => l.id));
  if (byPeople) {
    const who = loyal.filter((l) => l.id === byPeople).map((l) => l.who);
    return pick(byPeople, `its tasks are with ${people(who)}, who ${who.length > 1 ? "work" : "works"} only on ${nameOf.get(byPeople)}`);
  }

  const managed = e.manager?.brandIds ?? [];
  if (e.manager && managed.length === 1 && fits(managed[0])) {
    return pick(managed[0], `its manager, ${e.manager.name}, manages only ${nameOf.get(managed[0])}`);
  }

  const tied = e.teams.flatMap((t) => {
    const m = mostly(t.brandIds.slice(0, BRIEF_WINDOW), ALMOST_ALL);
    return m && fits(m.id) ? [{ team: t.name, ...m }] : [];
  });
  const byTeam = settle(tied.map((t) => t.id));
  if (byTeam) {
    const t = tied.find((x) => x.id === byTeam)!;
    return pick(byTeam, `${t.n} of the ${t.team} team's last ${t.of} briefs are for ${nameOf.get(byTeam)}`);
  }

  const made = e.creator ? mostly(e.creator.brandIds.slice(0, BRIEF_WINDOW), ALMOST_ALL) : null;
  if (e.creator && made && fits(made.id)) {
    return pick(made.id, `${made.n} of the last ${made.of} briefs ${e.creator.name} made are for ${nameOf.get(made.id)}`);
  }
  return null;
}
