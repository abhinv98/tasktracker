"use client";

import { Frame, type ShellProps } from "@/components/layout/Frame";

/** Version 1's frame around every page. For now the current frame, unchanged. */
export function Shell(props: ShellProps) {
  return <Frame {...props} />;
}
