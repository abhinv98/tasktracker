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

/** What the model is asked for one piece of the call's sound. It tells the voices apart; who each voice is, nameVoices works out. */
export function transcribePrompt(o: { names: string[] }) {
  return [
    "Transcribe this recording of a work meeting word for word. People may mix Hindi and English in one sentence: write Hindi words in Latin letters as spoken, do not translate.",
    "One line per turn of speech, in this exact form: [m:ss] S1: what they said. The time is minutes and seconds from the start of THIS recording.",
    "Tell the voices apart and call them S1, S2, S3 and so on, the same label for the same voice all the way through. Never write a person's name as the label.",
    o.names.length ? `For spelling names when they are said aloud, the people in the meeting are: ${o.names.join(", ")}.` : "",
    "Leave out silence and noise. If nothing is said, answer with nothing at all.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

type Turn = { start: number; end: number; name: string };

/**
 * Puts names on a transcript's voices. The model only says "S1, S2"; the recorder measured, microphone by
 * microphone, who was actually speaking when (`turns`: "3.2-7.9 Asha Admin" a line, seconds into the piece).
 * Each label goes to the person whose speaking time its lines overlap most, taken over the whole piece, so a
 * few lines timed a little off cannot swap two people. A voice that matches nobody stays "Speaker N".
 * Times come out counted from the start of the meeting.
 */
export function nameVoices(raw: string, turns: string, offsetMs: number): string {
  const spoken: Turn[] = turns
    .split("\n")
    .map((l) => /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?) (.+)$/.exec(l.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ start: Number(m[1]), end: Number(m[2]), name: m[3] }));
  const lines: { at: number; label: string; text: string }[] = [];
  for (const l of raw.split("\n")) {
    const m = /^\[(\d+):(\d\d)\]\s*([^:]{1,40}):\s*(.*)$/.exec(l.trim());
    if (m) lines.push({ at: Number(m[1]) * 60 + Number(m[2]), label: m[3].trim(), text: m[4].trim() });
    // A line the model wrapped belongs to the one before it.
    else if (l.trim() && lines.length) lines[lines.length - 1].text += ` ${l.trim()}`;
  }
  const labels = [...new Set(lines.map((l) => l.label))];
  const names = [...new Set(spoken.map((t) => t.name))];
  // How long each voice's lines overlap each person's speaking, with a little slack either side for the model's timing.
  const score = new Map<string, Map<string, number>>();
  lines.forEach((l, i) => {
    const length = Math.min(25, Math.max(1.5, l.text.split(/\s+/).length * 0.45));
    const from = l.at - 2;
    const to = Math.min(l.at + length, lines[i + 1]?.at ?? Infinity) + 2;
    for (const t of spoken) {
      const both = Math.min(to, t.end) - Math.max(from, t.start);
      if (both <= 0) continue;
      const row = score.get(l.label) ?? new Map<string, number>();
      row.set(t.name, (row.get(t.name) ?? 0) + both);
      score.set(l.label, row);
    }
  });
  // The best pairs first: each voice gets one person and each person one voice.
  const pairs = labels.flatMap((label) => names.map((name) => ({ label, name, s: score.get(label)?.get(name) ?? 0 }))).filter((p) => p.s > 0).sort((a, b) => b.s - a.s);
  const who = new Map<string, string>();
  const taken = new Set<string>();
  for (const p of pairs) {
    if (who.has(p.label) || taken.has(p.name)) continue;
    who.set(p.label, p.name);
    taken.add(p.name);
  }
  // With two people and two voices, a voice nobody claimed can only be the other person.
  const loose = labels.filter((l) => !who.has(l));
  const free = names.filter((n) => !taken.has(n));
  if (loose.length === 1 && free.length === 1) who.set(loose[0], free[0]);
  return lines
    .filter((l) => l.text)
    .map((l) => `${stamp(offsetMs + l.at * 1000)} ${who.get(l.label) ?? `Speaker ${/\d+/.exec(l.label)?.[0] ?? labels.indexOf(l.label) + 1}`}: ${l.text}`)
    .join("\n");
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
