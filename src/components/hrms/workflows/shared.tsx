"use client";
import { Button } from "@/components/hrms/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/hrms/ui/dialog";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { ReactNode, useState } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/hrms/utils";
export async function perform(
  action: () => Promise<unknown>,
  message = "Saved.",
) {
  try {
    await action();
    toast.success(message);
    return true;
  } catch (e) {
    toast.error(errorText(e, "Could not save. Please try again."));
    return false;
  }
}
export function ActionButton({
  action,
  children,
  message,
  variant = "outline",
  disabled = false,
}: {
  action: () => Promise<unknown>;
  children: ReactNode;
  message?: string;
  variant?: "outline" | "default" | "ghost" | "destructive";
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={busy || disabled}
      onClick={async () => {
        setBusy(true);
        await perform(action, message);
        setBusy(false);
      }}
    >
      {busy ? "Saving…" : children}
    </Button>
  );
}
export function Field({
  label,
  value,
  onChange,
  type = "text",
  required = false,
  min,
  max,
  step,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  min?: string | number;
  max?: string | number;
  step?: string | number;
}) {
  return (
    <Label className="grid gap-2 text-sm">
      {label}
      <Input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        min={min}
        max={max}
        step={step}
      />
    </Label>
  );
}
export function SelectField({
  label,
  value,
  onChange,
  options,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  required?: boolean;
}) {
  return (
    <Label className="grid gap-2 text-sm">
      {label}
      <select
        className="h-[2rem] w-full rounded-lg border border-input bg-[var(--bg-input)] px-2.5 text-sm text-foreground"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Label>
  );
}
export function Editor({
  title,
  description,
  children,
  open,
  onOpenChange,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {description ?? "Review the details and save your changes."}
          </DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
