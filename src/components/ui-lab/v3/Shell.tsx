"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowLeftRight, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search, UserCircle, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { type ShellProps } from "@/components/layout/Frame";
import { useNav } from "@/components/layout/nav";
import { NotificationsBell, RunningTimerPill, useTopBar } from "@/components/layout/TopBar";

// Version 3's frame, "Control room": an icon rail in place of the labelled
// sidebar, to give the width back to the work, and one slim top line. The
// rail keeps every destination findable: each item has an accessible name and
// a label on hover and focus, groups are split by hairlines, the active item
// sits on the brand's palest tint, and the rail opens to full labels (kept in
// this browser). On a phone the rail folds into the menu sheet.

const RAIL_KEY = "v3-rail-open";

function initials(name: string) {
  const parts = name.replace(/\(.*?\)/g, "").trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

/** Ecultify's own mark, cut from the wordmark (public/ecultify.png). */
function Mark() {
  return <span className="v3-mark-logo" aria-hidden />;
}

export function Shell({ user, onSearch, children }: ShellProps) {
  const { groups, back } = useNav(user);
  const top = useTopBar(user);
  const pathname = usePathname();

  // The layout shows "Loading..." until the user is known, so this never
  // renders on the server and reading the saved choice here cannot mismatch.
  const [railOpen, setRailOpen] = useState(() => {
    try {
      return localStorage.getItem(RAIL_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleRail = () => {
    setRailOpen((v) => {
      try {
        localStorage.setItem(RAIL_KEY, v ? "0" : "1");
      } catch {}
      return !v;
    });
  };

  // The phone menu closes on moving to another page (set while rendering, as Frame does).
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  // One label beside the rail for whichever item is pointed at or focused.
  // Drawn outside the rail, which scrolls, so it is never clipped.
  const [tip, setTip] = useState<{ label: string; group?: string; y: number } | null>(null);
  const showTip = (el: HTMLElement, label: string, group?: string) => {
    if (railOpen) return;
    const r = el.getBoundingClientRect();
    setTip({ label, group, y: r.top + r.height / 2 });
  };
  const tipProps = (label: string, group?: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => showTip(e.currentTarget, label, group),
    onMouseLeave: () => setTip(null),
    onFocus: (e: React.FocusEvent<HTMLElement>) => showTip(e.currentTarget, label, group),
    onBlur: () => setTip(null),
  });

  return (
    <div className="v3-shell" data-rail={railOpen ? "open" : "closed"}>
      <nav className="v3-rail" aria-label="Main">
        <Link href="/dashboard" className="v3-rail-brand" aria-label="Ecultify, dashboard" {...tipProps("Ecultify")}>
          <Mark />
        </Link>
        <div className="v3-rail-scroll" onScroll={() => setTip(null)}>
          {back && (
            <Link href={back.href} className="v3-rail-item v3-rail-back" aria-label={back.label} {...tipProps(back.label)}>
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span className="v3-rail-label">{back.label}</span>
            </Link>
          )}
          {groups.map((g) => (
            <div key={g.category} className="v3-rail-group" role="group" aria-label={g.category}>
              <span className="v3-rail-heading" aria-hidden>
                {g.category}
              </span>
              {g.items.map((item) => {
                const Icon = item.icon;
                const name = item.badge > 0 ? `${item.label}, ${item.badge} waiting` : item.label;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="v3-rail-item"
                    aria-current={item.active ? "page" : undefined}
                    aria-label={name}
                    {...tipProps(item.label, g.category)}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="v3-rail-label">{item.label}</span>
                    {item.badge > 0 && <span className="v3-rail-badge">{item.badge > 99 ? "99+" : item.badge}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={toggleRail}
          className="v3-rail-item v3-rail-toggle"
          aria-expanded={railOpen}
          aria-label={railOpen ? "Hide labels" : "Show labels"}
          {...tipProps("Show labels")}
        >
          {railOpen ? <PanelLeftClose className="h-4 w-4 shrink-0" /> : <PanelLeftOpen className="h-4 w-4 shrink-0" />}
          <span className="v3-rail-label">Hide labels</span>
        </button>
      </nav>
      {tip && !railOpen && (
        <span className="v3-tip" role="tooltip" style={{ top: tip.y }}>
          {tip.group && <span className="v3-tip-group">{tip.group}</span>}
          {tip.label}
        </span>
      )}

      <div className="v3-body">
        <header className="v3-top">
          <button type="button" onClick={() => setMenuOpen(true)} className="v3-icon-btn v3-only-phone" aria-label="Open menu" aria-expanded={menuOpen}>
            <Menu className="h-4 w-4" />
          </button>
          <span className="v3-top-title">{top.title}</span>
          <button type="button" onClick={onSearch} className="v3-search" aria-label="Search (⌘K)">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="v3-search-text">Search briefs, tasks, people</span>
            <kbd>⌘K</kbd>
          </button>
          <div className="v3-top-right">
            <RunningTimerPill />
            {top.switchTo && (
              <Link href={top.switchTo.href} className="v3-switch">
                <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="v3-hide-phone">Go to </span>
                  {top.switchTo.label}
                </span>
              </Link>
            )}
            <NotificationsBell notifications={top.notifications} />
            <AccountMenu name={top.userName} role={top.roleLabel} variant={top.roleVariant} signOut={top.signOut} />
          </div>
        </header>
        <main className="v3-main">{children}</main>
      </div>

      {menuOpen && (
        <PhoneMenu
          onClose={() => setMenuOpen(false)}
          groups={groups}
          back={back}
          switchTo={top.switchTo}
          name={top.userName}
          role={top.roleLabel}
          signOut={top.signOut}
        />
      )}
    </div>
  );
}

/** The account at the top line's end: initials, and a menu with who you are, Profile and Sign out. */
function AccountMenu({ name, role, variant, signOut }: { name: string; role: string; variant: "admin" | "employee"; signOut: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((v) => !v)} className="v3-account" aria-expanded={open} aria-haspopup="menu" aria-label={`Account: ${name}`}>
        <span className="v3-avatar" aria-hidden>
          {initials(name)}
        </span>
        <span className="v3-account-name">{name}</span>
      </button>
      {open && (
        <div className="v3-menu" role="menu">
          <div className="v3-menu-who">
            <span className="v3-menu-name">{name}</span>
            <Badge variant={variant}>{role}</Badge>
          </div>
          <Link href="/profile" role="menuitem" className="v3-menu-item" onClick={() => setOpen(false)}>
            <UserCircle className="h-4 w-4" /> Profile
          </Link>
          <button type="button" role="menuitem" className="v3-menu-item" onClick={() => signOut()}>
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

/** On a phone the rail is this sheet: every destination with its label, the switch and the account. */
function PhoneMenu({
  onClose,
  groups,
  back,
  switchTo,
  name,
  role,
  signOut,
}: {
  onClose: () => void;
  groups: ReturnType<typeof useNav>["groups"];
  back: ReturnType<typeof useNav>["back"];
  switchTo: ReturnType<typeof useTopBar>["switchTo"];
  name: string;
  role: string;
  signOut: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="v3-sheet" role="dialog" aria-modal="true" aria-label="Menu">
      <div className="v3-sheet-head">
        <Link href="/dashboard" className="v3-rail-brand" onClick={onClose} aria-label="Ecultify, dashboard">
          <Mark />
        </Link>
        <button ref={closeRef} type="button" onClick={onClose} className="v3-icon-btn" aria-label="Close menu">
          <X className="h-4 w-4" />
        </button>
      </div>
      <nav className="v3-sheet-nav" aria-label="Main">
        {back && (
          <Link href={back.href} onClick={onClose} className="v3-sheet-item v3-rail-back">
            <ArrowLeft className="h-4 w-4" />
            {back.label}
          </Link>
        )}
        {groups.map((g) => (
          <div key={g.category} className="v3-sheet-group">
            <span className="v3-sheet-heading">{g.category}</span>
            {g.items.map((item) => {
              const Icon = item.icon;
              return (
                <Link key={item.href} href={item.href} onClick={onClose} className="v3-sheet-item" aria-current={item.active ? "page" : undefined}>
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1">{item.label}</span>
                  {item.badge > 0 && <span className="v3-rail-badge v3-rail-badge--inline">{item.badge}</span>}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="v3-sheet-foot">
        {switchTo && (
          <Link href={switchTo.href} onClick={onClose} className="v3-sheet-item">
            <ArrowLeftRight className="h-4 w-4" /> Go to {switchTo.label}
          </Link>
        )}
        <div className="v3-sheet-who">
          <span className="v3-avatar" aria-hidden>
            {initials(name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="v3-owner-who">{name}</span>
            <span className="v3-owner-sub">{role}</span>
          </span>
          <button type="button" onClick={() => signOut()} className="v3-sheet-signout">
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
