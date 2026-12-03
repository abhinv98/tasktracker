"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowLeftRight, ChevronDown, Menu, Search, X } from "lucide-react";
import type { ShellProps } from "@/components/layout/Frame";
import { useNav } from "@/components/layout/nav";
import { NotificationsBell, RunningTimerPill, useTopBar } from "@/components/layout/TopBar";

// Version 1, "Morning brief": an open plane. The labelled sidebar sits on the
// page ground with its groups as quiet headings; there is no bar across the
// top. Search, the running timer and the bell sit at the head of the sidebar,
// the HRMS switch and the account at its foot. On a phone the sidebar folds
// into a 48px bar (menu, page name, bell) whose menu opens a full-screen sheet.

export function Shell({ user, onSearch, children }: ShellProps) {
  const pathname = usePathname();
  const bar = useTopBar(user);
  const [open, setOpen] = useState(false);
  // The phone sheet closes on moving to another page (state that follows a prop, set while rendering).
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setOpen(false);
  }

  return (
    <div className="v1-shell">
      {/* Phone: the fold */}
      <header className="v1-phonebar">
        <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" className="v1-iconbtn">
          <Menu className="h-[18px] w-[18px]" />
        </button>
        <span className="v1-phonebar-title">{bar.title}</span>
        <NotificationsBell notifications={bar.notifications} />
      </header>

      <aside className={`v1-side ${open ? "is-open" : ""}`} aria-label="Navigation">
        <SideContent user={user} bar={bar} onSearch={onSearch} onClose={() => setOpen(false)} />
      </aside>

      <main className="v1-main">{children}</main>
    </div>
  );
}

function SideContent({
  user,
  bar,
  onSearch,
  onClose,
}: {
  user: ShellProps["user"];
  bar: ReturnType<typeof useTopBar>;
  onSearch: () => void;
  onClose: () => void;
}) {
  const { groups, back } = useNav(user);
  // Collapsed groups, not open ones, so a nav set swapped in later (Recruitment, HRMS) starts open.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (cat: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  const initial = (bar.userName.trim()[0] ?? "?").toUpperCase();

  return (
    <>
      <div className="v1-side-head">
        <Link href="/dashboard" className="v1-mark" aria-label="Ecultify, dashboard">
          {/* The same wordmark file the current sidebar shows. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/ecultify.png" alt="Ecultify" />
        </Link>
        <span className="v1-bell">
          <NotificationsBell notifications={bar.notifications} />
        </span>
        <button type="button" onClick={onClose} aria-label="Close menu" className="v1-iconbtn v1-only-phone">
          <X className="h-[18px] w-[18px]" />
        </button>
      </div>

      <div className="v1-side-tools">
        <button
          type="button"
          onClick={() => {
            onClose();
            onSearch();
          }}
          className="v1-search"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="flex-1 text-left">Search</span>
          <kbd>⌘K</kbd>
        </button>
        <RunningTimerPill />
      </div>

      <nav className="v1-nav">
        {back && (
          <Link href={back.href} onClick={onClose} className="v1-back">
            <ArrowLeft className="h-3.5 w-3.5" />
            {back.label}
          </Link>
        )}
        {groups.map((group) => {
          const isOpen = !collapsed.has(group.category);
          return (
            <div key={group.category} className="v1-group">
              <button
                type="button"
                onClick={() => toggle(group.category)}
                aria-expanded={isOpen}
                className={`v1-group-head ${group.hasActive && !isOpen ? "has-active" : ""}`}
              >
                <span>{group.category}</span>
                <ChevronDown className={`h-3 w-3 v1-chev ${isOpen ? "" : "-rotate-90"}`} />
              </button>
              {isOpen &&
                group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={onClose}
                      aria-current={item.active ? "page" : undefined}
                      className={`v1-item ${item.active ? "is-active" : ""}`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="flex-1 truncate">{item.label}</span>
                      {item.badge > 0 && <span className="v1-count">{item.badge}</span>}
                    </Link>
                  );
                })}
            </div>
          );
        })}
      </nav>

      <div className="v1-side-foot">
        {bar.switchTo && (
          <Link href={bar.switchTo.href} onClick={onClose} className="v1-item v1-switch">
            <ArrowLeftRight className="h-4 w-4 shrink-0" />
            <span className="flex-1">Go to {bar.switchTo.label}</span>
          </Link>
        )}
        <div className="v1-me">
          <span className="v1-avatar" aria-hidden>
            {initial}
          </span>
          <span className="min-w-0 flex-1">
            <span className="v1-me-name">{bar.userName}</span>
            <span className="v1-me-role">
              {bar.roleLabel}
              <button type="button" onClick={bar.signOut} className="v1-signout">
                Sign out
              </button>
            </span>
          </span>
        </div>
      </div>
    </>
  );
}
