"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { Doc } from "@/convex/_generated/dataModel";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

/** What the dashboard layout hands to the frame around every page, the current one or a UI lab Shell. */
export type ShellProps = {
  /** The signed-in person: never a client, a deactivated login or still loading. */
  user: Doc<"users">;
  /** Opens the ⌘K search. */
  onSearch: () => void;
  /** The page. */
  children: React.ReactNode;
};

/** The app's frame: the sidebar, the top bar and the page beside them. */
export function Frame({ user, onSearch, children }: ShellProps) {
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // The phone menu closes on moving to another page (set while rendering, as
  // React's docs advise for state that follows a prop, rather than in an effect).
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setSidebarOpen(false);
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-primary)]">
      <Sidebar user={user} open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0 ml-0 md:ml-60">
        <TopBar
          user={user}
          onMenuToggle={() => setSidebarOpen(!sidebarOpen)}
          onSearchClick={onSearch}
        />
        <main className="flex-1 overflow-auto min-h-0">{children}</main>
      </div>
    </div>
  );
}
