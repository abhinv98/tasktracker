"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/hrms/ui/select";
import { cn } from "@/lib/hrms/utils";

export type SelectOption = { value: string; label: string };

/**
 * Thin wrapper over the Base UI select so forms can pass a plain
 * `{value, label}` list and a string setter.
 */
export function AppSelect({
  value,
  onChange,
  options,
  placeholder = "Select…",
  className,
  disabled,
  id,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
}) {
  const items = Object.fromEntries(options.map((o) => [o.value, o.label]));

  return (
    <Select
      items={items}
      value={value ?? ""}
      disabled={disabled}
      onValueChange={(next) => onChange(String(next))}
    >
      <SelectTrigger id={id} className={cn("w-full", className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
