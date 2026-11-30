// Campus connect's points of contact: what a save accepts, how it is cleaned, the messages.
// Run: npx tsx scripts/contacts.check.ts
import assert from "node:assert";
import { cleanContacts, cleanFields, contactsText, parseContacts } from "../convex/lib/hrTrackers";

const json = (list: unknown) => JSON.stringify(list);

// Trimmed, empty parts left out, blank lines dropped, order kept (the first is the main contact).
assert.deepEqual(
  cleanContacts(json([
    { name: "  Veronica Gonsalves ", role: " Placement head ", email: " veronica.g@college.edu ", phone: "" },
    { name: "", role: "", email: "", phone: "" },
    { name: "Priyanka Dubey", phone: "+91 (98674) 20485" },
  ])),
  [
    { name: "Veronica Gonsalves", role: "Placement head", email: "veronica.g@college.edu" },
    { name: "Priyanka Dubey", phone: "+91 (98674) 20485" },
  ]
);
assert.deepEqual(cleanContacts("[]"), []);

// Each problem names the line, counted as on the form.
const fails = (list: unknown, message: RegExp) => assert.throws(() => cleanContacts(json(list)), message);
fails([{ name: "A", email: "a@b.co" }, { role: "Head", email: "x@y.in" }], /^Error: Contact 2: add a name$/);
fails([{ name: "A" }], /Contact 1: add an email or a phone number/);
fails([{ name: "A", email: "not an email" }], /Contact 1: the email does not look right/);
fails([{ name: "A", email: `${"a".repeat(200)}@b.co` }], /Contact 1: the email does not look right/);
fails([{ name: "A", phone: "9867420485 / 9137199450" }], /Contact 1: a phone number can only have/);
fails([{ name: "A", phone: "+-()" }], /Contact 1: a phone number can only have/);
fails([{ name: "A", phone: "9".repeat(31) }], /Contact 1: the phone number is too long/);
fails([{ name: "A".repeat(101), phone: "1" }], /Contact 1: the name is too long/);
fails([{ name: "A", role: "R".repeat(101), phone: "1" }], /Contact 1: the role is too long/);
fails([{ name: 5, phone: "1" }], /Contact 1: name is not valid/);
fails(Array.from({ length: 11 }, (_, i) => ({ name: `P${i}`, phone: "1" })), /10 contacts at most/);
assert.equal(cleanContacts(json(Array.from({ length: 10 }, (_, i) => ({ name: `P${i}`, phone: "1" })))).length, 10);
assert.throws(() => cleanContacts("{not json"), /Points of contact are not valid/);
assert.throws(() => cleanContacts(json({ name: "A" })), /Points of contact are not valid/);

// Through the tracker: stored as JSON text, an empty list stored as nothing, the old boxes kept as they are.
const campus = cleanFields("campus", {
  institute: "St Xavier's",
  contacts: json([{ name: " Veronica ", email: "v@x.edu" }]),
  spoc: "Veronica Gonsalves & Priyanka Dubey - Placement",
  contact: "Veronica: 9867420485 / 9137199450",
});
assert.equal(campus.contacts, json([{ name: "Veronica", email: "v@x.edu" }]));
assert.equal(campus.spoc, "Veronica Gonsalves & Priyanka Dubey - Placement");
assert.equal(cleanFields("campus", { institute: "X", contacts: "[]" }).contacts, undefined);
// An existing row with no contacts field stays valid; saving it again changes nothing.
assert.deepEqual(cleanFields("campus", { institute: "X", spoc: "Old text" }), { institute: "X", spoc: "Old text" });
assert.deepEqual(cleanFields("campus", campus), campus);

// Read back for the list and search, and never throws on bad text.
assert.deepEqual(parseContacts("oops"), []);
assert.match(contactsText(campus.contacts), /Veronica v@x\.edu/);

console.log("contacts check passed");
