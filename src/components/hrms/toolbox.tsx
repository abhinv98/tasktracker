"use client";

import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { Check, ChevronDown, LucideIcon } from "lucide-react";
import {
  createContext,
  ReactElement,
  ReactNode,
  useContext,
  useState,
} from "react";

import { Button } from "@/components/hrms/ui/button";
import { Kbd } from "@/components/hrms/ui/kbd";
import { cn } from "@/lib/hrms/utils";

/**
 * A Toolbox is a small tray attached beneath the control that opened it. It
 * holds the "and also…" options that would otherwise crowd a toolbar: the
 * secondary verbs behind a button, the filters for a column, the quick edits
 * for a row. Narrower and denser than a dialog, and it never takes the person
 * away from the page for longer than one decision.
 */

const ToolboxContext = createContext<{ close: () => void }>({
  close: () => {},
});

export function useToolbox() {
  return useContext(ToolboxContext);
}

export function Toolbox({
  trigger,
  title,
  description,
  children,
  align = "start",
  side = "bottom",
  sideOffset = 6,
  width = "w-64",
  className,
  open: controlledOpen,
  onOpenChange,
  nativeButton,
}: {
  trigger: ReactElement;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  /** Tailwind width class. */
  width?: string;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Pass `false` when the trigger renders something other than a <button>. */
  nativeButton?: boolean;
}) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlledOpen ?? uncontrolled;
  const setOpen = (next: boolean) => {
    setUncontrolled(next);
    onOpenChange?.(next);
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        data-slot="toolbox-trigger"
        render={trigger}
        nativeButton={nativeButton}
      />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          align={align}
          side={side}
          sideOffset={sideOffset}
          className="isolate z-50"
          data-hrms=""
        >
          <PopoverPrimitive.Popup
            data-slot="toolbox"
            className={cn(
              "flex origin-(--transform-origin) flex-col gap-0.5 rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-border outline-hidden transition-[opacity,scale] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
              width,
              className,
            )}
          >
            <ToolboxContext.Provider value={{ close: () => setOpen(false) }}>
              {(title || description) && (
                <div className="px-2 pt-1.5 pb-1">
                  {title && (
                    <PopoverPrimitive.Title className="text-xs font-semibold">
                      {title}
                    </PopoverPrimitive.Title>
                  )}
                  {description && (
                    <PopoverPrimitive.Description className="text-xs text-muted-foreground">
                      {description}
                    </PopoverPrimitive.Description>
                  )}
                </div>
              )}
              {children}
            </ToolboxContext.Provider>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function ToolboxItem({
  icon: Icon,
  label,
  hint,
  shortcut,
  active,
  checked,
  disabled,
  destructive,
  onSelect,
  closeOnSelect = true,
  className,
}: {
  icon?: LucideIcon;
  label: ReactNode;
  hint?: ReactNode;
  shortcut?: string;
  /** Marks the single current choice; uses the amber selection treatment. */
  active?: boolean;
  /** For lists where several items can be on at once; renders a checkbox instead. */
  checked?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  onSelect?: () => void;
  closeOnSelect?: boolean;
  className?: string;
}) {
  const { close } = useToolbox();
  return (
    <button
      type="button"
      disabled={disabled}
      role={checked === undefined ? undefined : "menuitemcheckbox"}
      aria-checked={checked}
      aria-pressed={checked === undefined ? active : undefined}
      onClick={() => {
        onSelect?.();
        if (closeOnSelect) close();
      }}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none transition-colors duration-150 hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50",
        destructive &&
          "text-destructive hover:bg-destructive/10 focus-visible:bg-destructive/10",
        active && "bg-primary-subtle text-primary-ink hover:bg-primary-subtle",
        className,
      )}
    >
      {checked !== undefined && (
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
            checked
              ? "border-primary bg-primary text-primary-foreground"
              : "border-input",
          )}
          aria-hidden
        >
          {checked && <Check className="size-3" />}
        </span>
      )}
      {Icon && (
        <Icon
          className={cn(
            "size-4 shrink-0",
            !active && !destructive && "text-muted-foreground",
          )}
          aria-hidden
        />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      {shortcut && <Kbd>{shortcut}</Kbd>}
      {active && <Check className="size-3.5 shrink-0" aria-hidden />}
    </button>
  );
}

export function ToolboxSection({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ToolboxSeparator() {
  return <div role="separator" className="my-1 h-px bg-border" />;
}

/** Padded region for inputs and other non-item content. */
export function ToolboxBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("space-y-2 p-1.5", className)}>{children}</div>;
}

export function ToolboxFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mt-1 flex items-center justify-end gap-1.5 border-t px-1.5 pt-1.5 pb-0.5",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A primary action with its secondary verbs attached in a Toolbox. The main
 * half does the obvious thing on one click; the chevron opens the rest.
 */
export function SplitButton({
  children,
  menu,
  menuTitle,
  menuWidth,
  variant = "default",
  size = "default",
  className,
  ...buttonProps
}: React.ComponentProps<typeof Button> & {
  menu: ReactNode;
  menuTitle?: ReactNode;
  menuWidth?: string;
}) {
  return (
    <div className={cn("inline-flex", className)} role="group">
      <Button
        variant={variant}
        size={size}
        className="rounded-r-none"
        {...buttonProps}
      >
        {children}
      </Button>
      <Toolbox
        title={menuTitle}
        width={menuWidth}
        align="end"
        trigger={
          <Button
            variant={variant}
            size={size}
            className={cn(
              "rounded-l-none px-1.5",
              variant === "outline" || variant === "secondary"
                ? "-ml-px"
                : "border-l border-l-primary-foreground/15",
            )}
            aria-label="More options"
          >
            <ChevronDown className="size-4" aria-hidden />
          </Button>
        }
      >
        {menu}
      </Toolbox>
    </div>
  );
}

/**
 * A strip of quick actions attached to the bottom of a Card. Carries the
 * `card-footer` slot so the Card drops its bottom padding and the tray sits
 * flush against the edge.
 */
export function CardTray({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        // mt-auto pins the tray to the bottom edge even when a grid stretches
        // the card taller than its content.
        "mt-auto flex flex-wrap items-center gap-1 rounded-b-xl border-t bg-muted/40 px-2 py-1.5",
        className,
      )}
    >
      {children}
    </div>
  );
}
