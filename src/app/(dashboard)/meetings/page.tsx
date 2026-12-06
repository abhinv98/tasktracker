"use client";

import { useQuery } from "convex/react";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { useOpenParam } from "@/lib/useOpenParam";
import { Id } from "@/convex/_generated/dataModel";
import { Card, EmptyState, PageHeader, Select, SkeletonList } from "@/components/ui";
import { ALL_TIME, DateRange, inRange, type Range } from "@/components/recruitment/DateRange";
import { MeetingDetail, meetingLength as length, meetingWhen as when } from "@/components/meetings/MeetingDetail";
import { AudioLines } from "lucide-react";

/** The brand filter's value for meetings tied to no brand. */
const NO_BRAND = "__none";

// useSearchParams needs a Suspense boundary on statically prerendered pages.
export default function MeetingsPage() {
  return (
    <Suspense>
      <Meetings />
    </Suspense>
  );
}

/** My meetings, as recorded and written up by Echo (see EchoCard on the profile page).
 *  `?id=` opens one: a task made from an action item links back to its meeting. */
function Meetings() {
  const meetings = useQuery(api.echo.listMine, {});
  // Our own meetings that have ended and whose notes Echo is still writing: shown, so a meeting never seems lost.
  const pending = useQuery(api.meet.pending, {});
  const asked = useSearchParams().get("id");
  const [openId, setOpenId] = useState<Id<"echoMeetings"> | null>((asked as Id<"echoMeetings"> | null) || null);
  // ?open=<id> (search) opens one too, also when this page is already showing another.
  useOpenParam(true, (id) => setOpenId(id as Id<"echoMeetings">));
  // Narrowing the list: a day or a stretch of days (the same day in both boxes is one day), and a brand.
  // "" is every brand; NO_BRAND is the meetings tied to none.
  const [range, setRange] = useState<Range>(ALL_TIME);
  const [brand, setBrand] = useState("");
  const brands = [...new Set((meetings ?? []).map((m) => m.brandName).filter((b): b is string => !!b))].sort((a, b) => a.localeCompare(b));
  const shown = (meetings ?? []).filter(
    (m) => inRange(m.startedAt, range) && (brand === "" || (brand === NO_BRAND ? !m.brandName : m.brandName === brand))
  );
  const narrowed = brand !== "" || range.from !== "" || range.to !== "";

  if (openId) return <MeetingDetail meetingId={openId} onBack={() => setOpenId(null)} />;

  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        title="Meetings"
        subtitle="Notes and action items from the meetings Echo recorded for you."
      />
      {(pending ?? []).length > 0 && (
        <ul className="mb-3 flex max-w-3xl flex-col gap-3">
          {(pending ?? []).map((p) => (
            <li key={p.code} className="rounded-lg border border-[var(--border)] bg-white px-4 py-3">
              <p className="text-[15px] font-semibold text-[var(--text-primary)]">{p.title}</p>
              {p.notes === "writing" ? (
                <p role="status" className="mt-1 text-[13px] text-[var(--text-secondary)]">
                  Echo is writing the notes. They show here by themselves in two or three minutes.
                </p>
              ) : (
                <p className="mt-1 text-[13px] text-[var(--danger)]">
                  The notes were not written. {p.error}{" "}
                  <a href={`/meet/${p.code}`} className="font-medium underline underline-offset-2">
                    Open the meeting to try again
                  </a>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {meetings === undefined ? (
        <div className="max-w-3xl">
          <SkeletonList rows={4} what="meetings" />
        </div>
      ) : meetings.length === 0 ? (
        <EmptyState
          icon={AudioLines}
          title="No meetings yet"
          description="Add Echo to your browser from your Profile. It records your Google Meet calls by itself and the notes show up here a few minutes after each call."
        />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <DateRange value={range} onChange={setRange} />
            <div className="w-44">
              <Select
                aria-label="Brand"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                options={[{ value: "", label: "All brands" }, ...brands.map((b) => ({ value: b, label: b })), { value: NO_BRAND, label: "No brand" }]}
              />
            </div>
            <span className="text-[12px] text-[var(--text-muted)]">
              {narrowed ? `${shown.length} of ${meetings.length} meetings` : `${meetings.length} meeting${meetings.length === 1 ? "" : "s"}`}
            </span>
            {narrowed && (
              <button
                type="button"
                onClick={() => {
                  setRange(ALL_TIME);
                  setBrand("");
                }}
                className="text-[12px] font-medium text-[var(--accent-admin-text)] underline-offset-2 hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
          {shown.length === 0 && (
            <p className="rounded-lg border border-[var(--border)] bg-white px-4 py-6 text-center text-[13px] text-[var(--text-secondary)]">
              No meetings in these dates for this brand.
            </p>
          )}
          {/* A grid of cards, each the same height in its row: the notes' first lines are cut to four, and who
              was there sits at the foot. */}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((m) => (
            <Card key={m._id} hover onClick={() => setOpenId(m._id)} className="flex h-full flex-col">
              <p className="text-[12px] text-[var(--text-muted)]">
                {when(m.startedAt)} · {length(m.durationMs)}
              </p>
              <h2 className="mt-1 font-semibold text-[15px] leading-snug text-[var(--text-primary)]">{m.title}</h2>
              {m.summary[0] && (
                <p className="mt-1.5 line-clamp-4 text-[13px] text-[var(--text-secondary)]">{m.summary[0]}</p>
              )}
              <p className="mt-auto line-clamp-2 pt-3 text-[12px] text-[var(--text-muted)]">
                {m.brandName && (
                  <span className="text-[var(--text-secondary)] font-medium">{m.brandName} · </span>
                )}
                {m.recordedBy && <span>Recorded by {m.recordedBy} · </span>}
                {m.actionItems.length} action item{m.actionItems.length === 1 ? "" : "s"}
                {m.attendees.length > 0 && ` · ${m.attendees.map((a) => a.name).join(", ")}`}
              </p>
            </Card>
          ))}
        </div>
        </>
      )}
    </div>
  );
}
