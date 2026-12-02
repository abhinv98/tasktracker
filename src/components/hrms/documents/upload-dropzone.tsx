"use client";

import { Loader2, UploadCloud } from "lucide-react";
import {
  DragEvent,
  KeyboardEvent,
  ReactNode,
  RefObject,
  useId,
  useState,
} from "react";

import { Progress } from "@/components/hrms/ui/progress";
import { cn } from "@/lib/hrms/utils";

/**
 * A drop target that is also a button. Drag files onto it, click it, or
 * focus it and press Enter. While an upload is running it shows the
 * progress bar instead of the prompt so there is never a dead moment.
 */
export function UploadDropzone({
  onFiles,
  accept,
  multiple = true,
  disabled,
  progress,
  label = "Drop files here or click to choose",
  hint,
  inputRef,
  className,
  children,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  /** 0–100 while uploading; null/undefined when idle. */
  progress?: number | null;
  label?: string;
  hint?: ReactNode;
  /** Lets a parent open the picker from elsewhere (an empty state, say). */
  inputRef?: RefObject<HTMLInputElement | null>;
  className?: string;
  children?: ReactNode;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);
  const busy = progress != null;
  const inert = disabled || busy;

  function pick(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    onFiles(multiple ? files : files.slice(0, 1));
  }

  function open() {
    if (inert) return;
    (inputRef?.current ?? document.getElementById(id))?.click();
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (inert) return;
    pick(event.dataTransfer.files);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  }

  return (
    <div
      role="button"
      tabIndex={inert ? -1 : 0}
      aria-disabled={inert || undefined}
      aria-label={label}
      onClick={open}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        e.preventDefault();
        if (!inert) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cn(
        "flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-card px-4 py-5 text-center transition-colors duration-150 outline-none",
        "hover:border-[var(--border-strong)] hover:bg-muted/40 focus-visible:border-[var(--border-strong)]",
        dragging && "border-primary bg-primary-subtle",
        inert &&
          "cursor-default opacity-70 hover:border-border hover:bg-transparent",
        className,
      )}
    >
      <input
        id={id}
        ref={inputRef}
        type="file"
        className="sr-only"
        accept={accept}
        multiple={multiple}
        disabled={inert}
        tabIndex={-1}
        onChange={(e) => {
          pick(e.target.files);
          e.target.value = "";
        }}
      />
      {busy ? (
        <div className="w-full max-w-xs space-y-2">
          <div className="flex items-center justify-center gap-2 text-sm">
            <Loader2
              className="size-4 animate-spin text-muted-foreground"
              aria-hidden
            />
            Uploading… <span className="tabular-nums">{progress}%</span>
          </div>
          <Progress value={progress} aria-label="Upload progress" />
        </div>
      ) : (
        <>
          <UploadCloud
            className={cn(
              "size-5 text-muted-foreground transition-transform duration-200",
              dragging && "-translate-y-0.5 text-primary-ink",
            )}
            aria-hidden
          />
          <div className="text-sm font-medium">
            {dragging ? "Release to upload" : label}
          </div>
          {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
          {children}
        </>
      )}
    </div>
  );
}
