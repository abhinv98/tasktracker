// A CSV of applicants: read whatever its headings are called, keep only the table's own fields.
// Run: npx tsx scripts/applicantCsv.check.ts
import assert from "node:assert";
import { mapColumns, parseCsv, readApplicants, readDate } from "../src/lib/applicantCsv";

const NOW = new Date(2026, 11, 1, 12).getTime();
// Quotes, a comma and a line break inside a cell, a doubled quote, Windows line ends, a BOM, an empty line.
const csv = '﻿Full Name,Email ID,Mobile No,Total Experience,Current CTC (LPA),Expected CTC,Notice Period,Resume Link,City,Applied On\r\n"Rao, Meera",MEERA@Example.com,98200 12345,3 years,6,9,"30 days",https://x.test/cv.pdf,"Mumbai\nWest",25/11/2026\r\n\r\n"Sam ""Sammy"" Dsouza",sam@example.com,,,,,,,,\r\nNo Email,,999,,,,,,,\r\n';
const rows = parseCsv(csv);
assert.equal(rows.length, 4);
assert.deepEqual(rows[1].slice(0, 2), ["Rao, Meera", "MEERA@Example.com"]);
assert.equal(rows[1][8], "Mumbai\nWest");
assert.equal(rows[2][0], 'Sam "Sammy" Dsouza');

const got = readApplicants(rows, NOW);
assert.equal(got.skipped, 1);
assert.deepEqual(got.columns.ignored, ["City"]);
assert.deepEqual(got.applicants[0], { name: "Rao, Meera", email: "meera@example.com", number: "98200 12345", experience: "3 years", currentCtc: "6", expectedCtc: "9", noticePeriod: "30 days", resume: "https://x.test/cv.pdf", appliedOn: new Date(2026, 10, 25, 12).getTime() });
// Only what was there: an empty cell leaves the field out.
assert.deepEqual(got.applicants[1], { name: 'Sam "Sammy" Dsouza', email: "sam@example.com" });

// "ctc" alone is the current CTC and does not steal "expected ctc"; first and last name make a name.
const m = mapColumns(["First Name", "Last Name", "E-mail", "CTC", "Expected CTC", "Phone", "Remarks"]);
assert.deepEqual([m.at.email, m.at.currentCtc, m.at.expectedCtc, m.at.number, m.first, m.last], [2, 3, 4, 5, 0, 1]);
assert.deepEqual(m.ignored, ["Remarks"]);
assert.equal(readApplicants([["First Name", "Last Name", "Email"], ["Asha", "Rao", "a@b.co"]], NOW).applicants[0].name, "Asha Rao");

// Dates: day first, a plain ISO day, nothing for rubbish or the future.
assert.equal(readDate("05-11-2026 14:30", NOW), new Date(2026, 10, 5, 14, 30).getTime());
assert.equal(readDate("2026-11-25", NOW), Date.parse("2026-11-25"));
assert.equal(readDate("soon", NOW), undefined);
assert.equal(readDate("25/11/2031", NOW), undefined);
console.log("applicantCsv: all checks passed");
