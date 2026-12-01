"use client";
import { EmptyState } from "@/components/hrms/page-header";
import { StatusBadge } from "@/components/hrms/status-badge";
import { Button } from "@/components/hrms/ui/button";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  ActionButton,
  Editor,
  Field,
  perform,
  SelectField,
} from "@/components/hrms/workflows/shared";
import { formatDate, todayKey } from "@/lib/hrms/format";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
export function LeaveCalendar() {
  const [month, setMonth] = useState(todayKey().slice(0, 7));
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const end = `${month}-${new Date(y, m, 0).getDate()}`;
  const data = useQuery(
    api.hrLeaves.teamCalendar,
    month ? { start, end } : "skip",
  );
  return (
    <div>
      <div className="mb-4 max-w-xs">
        <Field
          label="Month"
          type="month"
          value={month}
          onChange={(v) => v && setMonth(v)}
        />
      </div>
      {!data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="overflow-x-auto">
          <div className="grid min-w-[600px] grid-cols-7 gap-px overflow-hidden rounded-lg border bg-border">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div
                key={d}
                className="bg-muted p-2 text-center text-xs font-medium"
              >
                {d}
              </div>
            ))}
            {Array.from(
              { length: new Date(`${start}T00:00:00Z`).getUTCDay() },
              (_, i) => (
                <div key={i} className="bg-muted/60" />
              ),
            )}
            {data.days.map((day) => (
              <details
                className={`min-h-28 p-2 ${day.isWeekend || day.holidayName ? "bg-muted" : "bg-card"}`}
                key={day.date}
              >
                <summary className="cursor-pointer list-none">
                  <p
                    className={`mb-2 text-xs font-medium ${day.date === todayKey() ? "text-primary-ink" : ""}`}
                  >
                    {Number(day.date.slice(-2))}
                  </p>
                  {day.holidayName && (
                    <p className="mb-1 text-[10px] text-muted-foreground">
                      {day.holidayName}
                    </p>
                  )}
                  {day.people.slice(0, 3).map((p, i) => (
                    <p
                      className={`mb-1 truncate rounded px-1 py-0.5 text-[10px] ${p.status === "pending" ? "border border-dashed text-muted-foreground" : "bg-neutral-surface text-neutral-ink"}`}
                      key={i}
                    >
                      {p.name}
                      {p.halfDay ? " · ½" : ""}
                    </p>
                  ))}
                  {day.people.length > 3 && (
                    <p className="text-[10px]">+{day.people.length - 3} more</p>
                  )}
                </summary>
                <div className="mt-2 space-y-2 border-t pt-2">
                  {day.people.map((p) => (
                    <p className="text-xs" key={p.requestId}>
                      {p.name}
                      <br />
                      <span className="text-muted-foreground">
                        {p.leaveTypeName} · {p.status}
                      </span>
                    </p>
                  ))}
                  {!day.people.length && (
                    <p className="text-xs text-muted-foreground">
                      No leave scheduled
                    </p>
                  )}
                </div>
              </details>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
export function HolidayElections() {
  const data = useQuery(api.hrLeaves.myHolidayElections, {});
  const elect = useMutation(api.hrLeaves.electHoliday);
  const unelect = useMutation(api.hrLeaves.unelectHoliday);
  return !data ? (
    <Skeleton className="h-48" />
  ) : (
    <div className="space-y-3">
      <p className="mb-4 text-sm text-muted-foreground">
        {data.used} of {data.cap} optional holidays selected for {data.year}.
      </p>
      {data.holidays.map((h) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4"
          key={h._id}
        >
          <div>
            <p className="text-sm font-medium">{h.name}</p>
            <p className="text-xs text-muted-foreground">
              {formatDate(h.date)} ·{" "}
              {h.optional ? "Optional" : "Company holiday"}
            </p>
          </div>
          {h.optional && !h.past ? (
            <ActionButton
              disabled={!h.elected && data.used >= data.cap}
              variant={h.elected ? "default" : "outline"}
              action={() =>
                h.elected
                  ? unelect({ holidayId: h._id })
                  : elect({ holidayId: h._id })
              }
            >
              {h.elected ? "Selected · remove" : "Select holiday"}
            </ActionButton>
          ) : h.elected ? (
            <span className="text-xs">Selected</span>
          ) : null}
        </div>
      ))}
    </div>
  );
}
export function CompOff() {
  const mine = useQuery(api.hrLeaves.myCredits, {});
  const pending = useQuery(api.hrLeaves.pendingCredits);
  const types = useQuery(api.hrLeaves.listTypes);
  const request = useMutation(api.hrLeaves.requestCredit);
  const decide = useMutation(api.hrLeaves.decideCredit);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("");
  const [date, setDate] = useState(todayKey());
  const [days, setDays] = useState("1");
  const [reason, setReason] = useState("");
  return (
    <div className="space-y-4">
      <div className="flex justify-between">
        <p className="text-sm text-muted-foreground">
          Claim credit for work on a day off.
        </p>
        <Button onClick={() => setOpen(true)}>Request credit</Button>
      </div>
      {pending?.map((r) => (
        <div
          className="flex flex-wrap justify-between gap-3 rounded-lg border bg-card p-4"
          key={r._id}
        >
          <div>
            <p className="text-sm font-medium">
              {r.employeeName} · {r.days} days
            </p>
            <p className="text-xs text-muted-foreground">
              {r.workedOn} · {r.reason}
            </p>
          </div>
          <div className="flex gap-2">
            <ActionButton
              action={() => decide({ creditId: r._id, approve: false })}
            >
              Decline
            </ActionButton>
            <ActionButton
              variant="default"
              action={() => decide({ creditId: r._id, approve: true })}
            >
              Approve
            </ActionButton>
          </div>
        </div>
      ))}
      {mine?.map((r) => (
        <div
          className="flex justify-between gap-3 rounded-lg border bg-card p-4"
          key={r._id}
        >
          <div>
            <p className="text-sm">
              {r.leaveTypeName} · {r.days} days · {r.workedOn}
            </p>
            <p className="text-xs text-muted-foreground">{r.reason}</p>
          </div>
          <StatusBadge status={r.status} />
        </div>
      ))}
      {mine?.length === 0 && pending?.length === 0 && (
        <EmptyState
          title="No credit requests"
          description="Submit a request after working on a day off."
        />
      )}
      <Editor
        title="Request comp-off credit"
        open={open}
        onOpenChange={setOpen}
      >
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              await perform(
                () =>
                  request({
                    leaveTypeId: type as Id<"hrLeaveTypes">,
                    workedOn: date,
                    days: Number(days),
                    reason,
                  }),
                "Credit requested.",
              )
            )
              setOpen(false);
          }}
        >
          <SelectField
            label="Leave type"
            required
            value={type}
            onChange={setType}
            options={[
              { value: "", label: "Select credit-based leave" },
              ...(types ?? [])
                .filter((t) => t.creditBased)
                .map((t) => ({ value: t._id, label: t.name })),
            ]}
          />
          {!types?.some((t) => t.creditBased) && (
            <p className="text-xs text-muted-foreground">
              HR needs to enable a credit-based leave type in Settings.
            </p>
          )}
          <Field
            label="Worked on"
            type="date"
            max={todayKey()}
            value={date}
            onChange={setDate}
            required
          />
          <Field
            label="Days"
            type="number"
            // What requestCredit takes: half-day steps, up to two days.
            min="0.5"
            max="2"
            step="0.5"
            value={days}
            onChange={setDays}
            required
          />
          <Field label="Reason" value={reason} onChange={setReason} required />
          <Button type="submit" disabled={!type}>
            Submit request
          </Button>
        </form>
      </Editor>
    </div>
  );
}
