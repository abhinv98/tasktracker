"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useConvex } from "convex/react";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { BriefcaseBusiness, Eye, EyeOff, Loader2, ShieldCheck, UserRound, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { Button, Input } from "@/components/ui";

// What someone signs in as. It is a statement, not a grant: the account decides what they may do, and a
// choice that is not the account's own is refused after the password is checked, with the right one named.
type As = "admin" | "manager" | "employee";
const WAYS: { key: As; name: string; who: string; icon: LucideIcon }[] = [
  { key: "admin", name: "Admin", who: "Super admins", icon: ShieldCheck },
  { key: "manager", name: "Brand Manager", who: "Managers, HR and accounts", icon: BriefcaseBusiness },
  { key: "employee", name: "Employee", who: "Team members", icon: UserRound },
];
const nameOf = (as: As) => WAYS.find((w) => w.key === as)!.name;
/** Which of the three an account is. Null for a client or an outside reviewer: they have no choice to match. */
const wayOf = (u: Doc<"users">): As | null =>
  u.role === "client" || u.isReviewer === true ? null : u.isSuperAdmin === true ? "admin" : u.role === "admin" ? "manager" : "employee";

// The last choice is kept in this browser, so next time it is already made.
const KEPT = "sign-in-as";
const listen = (changed: () => void) => {
  window.addEventListener("storage", changed);
  window.addEventListener(KEPT, changed);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener(KEPT, changed);
  };
};
const kept = (): As => {
  const v = localStorage.getItem(KEPT);
  return v === "admin" || v === "manager" ? v : "employee";
};
function keep(as: As) {
  localStorage.setItem(KEPT, as);
  window.dispatchEvent(new Event(KEPT));
}

export default function SignInPage() {
  const { signIn, signOut } = useAuthActions();
  const convex = useConvex();
  const router = useRouter();
  const as = useSyncExternalStore(listen, kept, (): As => "employee");
  const [step, setStep] = useState<"signIn" | "signUp">("signIn");
  const [error, setError] = useState<string | null>(null);
  const [showForgot, setShowForgot] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    const form = e.currentTarget;
    const formData = new FormData(form);

    try {
      await signIn("password", formData);
      if (step === "signIn") {
        // The session takes a moment to reach the server's side of the connection: ask until it answers.
        let me: Doc<"users"> | null = null;
        for (let tries = 0; tries < 20 && !me; tries++) {
          me = await convex.query(api.users.getCurrentUser, {});
          if (!me) await new Promise((r) => setTimeout(r, 150));
        }
        const theirs = me ? wayOf(me) : null;
        if (theirs && theirs !== as) {
          await signOut();
          keep(theirs);
          setError(`This is ${theirs === "manager" ? "a Brand Manager" : theirs === "admin" ? "an Admin" : "an Employee"} account, so ${nameOf(theirs)} is now selected above. Sign in again.`);
          setIsSubmitting(false);
          return;
        }
      }
      router.push("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
      setIsSubmitting(false);
    }
  }

  return (
    <div className="rounded-xl border border-[var(--border)] bg-white p-8">
      {/* The logo here only where the left-hand panel, which carries it, is not shown. */}
      <img src="/ecultify.png" alt="Ecultify" className="mb-6 h-8 w-auto lg:hidden" />
      <h2 className="text-[22px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
        {step === "signIn" ? "Sign in" : "Create your account"}
      </h2>
      <p className="mb-6 mt-1 text-[14px] text-[var(--text-secondary)]">
        {step === "signIn" ? "Choose what you are signing in as, then enter your details." : "Your role is set by an admin once you are in."}
      </p>

      {step === "signIn" && (
        <div role="radiogroup" aria-label="Sign in as" className="mb-5 grid grid-cols-3 gap-2">
          {WAYS.map((w) => {
            const on = as === w.key;
            return (
              <button
                key={w.key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  keep(w.key);
                  setError(null);
                }}
                className={`flex flex-col items-start gap-2 rounded-lg border p-2.5 text-left transition-colors ${
                  on ? "border-[var(--text-primary)] bg-[var(--bg-primary)]" : "border-[var(--border)] hover:border-[var(--border-strong)]"
                }`}
              >
                <span
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md ${
                    on ? "bg-[var(--accent-admin)] text-white" : "bg-[var(--bg-primary)] text-[var(--text-muted)]"
                  }`}
                >
                  <w.icon className="h-4 w-4" aria-hidden />
                </span>
                <span>
                  <span className="block text-[13px] font-semibold leading-tight text-[var(--text-primary)]">{w.name}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">{w.who}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <form method="post" onSubmit={handleSubmit} className="flex flex-col gap-4">
        {step === "signUp" && (
          <Input
            label="Name"
            name="name"
            type="text"
            placeholder="Your name"
            required
          />
        )}
        <Input
          label="Email"
          name="email"
          type="email"
          placeholder="you@example.com"
          required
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
              placeholder={step === "signUp" ? "Min 8 characters" : "Your password"}
              required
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
        <input name="flow" type="hidden" value={step} />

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
              {step === "signIn" ? "Signing in" : "Signing up"}
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
            </>
          ) : (
            step === "signIn" ? `Sign in as ${nameOf(as)}` : "Sign up"
          )}
        </Button>

        {step === "signIn" && (
          <button
            type="button"
            onClick={() => setShowForgot(!showForgot)}
            className="text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            Forgot your password?
          </button>
        )}

        {showForgot && (
          <p className="text-[12px] text-[var(--text-secondary)] bg-[var(--bg-secondary)] rounded-lg px-3 py-2">
            Please contact your administrator to reset your password.
          </p>
        )}

        <button
          type="button"
          onClick={() => {
            setStep(step === "signIn" ? "signUp" : "signIn");
            setShowForgot(false);
          }}
          className="text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          {step === "signIn" ? "Don't have an account? Sign up" : "Already have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
