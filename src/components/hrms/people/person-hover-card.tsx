"use client";

import { useQuery } from "convex/react";
import { ArrowUpRight, Building2, Mail, Phone, UserRound } from "lucide-react";
import Link from "next/link";
import { ReactElement, ReactNode, useState } from "react";

import { CopyButton } from "@/components/hrms/copy-button";
import { StatusBadge, TONE_DOT, toneFor } from "@/components/hrms/status-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/hrms/ui/hover-card";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { formatTime, initials } from "@/lib/hrms/format";
import { cn } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

/**
 * Wrap any avatar or name with this and a hover (or keyboard focus) shows who
 * the person is, who they report to, and whether they are in today.
 *
 *   <PersonHoverCard employeeId={row._id}>
 *     <Avatar>…</Avatar>
 *   </PersonHoverCard>
 *
 * Data is fetched the first time the card opens, never on mount, so a table
 * of 200 avatars costs nothing until someone hovers. The server cuts the card
 * down to what the viewer may see: phone is for HR and the person, today's
 * attendance for HR, the person and their reporting manager. A row the viewer
 * may not see is not drawn.
 */
export function PersonHoverCard({
  employeeId,
  children,
  side = "bottom",
  align = "start",
  className,
  /** Element to render as the trigger. Defaults to an inline span. */
  render,
}: {
  employeeId: Id<"employees">;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  render?: ReactElement;
}) {
  const [opened, setOpened] = useState(false);

  return (
    <HoverCard onOpenChange={(open) => open && setOpened(true)}>
      <HoverCardTrigger
        render={render ?? <span tabIndex={0} />}
        className={cn(
          "inline-flex rounded-full outline-none",
          className,
        )}
        aria-label="Show person details"
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent side={side} align={align} className="p-0">
        {opened ? <CardBody employeeId={employeeId} /> : <CardSkeleton />}
      </HoverCardContent>
    </HoverCard>
  );
}

function CardBody({ employeeId }: { employeeId: Id<"employees"> }) {
  const card = useQuery(api.hrOrg.cardFor, { employeeId });
  if (card === undefined) return <CardSkeleton />;
  if (card === null) {
    return (
      <div className="p-3 text-sm text-muted-foreground">
        This person is no longer on staff.
      </div>
    );
  }

  // No status means this viewer may not see their work details, today's attendance included.
  const today = card.status ? describeToday(card) : null;

  return (
    <div>
      <div className="flex items-start gap-3 p-3">
        <Avatar className="size-11">
          {card.avatarUrl && <AvatarImage src={card.avatarUrl} alt="" />}
          <AvatarFallback className="text-sm">
            {initials(card.name)}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{card.name}</div>
          <div className="truncate text-xs text-muted-foreground">
            {card.designation}
          </div>
          {card.status && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <StatusBadge
                status={card.status}
                className="h-4 px-1.5 text-[10px]"
              />
              {card.workMode && (
                <span className="text-[11px] text-muted-foreground capitalize">
                  {card.workMode}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <dl className="space-y-1.5 border-t px-3 py-2.5 text-xs">
        <Row icon={Building2} label="Department">
          {card.department ?? (
            <span className="text-muted-foreground">No department</span>
          )}
        </Row>
        <Row icon={UserRound} label="Reports to">
          {card.managerId ? (
            <Link
              href={`/hrms/people/${card.managerId}`}
              className="underline-offset-4 hover:underline"
            >
              {card.managerName}
            </Link>
          ) : (
            <span className="text-muted-foreground">
              No reporting manager set
            </span>
          )}
        </Row>
        {card.email && (
          <Row icon={Mail} label="Email">
            <span className="truncate">{card.email}</span>
            <CopyButton
              value={card.email}
              label="email"
              className="-my-1 ml-auto"
            />
          </Row>
        )}
        {card.phone && (
          <Row icon={Phone} label="Phone">
            <span className="tabular-nums">{card.phone}</span>
            <CopyButton
              value={card.phone}
              label="phone"
              className="-my-1 ml-auto"
            />
          </Row>
        )}
      </dl>

      <div className="flex items-center gap-2 border-t bg-muted/40 px-3 py-2">
        {today && (
          <span
            className={cn("size-2 shrink-0 rounded-full", TONE_DOT[today.tone])}
            aria-hidden
          />
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {today?.label}
        </span>
        <Button
          variant="ghost"
          size="xs"
          nativeButton={false}
          render={<Link href={`/hrms/people/${card._id}`} />}
        >
          View profile
          <ArrowUpRight data-icon="inline-end" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function Row({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Mail;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-5 items-center gap-2">
      <dt className="sr-only">{label}</dt>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <dd className="flex min-w-0 flex-1 items-center gap-1">{children}</dd>
    </div>
  );
}

function describeToday(card: {
  todayStatus: string | null;
  checkInAt: number | null;
  checkOutAt: number | null;
}) {
  switch (card.todayStatus) {
    case "present":
      return {
        tone: toneFor("present"),
        label: card.checkOutAt
          ? `Was in today, ${formatTime(card.checkInAt)} to ${formatTime(card.checkOutAt)}`
          : `In today since ${formatTime(card.checkInAt)}`,
      };
    case "half_day":
      return { tone: toneFor("half_day"), label: "Half day today" };
    case "on_leave":
      return { tone: toneFor("on_leave"), label: "On leave today" };
    case "holiday":
      return { tone: toneFor("holiday"), label: "Holiday today" };
    case "weekend":
      return { tone: toneFor("weekend"), label: "Day off today" };
    case "absent":
      return { tone: toneFor("absent"), label: "Marked absent today" };
    default:
      return { tone: "neutral" as const, label: "Not checked in yet" };
  }
}

function CardSkeleton() {
  return (
    <div className="min-h-[11rem]" aria-busy>
      <div className="flex items-start gap-3 p-3">
        <Skeleton className="size-11 rounded-full" />
        <div className="flex-1 space-y-2 pt-0.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-16" />
        </div>
      </div>
      <div className="space-y-2.5 border-t px-3 py-3">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-3 w-44" />
      </div>
      <div className="flex items-center justify-between border-t px-3 py-2.5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-5 w-20" />
      </div>
    </div>
  );
}
