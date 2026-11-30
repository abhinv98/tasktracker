// The assignment bank: IDs never reused, the candidate's email found, the email escaped.
// Run (tsx cannot load @convex-dev/auth/server, so bundled, as recruitSetup.check.ts is):
// npx esbuild scripts/recruitBank.check.ts --bundle --platform=node --format=esm --log-level=error | node --input-type=module -
import assert from "node:assert";
import { assignmentEmail, emailIn, nextBankCode } from "../convex/recruitBank";

assert.equal(nextBankCode([]), "AB-001");
assert.equal(nextBankCode(["AB-001", undefined, "AB-011", "XX-900"]), "AB-012");
assert.equal(nextBankCode(["AB-999"]), "AB-1000");

assert.equal(emailIn("riya@example.com · 98200 12345"), "riya@example.com");
assert.equal(emailIn("98200 12345, Riya.K+jobs@mail.co.in"), "Riya.K+jobs@mail.co.in");
assert.equal(emailIn("98200 12345"), "");

const m = assignmentEmail({ name: "<b>Riya</b>", jobName: "Motion", title: "Reel & cut", text: "Line 1\nLine 2", link: "https://docs.google.com/x?a=1&b=2", due: "2026-12-05" });
assert.equal(m.subject, "Assignment: Reel & cut");
assert.ok(m.html.includes("Hi &lt;b&gt;Riya&lt;/b&gt;,"));
assert.ok(m.html.includes("Line 1<br>Line 2"));
assert.ok(m.html.includes('href="https://docs.google.com/x?a=1&amp;b=2"'));
assert.ok(m.html.includes("5 Dec 2026"));
assert.ok(!assignmentEmail({ name: "A", jobName: "", title: "T", text: "", link: "", due: "2026-01-31" }).html.includes("Assignment link"));

console.log("recruitBank checks pass");
