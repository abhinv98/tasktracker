"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { LiveKitRoom, PreJoin } from "@livekit/components-react";
import "@livekit/components-styles";
import "../meet.css";
import { AudioLines, DoorOpen, Download, ExternalLink, ShieldCheck } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Room, type Info } from "@/components/meet/Room";

/**
 * A meeting on our own video server. Staff walk in; anyone else gives a name
 * and waits in the lobby until someone on the team lets them in. This page is
 * the way in and the way out: checking camera and mic, the lobby, and what is
 * shown once the meeting is over. The call itself is components/meet/Room.
 */

type Choices = { videoEnabled: boolean; audioEnabled: boolean };
const KEY = (code: string) => `meet-key-${code}`;
const when = (ms: number) => new Date(ms).toLocaleString("en-IN", { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const BUTTON = "inline-flex h-11 items-center justify-center gap-2 rounded-[10px] px-5 text-[14px] font-semibold transition-colors disabled:opacity-50";

export default function MeetPage() {
  const { code } = useParams<{ code: string }>();
  // A guest's own key, kept for this tab so a refresh does not send them back to the lobby.
  const [key, setKey] = useState<string | undefined>(undefined);
  useEffect(() => {
    const saved = sessionStorage.getItem(KEY(code));
    // Read once the page is in the browser: the server has no session storage to read.
    if (saved) queueMicrotask(() => setKey(saved));
  }, [code]);
  const info = useQuery(api.meet.room, { code, key });
  const knock = useAction(api.meet.knock);
  const seat = useAction(api.meet.seat);
  const setRecording = useMutation(api.meet.setRecording);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [conn, setConn] = useState<{ url: string; token: string } | null>(null);
  const [left, setLeft] = useState(false);
  const [problem, setProblem] = useState("");
  const asking = useRef(false);

  const echo = info?.echo === true;
  const takeSeat = useCallback(
    async (k: string | undefined, first: boolean) => {
      if (asking.current) return;
      asking.current = true;
      try {
        const got = await seat({ code, key: k });
        if (!got) return setProblem("You could not be let in. Ask the host to try again.");
        setConn(got);
        setLeft(false);
        // Echo starts with the meeting; the host can turn it off in the call.
        if (first && echo) await setRecording({ code, on: true });
      } catch (e) {
        setProblem(e instanceof Error ? e.message.replace(/^.*Uncaught Error: /, "").split("\n")[0] : "Could not join. Try again.");
      } finally {
        asking.current = false;
      }
    },
    [code, seat, setRecording, echo]
  );

  // Let in from the lobby: take the seat without another click.
  const admitted = !!choices && !conn && !left && !info?.me && info?.knock === "admitted";
  useEffect(() => {
    if (admitted) void takeSeat(key, false);
  }, [admitted, key, takeSeat]);

  if (info === undefined) return <Plain>Loading...</Plain>;
  if (info === null) return <Plain title="No such meeting">Check the link, or ask whoever invited you for a new one.</Plain>;

  if (info.status === "ended" && info.after && key) {
    return (
      <Shell>
        <div className="mx-auto w-full max-w-4xl self-start pt-6">
          <About info={info} />
          <p className="mt-5 text-[15px] text-[var(--m-text-2)]">The meeting has ended. Thank you for joining.</p>
          <GuestAfter code={code} guestKey={key} info={info} after={info.after} />
        </div>
      </Shell>
    );
  }

  if (info.status === "ended" || info.status === "cancelled") {
    return (
      <Shell>
        <div className="mx-auto w-full max-w-md">
          <About info={info} />
          <p className="mt-6 text-[15px] text-[var(--m-text)]">{info.status === "cancelled" ? "This meeting was cancelled." : "This meeting has ended."}</p>
          {info.me && info.status === "ended" ? <NotesState code={code} info={info} /> : <p className="mt-2 text-[14px] text-[var(--m-text-2)]">You can close this page.</p>}
        </div>
      </Shell>
    );
  }

  if (conn && choices) {
    return (
      <LiveKitRoom
        serverUrl={conn.url}
        token={conn.token}
        connect
        video={choices.videoEnabled}
        audio={choices.audioEnabled}
        data-lk-theme="default"
        className="meet"
        onDisconnected={() => {
          setConn(null);
          setLeft(true);
        }}
      >
        <Room code={code} info={info} />
      </LiveKitRoom>
    );
  }

  // Asked to come in, and waiting for the team.
  if (choices && !info.me && key && info.knock !== "admitted") {
    return (
      <Shell>
        <div className="mx-auto grid w-full max-w-4xl items-center gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <SelfView on={choices.videoEnabled} />
          <div role="status" aria-live="polite">
            <About info={info} />
            {info.knock === "denied" ? (
              <>
                <p className="mt-7 text-[18px] font-semibold">You were not let in this time</p>
                <p className="mt-2 text-[14px] leading-6 text-[var(--m-text-2)]">If that is a mistake, message {info.host} and open the link again.</p>
              </>
            ) : (
              <>
                <p className="mt-7 flex items-center gap-3 text-[18px] font-semibold">
                  <span className="relative grid h-3 w-3 place-items-center">
                    <span className="absolute h-3 w-3 animate-ping rounded-full bg-[var(--m-accent)] opacity-60" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[var(--m-accent)]" />
                  </span>
                  {info.host} knows you are here
                </p>
                <p className="mt-2 text-[14px] leading-6 text-[var(--m-text-2)]">You will join by yourself the moment you are let in. Keep this page open.</p>
                <ul className="mt-6 flex flex-col gap-3 border-t border-[var(--m-line)] pt-5 text-[13px] leading-5 text-[var(--m-text-2)]">
                  <li className="flex gap-3">
                    <DoorOpen size={16} className="mt-0.5 shrink-0 text-[var(--m-text-3)]" aria-hidden />
                    <span>
                      Waiting <Waited /> so far. Nobody in the meeting can see or hear you yet.
                    </span>
                  </li>
                  <li className="flex gap-3">
                    <AudioLines size={16} className="mt-0.5 shrink-0 text-[var(--m-text-3)]" aria-hidden />
                    The meeting may be recorded so that notes can be written. A notice shows in the call when it is.
                  </li>
                </ul>
              </>
            )}
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="mx-auto grid w-full max-w-4xl items-start gap-8 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Staff are known by their account, so the name box is for guests only. */}
        <div className={`order-2 md:order-1 ${info.me ? "[&_input[name=username]]:hidden" : ""}`} data-lk-theme="default">
          <PreJoin
            defaults={{ username: "", videoEnabled: true, audioEnabled: true }}
            joinLabel={info.me ? "Join now" : info.lobby ? "Ask to join" : "Join now"}
            userLabel="Your name"
            persistUserChoices={false}
            onValidate={(v) => !!info.me || !!v.username.trim()}
            onSubmit={async (v) => {
              setProblem("");
              setChoices({ videoEnabled: v.videoEnabled, audioEnabled: v.audioEnabled });
              if (info.me) return void takeSeat(undefined, info.me.runs && info.status === "planned");
              // A guest who was already let in (a refresh, a rejoin) goes straight back.
              if (key && info.knock === "admitted") return void takeSeat(key, false);
              const got = await knock({ code, name: v.username });
              if ("problem" in got) {
                setChoices(null);
                return setProblem(got.problem);
              }
              sessionStorage.setItem(KEY(code), got.key);
              setKey(got.key);
            }}
          />
        </div>
        <div className="order-1 md:order-2 md:pt-2">
          <About info={info} />
          {left && <p className="mt-5 text-[14px] text-[var(--m-text-2)]">You left the meeting. You can join again.</p>}
          {problem && (
            <p role="alert" className="mt-5 rounded-[10px] bg-[var(--m-danger-soft)] px-3.5 py-2.5 text-[14px] text-[#ffb4a8]">
              {problem}
            </p>
          )}
          <ul className="mt-6 flex flex-col gap-3 border-t border-[var(--m-line)] pt-5 text-[13px] leading-5 text-[var(--m-text-2)]">
            <li className="flex gap-3">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-[var(--m-text-3)]" aria-hidden />
              {info.me ? (info.lobby ? "You walk straight in. Guests wait until someone on the team lets them in." : "The lobby is off: anyone with the link walks straight in.") : info.lobby ? `Check your camera and mic, then ask to join. ${info.host} lets you in.` : "Check your camera and mic, then join."}
            </li>
            <li className="flex gap-3">
              <AudioLines size={16} className="mt-0.5 shrink-0 text-[var(--m-text-3)]" aria-hidden />
              {!info.me ? "The meeting may be recorded so that notes can be written. A notice shows in the call when it is." : info.echo ? "Echo takes notes of this meeting unless you turn it off in the call." : "Echo is not set up here yet, so nothing is recorded. Action points you type in the call are still saved."}
            </li>
          </ul>
        </div>
      </div>
    </Shell>
  );
}

/** The frame every screen outside the call sits in. */
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="meet flex min-h-dvh flex-col">
      <p className="px-5 py-4 text-[14px] font-semibold tracking-[-0.01em] text-[var(--m-text)] sm:px-8">
        Ecultify <span className="font-normal text-[var(--m-text-3)]">Meet</span>
      </p>
      <div className="flex flex-1 items-center px-5 pb-12 pt-2 sm:px-8">{children}</div>
    </div>
  );
}

function Plain({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <Shell>
      <div className="mx-auto text-center">
        {title && <h1 className="mb-2 text-[22px] font-semibold">{title}</h1>}
        <p className="text-[14px] text-[var(--m-text-2)]">{children}</p>
      </div>
    </Shell>
  );
}

/** What meeting this is: its brand, title, time and host. The same block on every screen, so nobody wonders where they are. */
function About({ info }: { info: Info }) {
  return (
    <div>
      {info.brand && (
        <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-[var(--m-line)] bg-[var(--m-surface)] py-1 pl-2 pr-3 text-[13px] text-[var(--m-text)]">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: info.brand.color || "var(--m-accent)" }} />
          {info.brand.name}
        </p>
      )}
      <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] sm:text-[32px]">{info.title}</h1>
      <p className="mt-2 text-[14px] text-[var(--m-text-2)]">
        {when(info.startsAt)} · {info.minutes} minutes · hosted by {info.host}
      </p>
    </div>
  );
}

