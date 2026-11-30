"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useRef, useState } from "react";
import {
  CarouselLayout,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  ParticipantTile,
  RoomAudioRenderer,
  isTrackReference,
  useAudioPlayback,
  useChat,
  useLocalParticipant,
  useMediaDeviceSelect,
  useParticipants,
  useRoomContext,
  useTracks,
} from "@livekit/components-react";
import { RoomEvent, Track, type Participant } from "livekit-client";
import { AudioLines, Check, Link2, ListChecks, LogOut, MessageSquare, Settings2, Mic, MicOff, MonitorUp, PhoneOff, Send, Trash2, Users, Video, VideoOff, Volume2, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * The call. Three zones that never move: what meeting this is across the top,
 * the people in the middle, the controls along the bottom. One panel on the
 * side holds everything else, a tab at a time: who is here and who is waiting,
 * the chat, and the action points the team types as they are agreed.
 */

export type Info = NonNullable<FunctionReturnType<typeof api.meet.room>>;
type Tab = "people" | "chat" | "points";

const PILL = "inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium transition-colors";
const QUIET = `${PILL} bg-[var(--m-raised)] text-[var(--m-text)] hover:bg-[var(--m-hover)]`;

export function Room({ code, info }: { code: string; info: Info }) {
  const room = useRoomContext();
  const { localParticipant, isMicrophoneEnabled: mic, isCameraEnabled: cam, isScreenShareEnabled: sharing } = useLocalParticipant();
  const people = useParticipants();
  const chat = useChat();
  const answer = useMutation(api.meet.answer);
  const end = useMutation(api.meet.end);
  const [tab, setTab] = useState<Tab | null>(null);
  // How many chat messages there were when the chat was last looked at.
  const [read, setRead] = useState(0);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  // Whether guests may read the notes afterwards: the host says, at the moment of ending.
  const [share, setShare] = useState(true);
  const [devices, setDevices] = useState(false);
  const flush = useRef<(() => Promise<void>) | null>(null);
  const staff = !!info.me;
  const unread = tab === "chat" ? 0 : Math.max(0, chat.chatMessages.length - read);

  const show = (next: Tab | null) => {
    if (tab === "chat" || next === "chat") setRead(chat.chatMessages.length);
    setTab(next === tab ? null : next);
  };

  // A browser may refuse to play sound until the page is clicked. Then nobody is heard, so say so and offer the click.
  const sound = useAudioPlayback(room);

  async function endForAll() {
    setEnding(true);
    // The last few minutes of sound go up before the meeting closes.
    await flush.current?.().catch(() => {});
    await end({ code, shareNotes: info.echo && share }).catch(() => setEnding(false));
  }

  return (
    <div className="flex h-dvh flex-col">
      <RoomAudioRenderer />
      {info.me?.runs && info.recording && <EchoRecorder code={code} flush={flush} />}
      <Header code={code} info={info} />

      <div className="relative flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          <Stage />
          {!sound.canPlayAudio && (
            <div role="alert" className="absolute inset-x-0 bottom-4 z-10 flex justify-center px-3">
              <button type="button" onClick={() => void sound.startAudio()} className="inline-flex h-12 items-center gap-2 rounded-full bg-[var(--m-accent)] px-5 text-[14px] font-semibold text-[var(--m-accent-ink)] shadow-[0_8px_24px_rgba(0,0,0,0.45)] hover:brightness-110">
                <Volume2 size={18} aria-hidden />
                Your browser muted the meeting. Click to hear everyone.
              </button>
            </div>
          )}
          {/* Someone at the door is answered from wherever you are looking. */}
          {staff && info.waiting.length > 0 && (
            <ul className="absolute left-1/2 top-3 z-10 flex w-[min(94%,420px)] -translate-x-1/2 flex-col gap-2" aria-live="polite">
              {info.waiting.slice(0, 3).map((k) => (
                <li key={k._id} className="flex items-center gap-2 rounded-xl border border-[var(--m-line)] bg-[var(--m-surface)] py-2 pl-4 pr-2 shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                  <span className="min-w-0 flex-1 truncate text-[14px]">
                    <span className="font-semibold">{k.name}</span> <span className="text-[var(--m-text-2)]">is waiting</span>
                  </span>
                  <button type="button" onClick={() => void answer({ knockId: k._id as Id<"meetKnocks">, admit: false })} className={`${PILL} h-8 text-[var(--m-text-2)] hover:bg-[var(--m-hover)] hover:text-[var(--m-text)]`}>
                    Turn away
                  </button>
                  <button type="button" onClick={() => void answer({ knockId: k._id as Id<"meetKnocks">, admit: true })} className={`${PILL} h-8 bg-[var(--m-ok)] font-semibold text-[var(--m-ok-ink)] hover:brightness-110`}>
                    Let in
                  </button>
                </li>
              ))}
              {info.waiting.length > 3 && (
                <li>
                  <button type="button" onClick={() => show("people")} className="w-full text-center text-[12px] text-[var(--m-text-2)] underline-offset-2 hover:underline">
                    and {info.waiting.length - 3} more waiting
                  </button>
                </li>
              )}
            </ul>
          )}
        </main>

        {tab && (
          <aside className="absolute inset-0 z-20 flex flex-col border-l border-[var(--m-line)] bg-[var(--m-surface)] md:static md:w-[360px] md:shrink-0" aria-label="Meeting panel">
            <div className="flex items-center gap-1 border-b border-[var(--m-line)] px-2 py-2" role="tablist">
              {(["people", "chat", ...(staff ? (["points"] as const) : [])] as Tab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => (t === tab ? undefined : show(t))}
                  className={`h-9 rounded-lg px-3 text-[13px] font-medium ${tab === t ? "bg-[var(--m-raised)] text-[var(--m-text)]" : "text-[var(--m-text-2)] hover:text-[var(--m-text)]"}`}
                >
                  {t === "people" ? `People · ${people.length}` : t === "chat" ? "Chat" : "Action points"}
                </button>
              ))}
              <button type="button" aria-label="Close panel" onClick={() => show(null)} className="ml-auto grid h-9 w-9 place-items-center rounded-lg text-[var(--m-text-2)] hover:bg-[var(--m-raised)] hover:text-[var(--m-text)]">
                <X size={16} />
              </button>
            </div>
            {tab === "people" && <People info={info} people={people} />}
            {tab === "chat" && <Chat chat={chat} me={localParticipant.identity} />}
            {tab === "points" && <Points code={code} people={people} />}
          </aside>
        )}
      </div>

      <footer className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-[var(--m-line)] bg-[var(--m-surface)] px-3 py-2.5">
        <div className="hidden min-w-0 items-center gap-4 md:flex">
          <Clock startsAt={info.startedAt ?? info.startsAt} />
          {/* Our own word that the screen is being shared, with the way to stop it: the browser's strip takes the
              browser's theme and can be very hard to read. */}
          {sharing && (
            <div role="status" className="flex min-w-0 items-center gap-2 rounded-full bg-[var(--m-accent)] py-1 pl-3.5 pr-1 text-[var(--m-accent-ink)]">
              <span className="truncate text-[13px] font-semibold">You are sharing your screen</span>
              <button type="button" onClick={() => void localParticipant.setScreenShareEnabled(false)} className="h-8 shrink-0 rounded-full bg-[var(--m-accent-ink)] px-3.5 text-[13px] font-semibold text-[var(--m-text)] hover:bg-black">
                Stop sharing
              </button>
            </div>
          )}
        </div>
        <div className="col-start-2 flex items-center gap-2">
          <Key label={mic ? "Mute" : "Unmute"} off={!mic} onClick={() => void localParticipant.setMicrophoneEnabled(!mic)}>
            {mic ? <Mic size={19} /> : <MicOff size={19} />}
          </Key>
          <Key label={cam ? "Stop camera" : "Start camera"} off={!cam} onClick={() => void localParticipant.setCameraEnabled(!cam)}>
            {cam ? <Video size={19} /> : <VideoOff size={19} />}
          </Key>
          {typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia && (
            <Key label={sharing ? "Stop sharing" : "Share screen"} on={sharing} className="hidden sm:grid" onClick={() => void localParticipant.setScreenShareEnabled(!sharing, { selfBrowserSurface: "exclude", surfaceSwitching: "include" }).catch(() => {})}>
              <MonitorUp size={19} />
            </Key>
          )}
          <span className="mx-1 hidden h-7 w-px bg-[var(--m-line)] sm:block" />
          <div className="relative">
            {confirmEnd && (
              <div role="dialog" aria-label="End the meeting" className="absolute bottom-full left-1/2 z-30 mb-3 w-72 -translate-x-1/2 rounded-xl border border-[var(--m-line)] bg-[var(--m-raised)] p-3 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
                <p className="text-[13px] text-[var(--m-text)]">End the meeting for everyone?{info.echo ? " Echo then writes the notes." : ""}</p>
                {info.echo && (
                  <label className="mt-3 flex cursor-pointer items-start gap-2 text-[12px] leading-4 text-[var(--m-text-2)]">
                    <input type="checkbox" className="mt-0.5" checked={share} onChange={(e) => setShare(e.target.checked)} />
                    <span>Guests can read the transcript and what was agreed afterwards. Untick if something private was said. Action points the team typed are never shown to them.</span>
                  </label>
                )}
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => setConfirmEnd(false)} className={`${PILL} h-8 text-[var(--m-text-2)] hover:bg-[var(--m-hover)]`}>
                    Not yet
                  </button>
                  <button type="button" disabled={ending} onClick={() => void endForAll()} className={`${PILL} h-8 bg-[var(--m-danger)] font-semibold text-white hover:brightness-110 disabled:opacity-60`}>
                    {ending ? "Ending..." : "End for all"}
                  </button>
                </div>
              </div>
            )}
            {info.me?.runs ? (
              <div className="flex overflow-hidden rounded-full">
                <button type="button" onClick={() => void room.disconnect()} className="inline-flex h-12 items-center gap-2 bg-[var(--m-danger-soft)] pl-4 pr-3 text-[14px] font-medium text-[var(--m-danger)] hover:bg-[rgba(232,96,79,0.26)]">
                  <LogOut size={17} aria-hidden />
                  Leave
                </button>
                <button type="button" aria-expanded={confirmEnd} onClick={() => setConfirmEnd((v) => !v)} className="inline-flex h-12 items-center gap-2 bg-[var(--m-danger)] pl-3 pr-4 text-[14px] font-semibold text-white hover:brightness-110">
                  <PhoneOff size={17} aria-hidden />
                  End
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => void room.disconnect()} className="inline-flex h-12 items-center gap-2 rounded-full bg-[var(--m-danger)] px-5 text-[14px] font-semibold text-white hover:brightness-110">
                <LogOut size={17} aria-hidden />
                Leave
              </button>
            )}
          </div>
        </div>
        <div className="col-start-3 flex items-center justify-end gap-2">
          <div className="relative">
            {devices && <Devices onClose={() => setDevices(false)} />}
            <Key label="Microphone, speaker and camera" on={devices} onClick={() => setDevices((v) => !v)}>
              <Settings2 size={19} />
            </Key>
          </div>
          <Key label="People" on={tab === "people"} badge={staff && info.waiting.length ? info.waiting.length : undefined} onClick={() => show("people")}>
            <Users size={19} />
          </Key>
          <Key label="Chat" on={tab === "chat"} badge={unread || undefined} onClick={() => show("chat")}>
            <MessageSquare size={19} />
          </Key>
          {staff && (
            <Key label="Action points" on={tab === "points"} className="hidden sm:grid" onClick={() => show("points")}>
              <ListChecks size={19} />
            </Key>
          )}
        </div>
      </footer>
    </div>
  );
}

