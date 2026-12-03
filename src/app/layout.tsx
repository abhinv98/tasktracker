import type { Metadata } from "next";
import { ConvexClientProvider } from "@/components/providers/ConvexClientProvider";
import { UiLabSwitcher } from "@/lib/uiLab";
import "./globals.css";

/* No web fonts: like the Claude desktop app, the interface uses the system
   face (SF Pro on a Mac, Segoe UI on Windows). See --font-body. */

export const metadata: Metadata = {
  title: "The Ecultify",
  description: "Hierarchical RBAC task tracking application",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" style={{ colorScheme: "light" }}>
      <body className="antialiased bg-[#f6f6f5] text-[#171717]">
        <ConvexClientProvider>{children}</ConvexClientProvider>
        {/* Only on the staging copy (NEXT_PUBLIC_STAGING in its .env.local), so nobody takes it for the live app. The UI lab switch sits just above it. */}
        {process.env.NEXT_PUBLIC_STAGING && (
          <div className="pointer-events-none fixed bottom-2 left-1/2 z-[1000] -translate-x-1/2 rounded-full bg-[#171717] px-3 py-1 text-xs text-white">
            Staging copy. Nothing here reaches the live app.
            <UiLabSwitcher />
          </div>
        )}
      </body>
    </html>
  );
}