/** How long the guest has been waiting. */
function Waited() {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setS((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="tabular-nums text-[var(--m-text)]">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}

/** The guest's own camera while they wait, so they can settle before they are seen. */
function SelfView({ on }: { on: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    let gone = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: true })
      .then((s) => {
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setFailed(true));
    return () => {
      gone = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on]);
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-[var(--m-raised)]">
      {on && !failed ? (
        <video ref={video} autoPlay muted playsInline className="h-full w-full -scale-x-100 object-cover" />
      ) : (
        <p className="grid h-full place-items-center px-6 text-center text-[14px] text-[var(--m-text-3)]">{failed ? "Your camera could not be shown." : "Your camera is off."}</p>
      )}
      <span className="absolute bottom-3 left-3 rounded-lg bg-[rgba(18,17,16,0.72)] px-2 py-1 text-[12px] text-[var(--m-text)]">Only you can see this</span>
    </div>
  );
}

/**
 * After the meeting, for a guest: the two things they might want, side by side. If they are from
 * the brand, its client portal (or a way to ask for a login). And, where the host shared them, the notes.
 */
function GuestAfter({ code, guestKey, info, after }: { code: string; guestKey: string; info: Info; after: NonNullable<Info["after"]> }) {
  const notes = useQuery(api.meet.guestNotes, after.notes === "ready" ? { code, key: guestKey } : "skip");
  const askPortal = useMutation(api.meet.askPortal);
  const [email, setEmail] = useState("");
  const [asked, setAsked] = useState(after.asked);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const HEAD = "text-[18px] font-semibold tracking-[-0.01em]";
  const TEXT = "mt-2 text-[14px] leading-6 text-[var(--m-text-2)]";

  return (
    <div className={`mt-8 grid gap-x-12 gap-y-10 border-t border-[var(--m-line)] pt-8 ${info.brand ? "md:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]" : ""}`}>
      {info.brand && (
        <section aria-labelledby="after-portal">
          <h2 id="after-portal" className={HEAD}>
            From {info.brand.name}?
          </h2>
          <p className={TEXT}>Your team&apos;s portal shows what the agency is working on for you, what is waiting for your approval, and lets you send new requests.</p>
          {after.portal && (
            <a href={after.portal} target="_blank" rel="noopener noreferrer" className={`${BUTTON} mt-5 bg-[var(--m-accent)] text-[var(--m-accent-ink)] hover:brightness-110`}>
              Open the {info.brand.name} portal
              <ExternalLink size={15} aria-hidden />
            </a>
          )}
          {asked ? (
            <p role="status" className="mt-6 text-[14px] leading-6 text-[var(--m-text)]">
              Asked. {info.host} will set up your login and send it to you.
            </p>
          ) : (
            <form
              className="mt-6"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setProblem("");
                const got = await askPortal({ code, key: guestKey, email }).catch(() => ({ ok: false, problem: "That did not go through. Try again." }));
                setBusy(false);
                if (got.ok) setAsked(true);
                else setProblem(got.problem ?? "That did not go through. Try again.");
              }}
            >
              <label htmlFor="after-email" className="block text-[13px] font-medium text-[var(--m-text)]">
                No login yet? Ask for one
              </label>
              <div className="mt-2 flex gap-2">
                <input id="after-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Your work email" maxLength={200} className="h-11 min-w-0 flex-1 rounded-[10px] border border-[var(--m-line)] bg-[var(--m-surface)] px-3.5 text-[15px] placeholder:text-[var(--m-text-3)]" />
                <button type="submit" disabled={busy || !email.trim()} className={`${BUTTON} bg-[var(--m-raised)] text-[var(--m-text)] hover:bg-[var(--m-hover)]`}>
                  Ask
                </button>
              </div>
              {problem && (
                <p role="alert" className="mt-2 text-[13px] text-[#ffb4a8]">
                  {problem}
                </p>
              )}
            </form>
          )}
        </section>
      )}

      <section aria-labelledby="after-notes" aria-live="polite">
        <h2 id="after-notes" className={HEAD}>
          The meeting&apos;s notes
        </h2>
        {after.notes === "writing" ? (
          <p className={TEXT}>The notes are being written. Keep this page open and they will show here in a minute or two.</p>
        ) : after.notes !== "ready" || notes === null ? (
          <p className={TEXT}>No notes were shared for this meeting. If you need them, ask {info.host}.</p>
        ) : notes === undefined ? (
          <p className={TEXT}>Loading...</p>
        ) : (
          <div className="mt-3 flex flex-col gap-6 text-[14px] leading-6">
            {notes.summary.length > 0 && (
              <ul className="flex flex-col gap-1.5 text-[var(--m-text)]">
                {notes.summary.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
            {notes.actionItems.length > 0 && (
              <div>
                <h3 className="mb-2 text-[13px] font-semibold text-[var(--m-text-2)]">Action points</h3>
                <ul className="flex flex-col gap-2">
                  {notes.actionItems.map((a, i) => (
                    <li key={i} className="rounded-[10px] bg-[var(--m-surface)] px-3.5 py-2.5">
                      <span className="block text-[var(--m-text)]">{a.task}</span>
                      {(a.owner || a.due) && <span className="block text-[13px] text-[var(--m-text-2)]">{[a.owner, a.due].filter(Boolean).join(" · ")}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {notes.decisions.length > 0 && (
              <div>
                <h3 className="mb-2 text-[13px] font-semibold text-[var(--m-text-2)]">Decided</h3>
                <ul className="flex list-disc flex-col gap-1 pl-5 text-[var(--m-text)]">
                  {notes.decisions.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            )}
            {notes.transcript.trim() ? (
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h3 className="text-[13px] font-semibold text-[var(--m-text-2)]">Transcript</h3>
                  <button
                    type="button"
                    onClick={() => {
                      const url = URL.createObjectURL(new Blob([`${notes.title}\n\n${notes.transcript}\n`], { type: "text/plain;charset=utf-8" }));
                      Object.assign(document.createElement("a"), { href: url, download: `${notes.title.replace(/[^\w\- ]+/g, "").trim() || "meeting"} transcript.txt` }).click();
                      URL.revokeObjectURL(url);
                    }}
                    className="inline-flex h-9 items-center gap-2 rounded-full bg-[var(--m-raised)] px-3.5 text-[13px] font-medium text-[var(--m-text)] hover:bg-[var(--m-hover)]"
                  >
                    <Download size={14} aria-hidden />
                    Download
                  </button>
                </div>
                <div className="max-h-[46vh] overflow-y-auto whitespace-pre-wrap rounded-[10px] bg-[var(--m-surface)] px-3.5 py-3 text-[13px] leading-6 text-[var(--m-text-2)]">{notes.transcript}</div>
              </div>
            ) : (
              notes.summary.length === 0 && notes.actionItems.length === 0 && <p className="text-[var(--m-text-2)]">Nothing was recorded in this meeting.</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** After the meeting, for the team: where the notes are. */
function NotesState({ code, info }: { code: string; info: Info }) {
  const retry = useMutation(api.meet.retryNotes);
  const open = info.echoMeetingId && (
    <Link href={`/meetings?id=${info.echoMeetingId}`} className={`${BUTTON} bg-[var(--m-accent)] text-[var(--m-accent-ink)] hover:brightness-110`}>
      Open the notes
    </Link>
  );
  if (info.notes === "ready") return <div className="mt-6">{open}</div>;
  if (info.notes === "writing") return <p className="mt-2 text-[14px] leading-6 text-[var(--m-text-2)]">Echo is writing the notes. They will be under Meetings in a minute or two.</p>;
  if (info.notes === "failed") {
    return (
      <>
        <p className="mt-3 rounded-[10px] bg-[var(--m-danger-soft)] px-3.5 py-2.5 text-[14px] leading-5 text-[#ffb4a8]">The transcript was not written. {info.notesError}</p>
        <div className="mt-5 flex flex-wrap gap-3">
          {open}
          {info.me?.runs && (
            <button type="button" onClick={() => void retry({ code })} className={`${BUTTON} bg-[var(--m-raised)] text-[var(--m-text)] hover:bg-[var(--m-hover)]`}>
              Try again
            </button>
          )}
        </div>
      </>
    );
  }
  return <p className="mt-2 text-[14px] leading-6 text-[var(--m-text-2)]">Echo was off and nobody typed action points, so there are no notes for this meeting.</p>;
}
