// Our own meetings: the parts with no database in them, so scripts/meet.check.ts can run them.

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const utf8 = (s: string) => new TextEncoder().encode(s);

/** A meeting's link code from ten random bytes: "abc-defg-hij", letters only, easy to read out. */
export function roomCode(bytes: Uint8Array): string {
  const letters = [...bytes.slice(0, 10)].map((b) => String.fromCharCode(97 + (b % 26))).join("");
  return `${letters.slice(0, 3)}-${letters.slice(3, 7)}-${letters.slice(7)}`;
}
export const ROOM_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

/**
 * A seat in a room on the video server (LiveKit): a JWT signed with the server's secret.
 * `admin` may end the room and remove people. Good for six hours.
 */
export async function seatToken(o: { apiKey: string; secret: string; room: string; identity: string; name: string; admin: boolean; now: number }) {
  const head = b64url(utf8(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(
    utf8(
      JSON.stringify({
        iss: o.apiKey,
        sub: o.identity,
        name: o.name,
        nbf: Math.floor(o.now / 1000) - 10,
        exp: Math.floor(o.now / 1000) + 6 * 3600,
        video: { room: o.room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, ...(o.admin ? { roomAdmin: true } : {}) },
      })
    )
  );
  const key = await crypto.subtle.importKey("raw", utf8(o.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

/** The server's own pass, for closing a room. Good for a minute. */
export async function serviceToken(o: { apiKey: string; secret: string; room: string; now: number }) {
  const head = b64url(utf8(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(utf8(JSON.stringify({ iss: o.apiKey, nbf: Math.floor(o.now / 1000) - 10, exp: Math.floor(o.now / 1000) + 60, video: { room: o.room, roomCreate: true, roomAdmin: true } })));
  const key = await crypto.subtle.importKey("raw", utf8(o.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${head}.${body}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(`${head}.${body}`))))}`;
}

/** "[m:ss]" from the start of the meeting, the way Echo's transcripts mark a line. */
export const stamp = (ms: number) => `[${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}]`;

/** What the model is asked for one piece of the call's sound. */
export function transcribePrompt(o: { names: string[]; speakers: string; offsetMs: number }) {
  return [
    "Transcribe this piece of a work meeting word for word. People may mix Hindi and English in one sentence: write Hindi words in Latin letters as spoken, do not translate.",
    `One line per turn of speech, in this exact form: [m:ss] Name: what they said. The time is minutes and seconds from the start of the MEETING. This piece begins at ${stamp(o.offsetMs)}, so its first line is at or after that.`,
    o.names.length ? `The people in the meeting: ${o.names.join(", ")}.` : "",
    o.speakers ? `Who the video system heard speaking in this piece, by time within the piece (use it to name the voices):\n${o.speakers}` : "",
    "If you cannot tell who is speaking, write Speaker 1, Speaker 2. Leave out silence and noise. If nothing is said, answer with nothing at all.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const NOTES_PROMPT = [
  "Below is the transcript of a work meeting at a creative agency. Write its notes as JSON with exactly these keys:",
  '"summary": 3 to 6 short plain sentences on what was discussed and agreed.',
  '"actionItems": a list of { "task": what has to be done, "ownerName": who took it (a name from the transcript, or leave the key out), "dueText": when, in the speaker\'s words (leave out if not said) }.',
  '"decisions": a list of { "text": what was decided, "by": who decided (leave out if unclear) }.',
  '"openQuestions": a list of questions that were raised and not answered.',
  '"nextMeeting": one sentence on the next meeting if one was agreed, else leave the key out.',
  "Only what was actually said. No preamble, JSON only.",
].join("\n");

export type Notes = {
  summary: string[];
  actionItems: { task: string; ownerName?: string; dueText?: string }[];
  decisions: { text: string; by?: string }[];
  openQuestions: string[];
  nextMeeting?: string;
};

const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
const list = (x: unknown) => (Array.isArray(x) ? x : []);

/** The model's notes, taken leniently: whatever is missing or misshapen is left out, never thrown on. */
export function readNotes(raw: string): Notes {
  let o: Record<string, unknown> = {};
  try {
    // Models sometimes wrap JSON in a code fence.
    const got: unknown = JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""));
    if (got && typeof got === "object" && !Array.isArray(got)) o = got as Record<string, unknown>;
  } catch {
    // Not JSON: no notes beyond the transcript.
  }
  const obj = (x: unknown) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});
  const summary = (typeof o.summary === "string" ? [o.summary] : list(o.summary)).map((s) => str(s, 600)).filter(Boolean).slice(0, 10);
  const actionItems = list(o.actionItems)
    .map((a) => {
      const owner = str(obj(a).ownerName, 80);
      const due = str(obj(a).dueText, 80);
      return { task: str(obj(a).task, 300), ...(owner ? { ownerName: owner } : {}), ...(due ? { dueText: due } : {}) };
    })
    .filter((a) => a.task)
    .slice(0, 40);
  const decisions = list(o.decisions)
    .map((d) => {
      const by = str(obj(d).by, 80);
      return { text: str(typeof d === "string" ? d : obj(d).text, 400), ...(by ? { by } : {}) };
    })
    .filter((d) => d.text)
    .slice(0, 40);
  const openQuestions = list(o.openQuestions).map((s) => str(s, 400)).filter(Boolean).slice(0, 40);
  const next = str(o.nextMeeting, 300);
  return { summary, actionItems, decisions, openQuestions, ...(next ? { nextMeeting: next } : {}) };
}