/**
 * Which microphone, speaker and camera the call uses. It starts on whatever the computer has set as
 * its own, which is headphones whenever a pair is connected: the usual reason someone "cannot hear".
 */
function Devices({ onClose }: { onClose: () => void }) {
  return (
    <div role="dialog" aria-label="Microphone, speaker and camera" className="absolute bottom-full right-0 z-30 mb-3 w-[min(88vw,320px)] rounded-xl border border-[var(--m-line)] bg-[var(--m-raised)] p-3 shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[13px] font-semibold">Sound and camera</p>
        <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-[var(--m-text-2)] hover:bg-[var(--m-hover)] hover:text-[var(--m-text)]">
          <X size={15} />
        </button>
      </div>
      <Device kind="audioinput" label="Microphone" />
      <Device kind="audiooutput" label="Speaker" />
      <Device kind="videoinput" label="Camera" />
      <p className="mt-2 text-[12px] leading-4 text-[var(--m-text-3)]">Cannot hear anyone? Check the speaker here: with headphones connected, the sound goes to them.</p>
    </div>
  );
}

function Device({ kind, label }: { kind: MediaDeviceKind; label: string }) {
  const { devices, activeDeviceId, setActiveMediaDevice } = useMediaDeviceSelect({ kind });
  return (
    <label className="mt-2 block">
      <span className="mb-1 block text-[12px] font-medium text-[var(--m-text-2)]">{label}</span>
      <select
        value={devices.some((d) => d.deviceId === activeDeviceId) ? activeDeviceId : ""}
        onChange={(e) => void setActiveMediaDevice(e.target.value).catch(() => {})}
        disabled={devices.length === 0}
        className="h-10 w-full rounded-lg border border-[var(--m-line)] bg-[var(--m-bg)] px-2 text-[13px] disabled:opacity-50"
      >
        {devices.length === 0 && <option value="">{kind === "audiooutput" ? "This browser picks the speaker itself" : "None found"}</option>}
        {devices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One control in the dock. Its state is in its colour and its label, never colour alone. */
function Key({ label, on, off, badge, className = "grid", onClick, children }: { label: string; on?: boolean; off?: boolean; badge?: number; className?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on ?? (off === undefined ? undefined : !off)}
      title={label}
      onClick={onClick}
      className={`relative ${className} h-12 w-12 place-items-center rounded-full transition-colors ${
        off ? "bg-[var(--m-danger-soft)] text-[var(--m-danger)] hover:bg-[rgba(232,96,79,0.26)]" : on ? "bg-[var(--m-accent)] text-[var(--m-accent-ink)] hover:brightness-110" : "bg-[var(--m-raised)] text-[var(--m-text)] hover:bg-[var(--m-hover)]"
      }`}
    >
      {children}
      {badge !== undefined && (
        <span className="absolute -right-0.5 -top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-[var(--m-ok)] px-1 text-[11px] font-bold tabular-nums text-[var(--m-ok-ink)]">{badge > 9 ? "9+" : badge}</span>
      )}
    </button>
  );
}

function Header({ code, info }: { code: string; info: Info }) {
  const setRecording = useMutation(api.meet.setRecording);
  const [copied, setCopied] = useState(false);
  return (
    <header className="flex items-center gap-3 border-b border-[var(--m-line)] bg-[var(--m-surface)] px-4 py-2.5">
      <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: info.brand?.color || "var(--m-accent)" }} aria-hidden />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[15px] font-semibold leading-5">{info.title}</h1>
        <p className="truncate text-[12px] leading-4 text-[var(--m-text-2)]">
          {info.brand ? `${info.brand.name} · ` : ""}hosted by {info.host}
        </p>
      </div>
      <div className="md:hidden">
        <Clock startsAt={info.startedAt ?? info.startsAt} />
      </div>
      {info.me && info.echo ? (
        <button
          type="button"
          aria-pressed={info.recording}
          title={info.recording ? "Echo is recording for the notes. Click to stop." : "Echo is off. Click to take notes."}
          onClick={() => void setRecording({ code, on: !info.recording })}
          className={info.recording ? `${PILL} bg-[var(--m-danger-soft)] text-[#ffb4a8] hover:bg-[rgba(232,96,79,0.26)]` : QUIET}
        >
          {info.recording ? <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--m-danger)]" /> : <AudioLines size={15} aria-hidden />}
          <span className="hidden sm:inline">{info.recording ? "Echo is taking notes" : "Echo is off"}</span>
          <span className="sm:hidden">{info.recording ? "Echo on" : "Echo off"}</span>
        </button>
      ) : (
        info.recording && (
          <span role="status" className={`${PILL} bg-[var(--m-danger-soft)] text-[#ffb4a8]`}>
            <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--m-danger)]" />
            <span className="hidden sm:inline">This meeting is being recorded for notes</span>
            <span className="sm:hidden">Recording</span>
          </span>
        )
      )}
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(`${window.location.origin}/meet/${code}`);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className={`${QUIET} hidden sm:inline-flex`}
      >
        {copied ? <Check size={15} aria-hidden /> : <Link2 size={15} aria-hidden />}
        {copied ? "Link copied" : "Copy link"}
      </button>
    </header>
  );
}

