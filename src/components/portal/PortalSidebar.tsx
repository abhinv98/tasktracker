"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import {
  Activity,
  CalendarDays,
  ClipboardList,
  Inbox,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  MessageSquareText,
  Plus,
  Presentation,
  X,
} from "lucide-react";

export type PortalTabKey =
  | "jsr"
  | "calendar"
  | "deck"
  | "new-task"
  | "messages"
  | "monthly-log"
  | "pending-client"
  | "pending-agency"
  | "feedback";

export const PORTAL_TABS: {
  key: PortalTabKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { key: "jsr", label: "JSR Track", icon: LayoutDashboard },
  { key: "calendar", label: "Content Calendar", icon: CalendarDays },
  { key: "deck", label: "Client Deck", icon: Presentation },
  { key: "new-task", label: "New Task", icon: Plus },
  { key: "messages", label: "Messages", icon: MessageCircle },
  { key: "monthly-log", label: "Monthly Log", icon: ClipboardList },
  { key: "pending-client", label: "Your Pending Work", icon: Inbox },
  { key: "pending-agency", label: "Ecultify Pending Work", icon: Activity },
  { key: "feedback", label: "Feedback Log", icon: MessageSquareText },
];

/** Visible label only; keys and routes stay unchanged. */
export function portalTabLabel(key: PortalTabKey): string {
  if (key === "pending-agency") return "With the Ecultify team";
  if (key === "pending-client") return "Waiting for you";
  return PORTAL_TABS.find((t) => t.key === key)?.label ?? "";
}

/** The tab segment of /portal/{token}/{segment}. */
export function currentPortalTab(pathname: string): PortalTabKey | null {
  const seg = pathname.split("/")[3];
  return PORTAL_TABS.some((t) => t.key === seg) ? (seg as PortalTabKey) : null;
}

export function PortalSidebar({
  token,
  brand,
  userName,
  hiddenTabs,
  pendingCount,
  open,
  onClose,
}: {
  token: string;
  brand: { name: string; color: string; logoUrl: string | null };
  userName: string;
  hiddenTabs: string[];
  pendingCount: number;
  open: boolean;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const { signOut } = useAuthActions();
  const bc = brand.color;
  const activeTab = currentPortalTab(pathname);

  // What is waiting on the client sits right under the home tab.
  const tabs = PORTAL_TABS.filter((t) => t.key === "jsr" || !hiddenTabs.includes(t.key));
  const first = (k: PortalTabKey) => (k === "jsr" ? 0 : k === "pending-client" ? 1 : 2);
  const ordered = [...tabs].sort((a, b) => first(a.key) - first(b.key));

  const initials = userName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "C";

  // Laid out as the dashboard's sidebar: on the frame's ground, brand at the top, the
  // current page a white row with its icon in the brand colour, who you are at the foot.
  const content = (
    <div className="flex flex-col h-full bg-[var(--p-frame)] overflow-hidden">
      {/* Brand header */}
      <div className="flex h-14 shrink-0 items-center gap-2.5 pl-4 pr-2.5">
        {brand.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={brand.logoUrl}
            alt={brand.name}
            className="w-8 h-8 rounded-md object-cover border border-[var(--p-border)] shrink-0"
          />
        ) : (
          <div
            className="w-8 h-8 rounded-md flex items-center justify-center shrink-0"
            style={{ backgroundColor: "var(--p-brand-soft)" }}
          >
            <span className="font-semibold text-[13px]" style={{ color: bc }}>
              {brand.name[0]}
            </span>
          </div>
        )}
        <div className="flex-1 min-w-0">
          <p className="truncate text-[13px] font-semibold leading-tight text-[var(--p-text)]">{brand.name}</p>
          <p className="truncate text-[12px] leading-tight text-[var(--p-text-3)]">Client portal</p>
        </div>
        <button
          onClick={onClose}
          aria-label="Close menu"
          className="md:hidden w-[44px] h-[44px] flex items-center justify-center rounded-md text-[var(--p-text-3)] hover:text-[var(--p-text)]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Tabs */}
      <nav
        aria-label="Portal"
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 py-2 space-y-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {ordered.map((tab) => {
          const active = activeTab === tab.key;
          const Icon = tab.icon;
          const badge = tab.key === "pending-client" && pendingCount > 0 ? pendingCount : null;
          return (
            <Link
              key={tab.key}
              href={`/portal/${token}/${tab.key}`}
              onClick={onClose}
              aria-current={active ? "page" : undefined}
              className={`group flex items-center gap-2.5 rounded-md h-[44px] md:h-8 px-2.5 text-[14px] md:text-[13px] min-w-0 ${
                active
                  ? "bg-white text-[var(--p-text)] font-medium shadow-[0_0_0_1px_var(--p-border)]"
                  : "text-[var(--p-text-2)] hover:bg-black/[0.04] hover:text-[var(--p-text)]"
              }`}
            >
              <span style={active ? { color: bc } : undefined} className="shrink-0 flex">
                <Icon
                  className={`h-4 w-4 ${
                    active ? "" : "text-[var(--p-text-3)] group-hover:text-[var(--p-text)]"
                  }`}
                />
              </span>
              <span className="flex-1 min-w-0 truncate">{portalTabLabel(tab.key)}</span>
              {badge !== null && (
                <span className="min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-[var(--p-danger)] text-white text-[11px] font-semibold px-1 tabular-nums">
                  {badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* User footer: the dashboard's card */}
      <div className="m-2.5 flex shrink-0 items-center gap-2.5 rounded-xl border border-[var(--p-border)] bg-white px-2 py-2">
        <span
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-[12px] font-semibold"
          style={{ backgroundColor: "var(--p-brand-soft)", color: bc }}
          aria-hidden
        >
          {initials}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-[var(--p-text)]">{userName}</p>
          <p className="truncate text-[12px] text-[var(--p-text-3)]">Client</p>
        </div>
        <button
          onClick={() => void signOut()}
          title="Sign out"
          aria-label="Sign out"
          className="w-[44px] h-[44px] md:w-control md:h-control flex items-center justify-center rounded-control hover:bg-[var(--p-hover)] text-[var(--p-text-3)] hover:text-[var(--p-text)]"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop */}
      <aside className="hidden md:block fixed left-0 top-0 h-full w-60 z-30">{content}</aside>
      {/* Mobile drawer */}
      {open && (
        <>
          <div className="fixed inset-0 bg-black/40 z-40 md:hidden" onClick={onClose} />
          <aside className="fixed left-0 top-0 h-full w-72 max-w-[85vw] z-50 md:hidden">{content}</aside>
        </>
      )}
    </>
  );
}
