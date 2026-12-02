"use client";

import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/hrms/ui/button";
import { cn } from "@/lib/hrms/utils";

export function CopyButton({
  value,
  label,
  className,
}: {
  value: string;
  /** What is being copied, for the accessible name: "Copy email". */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy to the clipboard.");
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      onClick={copy}
      className={cn("text-muted-foreground", className)}
    >
      {copied ? (
        <Check className="text-success-ink" aria-hidden />
      ) : (
        <Copy aria-hidden />
      )}
      <span className="sr-only">{copied ? "Copied" : `Copy ${label}`}</span>
    </Button>
  );
}