/** How long the meeting has run. */
function Clock({ startsAt }: { startsAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - startsAt) / 1000));
  const h = Math.floor(s / 3600);
  return (
    <p className="whitespace-nowrap text-[14px] font-semibold tabular-nums text-[var(--m-text)]" aria-label="Time in the meeting">
      {h > 0 ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}` : Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </p>
  );
}

/** Everyone's video. A shared screen takes the stage and the faces move to a strip beside it. */
function Stage() {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false }
  );
  const screen = tracks.filter(isTrackReference).find((t) => t.source === Track.Source.ScreenShare);
  if (screen) {
    return (
      <FocusLayoutContainer>
        <CarouselLayout tracks={tracks.filter((t) => t !== screen)}>
          <ParticipantTile />
        </CarouselLayout>
        <FocusLayout trackRef={screen} />
      </FocusLayoutContainer>
    );
  }
  return (
    <GridLayout tracks={tracks}>
      <ParticipantTile />
    </GridLayout>
  );
}

const SECTION = "px-4 pb-1.5 pt-4 text-[12px] font-semibold text-[var(--m-text-3)]";

function People({ info, people }: { info: Info; people: Participant[] }) {
  const answer = useMutation(api.meet.answer);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-3">
      {info.me && info.waiting.length > 0 && (
        <>
          <h2 className={SECTION}>Waiting to come in · {info.waiting.length}</h2>
          <ul>
            {info.waiting.map((k) => (
              <li key={k._id} className="flex items-center gap-2 px-4 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[14px]">{k.name}</span>
                <button type="button" onClick={() => void answer({ knockId: k._id as Id<"meetKnocks">, admit: false })} className={`${PILL} h-8 px-2.5 text-[12px] text-[var(--m-text-2)] hover:bg-[var(--m-hover)]`}>
                  Turn away
                </button>
                <button type="button" onClick={() => void answer({ knockId: k._id as Id<"meetKnocks">, admit: true })} className={`${PILL} h-8 bg-[var(--m-ok)] px-3 text-[12px] font-semibold text-[var(--m-ok-ink)] hover:brightness-110`}>
                  Let in
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2 className={SECTION}>In the call · {people.length}</h2>
      <ul>
        {people.map((p) => (
          <li key={p.identity} className="flex min-h-10 items-center gap-3 px-4 py-1.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--m-raised)] text-[13px] font-semibold">{(p.name || "?").trim().charAt(0).toUpperCase()}</span>
            <span className="min-w-0 flex-1 truncate text-[14px]">
              {p.name || "Guest"}
              {p.isLocal && <span className="text-[var(--m-text-3)]"> (you)</span>}
            </span>
            {p.identity.startsWith("g_") && <span className="text-[12px] text-[var(--m-text-3)]">Guest</span>}
            {p.isMicrophoneEnabled ? <Mic size={15} className={p.isSpeaking ? "text-[var(--m-accent)]" : "text-[var(--m-text-2)]"} aria-label="Mic on" /> : <MicOff size={15} className="text-[var(--m-text-3)]" aria-label="Muted" />}
          </li>
        ))}
      </ul>
      {info.me && !info.lobby && <p className="px-4 pt-3 text-[12px] text-[var(--m-text-3)]">The lobby is off for this meeting: anyone with the link comes straight in.</p>}
    </div>
  );
}

function Chat({ chat, me }: { chat: ReturnType<typeof useChat>; me: string }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLLIElement>(null);
  const count = chat.chatMessages.length;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    await chat.send(t).catch(() => setText(t));
  };
  return (
    <>
      <ul className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        {count === 0 && <li className="text-[13px] text-[var(--m-text-3)]">Messages are seen by everyone in the call and are gone when it ends.</li>}
        {chat.chatMessages.map((m) => {
          const mine = m.from?.identity === me;
          return (
            <li key={m.id ?? m.timestamp} className={`flex max-w-[88%] flex-col ${mine ? "self-end items-end" : "self-start items-start"}`}>
              <span className="mb-0.5 text-[11px] text-[var(--m-text-3)]">
                {mine ? "You" : m.from?.name || "Guest"} · {new Date(m.timestamp).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
              </span>
              <span className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[14px] leading-5 ${mine ? "bg-[var(--m-accent)] text-[var(--m-accent-ink)]" : "bg-[var(--m-raised)]"}`}>{m.message}</span>
            </li>
          );
        })}
        <li ref={end} aria-hidden />
      </ul>
      <form
        className="flex items-center gap-2 border-t border-[var(--m-line)] p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" placeholder="Message everyone" maxLength={1000} className="h-10 min-w-0 flex-1 rounded-full border border-[var(--m-line)] bg-[var(--m-bg)] px-4 text-[14px] placeholder:text-[var(--m-text-3)]" />
        <button type="submit" aria-label="Send" disabled={!text.trim() || chat.isSending} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--m-accent)] text-[var(--m-accent-ink)] disabled:opacity-40">
          <Send size={16} />
        </button>
      </form>
    </>
  );
}

