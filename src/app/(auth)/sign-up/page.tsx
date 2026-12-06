"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, Suspense } from "react";
import { useQuery } from "convex/react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { Button, Input, Skeleton } from "@/components/ui";
import { plainMessage } from "@/components/ui/Toast";

// The card and its head, as on sign-in: border only, the logo only where the left-hand panel (which carries
// it) is not shown, then a 22px heading and the line under it.
const card = "rounded-xl border border-[var(--border)] bg-white p-8";

function Head({ note }: { note?: React.ReactNode }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- the same plain logo as sign-in */}
      <img src="/ecultify.png" alt="Ecultify" className="mb-6 h-8 w-auto lg:hidden" />
      <h2 className="text-[22px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
        Create your account
      </h2>
      {note && <p className="mb-6 mt-1 text-[14px] text-[var(--text-secondary)]">{note}</p>}
    </>
  );
}

/** While the invite is checked: the head, then quiet bars where the line and the first field will be. */
function Waiting() {
  return (
    <div className={card}>
      <Head />
      <span role="status" className="sr-only">Loading</span>
      <Skeleton className="mb-6 mt-2 h-[14px] w-[60%]" />
      <Skeleton className="h-control w-full rounded-control" />
    </div>
  );
}

function SignUpForm() {
  const { signIn } = useAuthActions();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const inviteToken = searchParams.get("invite");
  const invite = useQuery(
    api.users.getInviteByToken,
    inviteToken ? { token: inviteToken } : "skip"
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const form = e.currentTarget;
    const formData = new FormData(form);
    formData.set("flow", "signUp");

    // The server checks the invite by its token and its email.
    if (inviteToken) formData.set("invite", inviteToken);
    if (invite?.email) {
      formData.set("email", invite.email);
    }
    if (invite?.name) {
      formData.set("name", invite.name);
    }

    try {
      await signIn("password", formData);
      router.push("/");
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.toLowerCase().includes("already exists")) {
        // Account exists — try signing in instead
        try {
          formData.set("flow", "signIn");
          await signIn("password", formData);
          router.push("/");
          router.refresh();
          return;
        } catch (signInErr) {
          setError("Account already exists. Please sign in with your existing password.");
          setIsSubmitting(false);
          return;
        }
      }
      setError(plainMessage(msg));
      setIsSubmitting(false);
    }
  }

  // Accounts are by invite only (convex/auth.ts refuses the rest), so
  // without a working invite there is no form to fill in.
  if (inviteToken && invite === undefined) {
    return <Waiting />;
  }
  if (!inviteToken || invite === null) {
    return (
      <div className={card}>
        <Head />
        <p className="mt-1 text-[14px] text-[var(--text-primary)] mb-2">
          {inviteToken ? "This invite link has been used or is no longer valid." : "Accounts are by invite only."}
        </p>
        <p className="text-[13px] text-[var(--text-secondary)] mb-6">Ask an admin to send you an invite link.</p>
        <a
          href="/sign-in"
          className="block text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-center transition-colors"
        >
          Already have an account? Sign in
        </a>
      </div>
    );
  }

  return (
    <div className={card}>
      <Head note={invite ? "Complete your account setup" : "Create your account"} />

      {invite && (
        <div className="mb-4 rounded-lg bg-[var(--accent-admin)]/8 border border-[var(--accent-admin)]/20 px-4 py-3">
          <p className="text-[13px] font-medium text-[var(--accent-admin-text)]">
            You&apos;ve been invited to join as{" "}
            <span className="capitalize">{invite.role}</span>
          </p>
        </div>
      )}

      <form method="post" onSubmit={handleSubmit} className="flex flex-col gap-4">
        <Input
          label="Name"
          name="name"
          type="text"
          placeholder="Your name"
          required
          {...(invite?.name
            ? { value: invite.name, readOnly: true, className: "bg-[var(--bg-secondary)] cursor-not-allowed" }
            : {}
          )}
        />
        <Input
          label="Email"
          name="email"
          type="email"
          placeholder="you@example.com"
          required
          {...(invite?.email
            ? { value: invite.email, readOnly: true, className: "bg-[var(--bg-secondary)] cursor-not-allowed" }
            : {}
          )}
        />
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="password"
            className="font-medium text-[13px] text-[var(--text-secondary)]"
          >
            Password
          </label>
          <div className="relative">
            <input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              placeholder="Min 8 characters"
              required
              minLength={8}
              className="w-full bg-[var(--bg-input)] border border-[var(--border)] rounded-lg text-[var(--text-primary)] text-[15px] px-3 py-2 pr-10 placeholder:text-[var(--text-disabled)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-admin)] focus:ring-offset-1 focus:ring-offset-white transition-all duration-150"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              // A 24px square 4px inside the 32px field, so its corners are the field's 10px less 4px.
              className="absolute right-[4px] top-1/2 -translate-y-1/2 inline-flex h-[24px] w-[24px] items-center justify-center rounded-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              title={showPassword ? "Hide password" : "Show password"}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
        <input name="flow" type="hidden" value="signUp" />

        {error && (
          <p className="text-[13px] text-[var(--danger)]">
            {error}
          </p>
        )}

        <Button
          type="submit"
          variant="primary"
          className="w-full flex items-center justify-center gap-2"
          disabled={isSubmitting}
        >
          {isSubmitting ? (
            <>
              Signing up
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            </>
          ) : (
            "Sign Up"
          )}
        </Button>

        <a
          href="/sign-in"
          className="text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-center transition-colors"
        >
          Already have an account? Sign in
        </a>
      </form>
    </div>
  );
}

export default function SignUpPage() {
  return (
    <Suspense fallback={<Waiting />}>
      <SignUpForm />
    </Suspense>
  );
}
