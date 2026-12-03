"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ChevronDown, LogOut, Menu, Search, X } from "lucide-react";
import type { ShellProps } from "@/components/layout/Frame";
import { useNav } from "@/components/layout/nav";
import { NotificationsBell, RunningTimerPill, useTopBar } from "@/components/layout/TopBar";

// Version 2's frame, the framed sheet: the sidebar and a slim top bar share one
// tinted ground with no rule between them, and the page sits on a white sheet
// with a hairline edge, inset 8px from the window's right and bottom.
//
// Widths: sidebar 228 + sheet (fluid) + 8 inset = the window. The top bar is
// 48px and the sheet's bottom inset 8px, so a page sized calc(100vh - 3.5rem)
// for the old 56px bar still fits the sheet exactly.

export function Shell({ user, onSearch, children }: ShellProps) {
  const pathname = usePathname();
  const { groups, back } = useNav(user);
  const { title, switchTo, userName, roleLabel, signOut, notifications } = useTopBar(user);
  const [menuOpen, setMenuOpen] = useState(false);
  // Collapsed groups, not open ones, so a nav set swapped in later (Recruitment, HRMS) starts open.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // The phone menu closes on moving to another page (state that follows a prop, set while rendering).
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  function toggle(category: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  const close = () => setMenuOpen(false);

  return (
    <div className="v2-frame">
      {menuOpen && <div className="v2-scrim" onClick={close} aria-hidden />}
      <aside className="v2-side" data-open={menuOpen || undefined} aria-label="Navigation">
        <div className="v2-brand">
          <Link href="/dashboard" className="v2-brand-mark" onClick={close}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the same small logo file the current sidebar draws */}
            <img src="/ecultify.png" alt="Ecultify" />
          </Link>
          <button type="button" className="v2-icon-btn v2-only-fold" onClick={close} aria-label="Close menu">
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="v2-nav">
          {/* Leaving an area has to be the first thing you see. */}
          {back && (
            <Link href={back.href} onClick={close} className="v2-back">
              <ArrowLeft className="h-3.5 w-3.5" />
              {back.label}
            </Link>
          )}
          {switchTo && (
            <Link href={switchTo.href} onClick={close} className="v2-switch v2-only-fold">
              Go to {switchTo.label}
            </Link>
          )}
          {groups.map((group) => {
            const open = !collapsed.has(group.category);
            return (
              <div key={group.category} className="v2-group">
                <button
                  type="button"
                  onClick={() => toggle(group.category)}
                  aria-expanded={open}
                  className="v2-group-head"
                  data-active={(!open && group.hasActive) || undefined}
                >
                  <span>{group.category}</span>
                  <ChevronDown className="h-3 w-3" data-closed={!open || undefined} />
                </button>
                {open && (
                  <div className="v2-group-items">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={close}
                          className="v2-nav-item"
                          aria-current={item.active ? "page" : undefined}
                        >
                          <Icon className="v2-nav-icon" />
                          <span className="v2-nav-label">{item.label}</span>
                          {item.badge > 0 && <span className="v2-count">{item.badge}</span>}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div className="v2-account">
          <div className="min-w-0 flex-1">
            <p className="v2-account-name">{userName}</p>
            <p className="v2-account-role">{roleLabel}</p>
          </div>
          <button type="button" onClick={signOut} className="v2-signout" title="Sign out">
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      <div className="v2-main">
        <header className="v2-top">
          <button type="button" className="v2-icon-btn v2-only-fold" onClick={() => setMenuOpen(true)} aria-label="Open menu">
            <Menu className="h-4 w-4" />
          </button>
          <span className="v2-top-title">{title}</span>
          <button type="button" onClick={onSearch} className="v2-search" aria-label="Search">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="v2-search-text">Search briefs, tasks, people…</span>
            <kbd>⌘K</kbd>
          </button>
          <div className="v2-top-end">
            {switchTo && (
              <Link href={switchTo.href} className="v2-switch v2-only-wide">
                Go to {switchTo.label}
              </Link>
            )}
            <RunningTimerPill />
            <NotificationsBell notifications={notifications} />
          </div>
        </header>
        <main className="v2-sheet">{children}</main>
      </div>
    </div>
  );
}
