"use client";

import { useId, type ReactNode } from "react";
import { Button } from "./Button";
import { Textarea } from "./Textarea";

/**
 * The box a reviewer writes requested changes in, wherever changes are asked
 * for: a labelled note of several lines that grows with what is typed (then
 * scrolls), line breaks kept, and a Send that stays off while it is empty and
 * busy while it sends. The draft lives in the parent, so closing and
 * reopening the form keeps it.
 */
export function ChangeRequestForm({
  value,
  onChange,
  onSend,
  onCancel,
  sendLabel = "Send back for changes",
  sendDisabled = false,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Gets the note with only its ends trimmed. Return the promise so the button stays busy. */
  onSend: (note: string) => Promise<unknown> | void;
  onCancel: () => void;
  sendLabel?: string;
  /** Something else the send waits on, such as a required new deadline. */
  sendDisabled?: boolean;
  /** Fields under the note, such as a new deadline. */
  children?: ReactNode;
}) {
  const id = useId();
  const empty = !value.trim();
  return (
    <div className="flex flex-col gap-2 w-full min-w-0">
      <Textarea
        id={id}
        label="What needs to change, and what exactly to rework"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={5}
        autoFocus
        className="field-sizing-content max-h-[320px]"
      />
      {children}
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          disabled={empty || sendDisabled}
          title={empty ? "Write what needs to change first" : undefined}
          onClick={() => onSend(value.trim())}
        >
          {sendLabel}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
