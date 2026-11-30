// Our own meetings: link codes, the seat token the video server checks, and reading the model's notes.
// Run: npx tsx scripts/meet.check.ts
import assert from "node:assert";
import { createHmac } from "node:crypto";
import { ROOM_CODE, nameVoices, readNotes, roomCode, seatToken, stamp } from "../convex/lib/meet";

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
  // Naming the voices: the model says S1 and S2; who they are comes from who was measured speaking when.
  const turns = ["0.4-6.8 Abhinav rai", "7.5-12.0 Divyansh Banjara", "12.6-15.1 Abhinav rai", "15.8-24.0 Divyansh Banjara"].join("\n");
  // The model's times run a few seconds early here, as they do in practice, and it called the second speaker S1.
  const heard = ["[0:00] S2: Posters ka kya update hai?", "[0:05] S1: Main abhi kar raha hoon, ek part bhej deta hoon.", "[0:10] S2: Theek hai.", "[0:13] S1: Deadline 27th hai, time hai. Kal tak update de dunga pakka."].join("\n");
  assert.deepEqual(nameVoices(heard, turns, 60_000).split("\n"), [
    "[1:00] Abhinav rai: Posters ka kya update hai?",
    "[1:05] Divyansh Banjara: Main abhi kar raha hoon, ek part bhej deta hoon.",
    "[1:10] Abhinav rai: Theek hai.",
    "[1:13] Divyansh Banjara: Deadline 27th hai, time hai. Kal tak update de dunga pakka.",
  ]);
  // Nobody measured (an old piece, or a guest on the shared channel): the voices keep a number, never a guessed name.
  assert.equal(nameVoices("[0:02] S1: Hello\n[0:04] S2: Hi", "", 0), "[0:02] Speaker 1: Hello\n[0:04] Speaker 2: Hi");
  // One voice matched and one person left over: the other voice is that person.
  assert.equal(nameVoices("[0:01] S1: Long opening statement about the plan for the month\n[0:30] S2: Ok", "0.5-9.0 Asha Admin\n40.0-41.0 Priya Nair", 0).split("\n")[1], "[0:30] Priya Nair: Ok");
  // A wrapped line stays with its speaker, and an empty answer stays empty.
  assert.equal(nameVoices("[0:01] S1: first part\nsecond part", "0.0-5.0 Asha Admin", 0), "[0:01] Asha Admin: first part second part");
  assert.equal(nameVoices("", turns, 0), "");
  console.log("meet: all checks passed");
}
void main();
