// Our own meetings: link codes, the seat token the video server checks, and reading the model's notes.
// Run: npx tsx scripts/meet.check.ts
import assert from "node:assert";
import { createHmac } from "node:crypto";
import { ROOM_CODE, readNotes, roomCode, seatToken, stamp } from "../convex/lib/meet";

async function main() {
  // A code is letters only, in the 3-4-3 shape, whatever the bytes.
  for (const bytes of [new Uint8Array(10), new Uint8Array(10).fill(255), Uint8Array.from([0, 25, 26, 51, 52, 100, 200, 7, 13, 99])]) {
    assert.match(roomCode(bytes), ROOM_CODE);
  }
  assert.equal(roomCode(new Uint8Array(10)), "aaa-aaaa-aaa");

  // The token is a JWT the server's secret verifies, for that room and person only.
  const token = await seatToken({ apiKey: "key1", secret: "s3cret", room: "abc-defg-hij", identity: "u_1", name: "Asha", admin: true, now: 1_800_000_000_000 });
  const [head, body, sig] = token.split(".");
  assert.equal(createHmac("sha256", "s3cret").update(`${head}.${body}`).digest("base64url"), sig);
  assert.notEqual(createHmac("sha256", "other").update(`${head}.${body}`).digest("base64url"), sig);
  const claims = JSON.parse(Buffer.from(body, "base64url").toString());
  assert.deepEqual([claims.iss, claims.sub, claims.name, claims.video.room, claims.video.roomJoin, claims.video.roomAdmin], ["key1", "u_1", "Asha", "abc-defg-hij", true, true]);
  assert.equal(claims.exp - claims.nbf, 6 * 3600 + 10);
  const guest = JSON.parse(Buffer.from((await seatToken({ apiKey: "k", secret: "s", room: "r", identity: "g_1", name: "P", admin: false, now: 0 })).split(".")[1], "base64url").toString());
  assert.equal(guest.video.roomAdmin, undefined);

  assert.equal(stamp(0), "[0:00]");
  assert.equal(stamp(185_000), "[3:05]");

  // Notes: taken leniently. A code fence, missing keys and wrong shapes never throw.
  const n = readNotes('```json\n{"summary":"One line","actionItems":[{"task":" Send the deck ","ownerName":"Ravi"},{"task":""},"x"],"decisions":["Go with blue",{"text":"Launch on 5th","by":"Asha"}],"openQuestions":[1,"Budget?"],"nextMeeting":""}\n```');
  assert.deepEqual(n.summary, ["One line"]);
  assert.deepEqual(n.actionItems, [{ task: "Send the deck", ownerName: "Ravi" }]);
  assert.deepEqual(n.decisions, [{ text: "Go with blue" }, { text: "Launch on 5th", by: "Asha" }]);
  assert.deepEqual(n.openQuestions, ["Budget?"]);
  assert.equal(n.nextMeeting, undefined);
  assert.deepEqual(readNotes("not json at all"), { summary: [], actionItems: [], decisions: [], openQuestions: [] });
  assert.deepEqual(readNotes("[1,2]"), { summary: [], actionItems: [], decisions: [], openQuestions: [] });
  console.log("meet: all checks passed");
}
void main();