/** What Google Meet has no place for: an action point is typed the moment it is agreed, with its owner, and lands in the notes. */
function Points({ code, people }: { code: string; people: Participant[] }) {
  const points = useQuery(api.meet.points, { code });
  const add = useMutation(api.meet.addPoint);
  const remove = useMutation(api.meet.removePoint);
  const [text, setText] = useState("");
  const [owner, setOwner] = useState("");
  const names = [...new Set(people.map((p) => p.name).filter((n): n is string => !!n))];
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {points?.length === 0 && <p className="text-[13px] leading-5 text-[var(--m-text-3)]">Type an action point as soon as it is agreed. Only the team sees these, and they go into the meeting&apos;s notes with whatever Echo hears.</p>}
        <ul className="flex flex-col gap-2">
          {(points ?? []).map((p) => (
            <li key={p._id} className="group flex items-start gap-2 rounded-xl bg-[var(--m-raised)] py-2 pl-3 pr-1.5">
              <span className="min-w-0 flex-1">
                <span className="block break-words text-[14px] leading-5">{p.text}</span>
                {p.ownerName && <span className="block text-[12px] text-[var(--m-text-2)]">{p.ownerName}</span>}
              </span>
              <button type="button" aria-label={`Remove: ${p.text}`} onClick={() => void remove({ pointId: p._id })} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[var(--m-text-3)] hover:bg-[var(--m-hover)] hover:text-[var(--m-danger)]">
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      </div>
      <form
        className="flex flex-col gap-2 border-t border-[var(--m-line)] p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          setText("");
          void add({ code, text: t, ...(owner ? { ownerName: owner } : {}) }).catch(() => setText(t));
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Action point" placeholder="What has to be done" maxLength={300} className="h-10 rounded-lg border border-[var(--m-line)] bg-[var(--m-bg)] px-3 text-[14px] placeholder:text-[var(--m-text-3)]" />
        <div className="flex items-center gap-2">
          <select value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Who takes it" className="h-10 min-w-0 flex-1 rounded-lg border border-[var(--m-line)] bg-[var(--m-bg)] px-2 text-[13px]">
            <option value="">No owner yet</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <button type="submit" disabled={!text.trim()} className="h-10 rounded-lg bg-[var(--m-accent)] px-4 text-[13px] font-semibold text-[var(--m-accent-ink)] disabled:opacity-40">
            Add
          </button>
        </div>
      </form>
    </>
  );
}

const RATE = 16000;
/** A piece is this long: small enough to send to the model in one go. */
const PIECE_SAMPLES = RATE * 180;

/** 16-bit mono WAV, the one sound format every transcriber takes. */
function wav(chunks: Int16Array[], samples: number) {
  const out = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, RATE, true);
  out.setUint32(28, RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples * 2, true);
  let at = 44;
  for (const c of chunks) {
    for (const s of c) {
      out.setInt16(at, s, true);
      at += 2;
    }
  }
  return new Blob([out], { type: "audio/wav" });
}

/**
 * Echo in the call: the host's browser records everyone's sound, and every three minutes sends that
 * piece up to be transcribed. Each person's microphone is kept on a channel of its own just long
 * enough to measure who is speaking when, to a tenth of a second; that is what puts the right name
 * on each voice in the transcript (convex/lib/meet.ts nameVoices). The sound that is sent is all of
 * them mixed.
 * ponytail: one recorder, the host's. If the host's tab closes without "End for all", up to the
 * last three minutes are lost. A recorder on the server (LiveKit Egress) is the upgrade.
 */
function EchoRecorder({ code, flush }: { code: string; flush: React.MutableRefObject<(() => Promise<void>) | null> }) {
  const room = useRoomContext();
  const uploadUrl = useMutation(api.meet.uploadUrl);
  const addAudio = useMutation(api.meet.addAudio);

  useEffect(() => {
    // Seven people's microphones are told apart; the eighth channel takes everything else, unnamed.
    const CHANNELS = 8;
    const SHARED = CHANNELS - 1;
    // Louder than this is speech (room noise and breath sit below it).
    const SPEAKING = 0.012;
    const ac = new AudioContext();
    void ac.resume();
    const merger = ac.createChannelMerger(CHANNELS);
    const proc = ac.createScriptProcessor(4096, CHANNELS, 1);
    proc.channelCount = CHANNELS;
    proc.channelCountMode = "explicit";
    proc.channelInterpretation = "discrete";
    // A processor only runs while it leads to the speakers; this leg is silent.
    const silent = ac.createGain();
    silent.gain.value = 0;
    merger.connect(proc);
    proc.connect(silent);
    silent.connect(ac.destination);

    const voices = new Map<string, { src: MediaStreamAudioSourceNode; channel: number }>();
    const names: string[] = Array(SHARED).fill("");
    const add = (t: Track | undefined, name: string) => {
      const id = t?.mediaStreamTrack?.id;
      if (!t || t.kind !== Track.Kind.Audio || !id || voices.has(id)) return;
      // A microphone gets a channel of its own while one is free. The sound of a shared screen is nobody's voice.
      const free = t.source === Track.Source.Microphone && name ? names.findIndex((n) => !n) : -1;
      const channel = free < 0 ? SHARED : free;
      const src = ac.createMediaStreamSource(new MediaStream([t.mediaStreamTrack]));
      src.connect(merger, 0, channel);
      if (channel !== SHARED) names[channel] = name;
      voices.set(id, { src, channel });
    };
    const drop = (t?: Track) => {
      const id = t?.mediaStreamTrack?.id;
      const v = id ? voices.get(id) : undefined;
      if (!id || !v) return;
      v.src.disconnect();
      voices.delete(id);
      if (v.channel !== SHARED) names[v.channel] = "";
    };
    const nameOf = (p: Participant) => p.name || p.identity;
    room.localParticipant.audioTrackPublications.forEach((p) => add(p.track, nameOf(room.localParticipant)));
    room.remoteParticipants.forEach((rp) => rp.audioTrackPublications.forEach((p) => add(p.track, nameOf(rp))));

    let chunks: Int16Array[] = [];
    let samples = 0;
    let started = Date.now();
    let seq = 0;
    // Who spoke when in this piece, in seconds from its start.
    let turns: { name: string; start: number; end: number }[] = [];
    let turn: { name: string; start: number; end: number } | null = null;
    let frames = 0;
    let carry = 0;
    const step = ac.sampleRate / RATE;

    const send = async () => {
      if (samples === 0) return;
      if (turn) turns.push(turn);
      const piece = {
        chunks,
        samples,
        started,
        speakers: turns
          .filter((t) => t.end - t.start >= 0.3)
          .map((t) => `${t.start.toFixed(1)}-${t.end.toFixed(1)} ${t.name}`)
          .join("\n"),
        seq: seq++,
      };
      chunks = [];
      samples = 0;
      started = Date.now();
      turns = [];
      turn = null;
      frames = 0;
      const res = await fetch(await uploadUrl({ code }), { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav(piece.chunks, piece.samples) });
      const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
      await addAudio({ code, seq: piece.seq, storageId, startedAt: piece.started, speakers: piece.speakers });
    };
    flush.current = send;

    proc.onaudioprocess = (e) => {
      const n = e.inputBuffer.length;
      const mixed = new Float32Array(n);
      const at = frames / ac.sampleRate;
      let loudest = -1;
      let level = SPEAKING;
      for (let c = 0; c < CHANNELS; c++) {
        const data = e.inputBuffer.getChannelData(c);
        let energy = 0;
        for (let i = 0; i < n; i++) {
          mixed[i] += data[i];
          energy += data[i] * data[i];
        }
        const rms = Math.sqrt(energy / n);
        if (c !== SHARED && names[c] && rms > level) {
          level = rms;
          loudest = c;
        }
      }
      frames += n;
      if (loudest >= 0) {
        const name = names[loudest];
        // The same person going on, after no more than a breath, is the same turn.
        if (turn && turn.name === name && at - turn.end < 0.7) turn.end = frames / ac.sampleRate;
        else {
          if (turn) turns.push(turn);
          turn = { name, start: at, end: frames / ac.sampleRate };
        }
      }
      // Down to 16 kHz: each kept sample is the average of the ones it stands for.
      const out = new Int16Array(Math.ceil((n - carry) / step));
      let kept = 0;
      let pos = carry;
      for (; pos < n; pos += step) {
        let sum = 0;
        let count = 0;
        for (let i = Math.floor(pos); i < Math.min(n, Math.floor(pos + step)); i++) {
          sum += mixed[i];
          count++;
        }
        const v = Math.max(-1, Math.min(1, count ? sum / count : 0));
        out[kept++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      carry = pos - n;
      chunks.push(out.subarray(0, kept));
      samples += kept;
      if (samples >= PIECE_SAMPLES) void send().catch(() => {});
    };

    const onSub = (t: Track, _pub: unknown, who: Participant) => add(t, nameOf(who));
    const onUnsub = (t: Track) => drop(t);
    const onLocal = (p: { track?: Track }) => add(p.track, nameOf(room.localParticipant));
    const onLocalGone = (p: { track?: Track }) => drop(p.track);
    room.on(RoomEvent.TrackSubscribed, onSub).on(RoomEvent.TrackUnsubscribed, onUnsub).on(RoomEvent.LocalTrackPublished, onLocal).on(RoomEvent.LocalTrackUnpublished, onLocalGone);

    return () => {
      room.off(RoomEvent.TrackSubscribed, onSub).off(RoomEvent.TrackUnsubscribed, onUnsub).off(RoomEvent.LocalTrackPublished, onLocal).off(RoomEvent.LocalTrackUnpublished, onLocalGone);
      proc.onaudioprocess = null;
      flush.current = null;
      // Echo turned off, or the host left: what was recorded so far still goes up.
      void send()
        .catch(() => {})
        .finally(() => void ac.close());
    };
  }, [room, code, uploadUrl, addAudio, flush]);

  return null;
}
