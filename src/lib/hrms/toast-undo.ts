import { toast } from "sonner";

/**
 * Confirm-by-undo. Show the outcome as a toast with an Undo button for a few
 * seconds instead of asking "are you sure?" beforehand. The `undo` callback
 * runs the compensating mutation; anything it throws is surfaced as an error
 * toast.
 *
 *   await decide({ id, approve: true });
 *   toastUndo("Approved.", () => reopen({ id }));
 */
export function toastUndo(
  message: string,
  undo: () => Promise<unknown> | unknown,
  options: { description?: string; duration?: number } = {},
) {
  toast.success(message, {
    description: options.description,
    duration: options.duration ?? 6000,
    action: {
      label: "Undo",
      onClick: async () => {
        try {
          await undo();
          toast("Undone.");
        } catch (error) {
          toast.error(
            error instanceof Error ? error.message : "Could not undo.",
          );
        }
      },
    },
  });
}
