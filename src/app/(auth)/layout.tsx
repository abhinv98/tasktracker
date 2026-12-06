// The frame around signing in and signing up: on a wide screen, what the app is on the left and the form on
// the right; on a phone, the form alone.
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const does: [string, string][] = [
    ["var(--accent-admin)", "Briefs, tasks and deliverables"],
    ["var(--accent-manager)", "Hiring, from application to offer"],
    ["var(--accent-employee)", "Client approvals and reports"],
  ];
  return (
    <div className="min-h-screen bg-[var(--bg-primary)] lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="hidden flex-col justify-between bg-[var(--bg-frame)] p-12 lg:flex">
        <img src="/ecultify.png" alt="Ecultify" className="h-10 w-auto self-start" />
        <div>
          <h1 className="max-w-[13ch] text-[40px] font-semibold leading-[1.05] tracking-[-0.02em] text-[var(--text-primary)]">
            The agency&apos;s work, in one place.
          </h1>
          <ul className="mt-8 flex flex-col gap-3">
            {does.map(([color, text]) => (
              <li key={text} className="flex items-center gap-3 text-[15px] text-[var(--text-secondary)]">
                <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color }} aria-hidden />
                {text}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-[12px] text-[var(--text-muted)]">For the Ecultify team and its clients.</p>
      </aside>
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}
