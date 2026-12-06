"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, ConfirmModal, Select, useToast } from "@/components/ui";

// Giving a brief with no brand a brand: the suggested brand in one click, any other from a list, Undo on the toast
// for a few seconds. Who may, into which brands, and which briefs is the server's (briefs.brandSuggestions,
// briefs.moveBriefsToBrand); these only show what it offers.

export type BrandSuggestion = { brandId: Id<"brands">; brandName: string; reason: string };
type Move = { briefId: Id<"briefs">; brandId: Id<"brands"> };

/** How long the toast offers Undo. The server takes an undo for ten minutes after the move. */
const UNDO_SECONDS = 10;

/** Moves briefs one request at a time for the page, and says so in a toast that offers Undo. */
export function useMoveToBrand() {
  const moveBriefs = useMutation(api.briefs.moveBriefsToBrand);
  const undoMoves = useMutation(api.briefs.undoBriefBrandMoves);
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  async function move(moves: Move[], said: string) {
    if (busy || moves.length === 0) return;
    setBusy(true);
    try {
      await moveBriefs({ moves });
      toast("success", said, {
        label: "Undo",
        seconds: UNDO_SECONDS,
        onClick: () =>
          void undoMoves({ briefIds: moves.map((m) => m.briefId) }).then(
            () => toast("success", moves.length > 1 ? "Moved them back to No Brand" : "Moved it back to No Brand"),
            (err) => toast("error", err instanceof Error ? err.message : "Could not undo that")
          ),
      });
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Could not move that");
    } finally {
      setBusy(false);
    }
  }

  return { move, busy };
}

type Mover = ReturnType<typeof useMoveToBrand>;

/** On a brief with no brand: "Move to <suggested brand>" with why, and a list of the other brands they may use. */
export function MoveToBrandControls({
  briefId,
  title,
  suggestion,
  brands,
  mover,
  className = "",
}: {
  briefId: Id<"briefs">;
  title: string;
  suggestion: BrandSuggestion | null;
  brands: { _id: Id<"brands">; name: string }[];
  mover: Mover;
  className?: string;
}) {
  const others = brands.filter((b) => b._id !== suggestion?.brandId);
  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${className}`}>
      {suggestion && (
        <Button
          variant="secondary"
          title={suggestion.reason}
          disabled={mover.busy}
          onClick={() => mover.move([{ briefId, brandId: suggestion.brandId }], `Moved "${title}" to ${suggestion.brandName}.`)}
        >
          Move to {suggestion.brandName}
        </Button>
      )}
      {others.length > 0 && (
        <div className="w-[150px]">
          <Select
            value=""
            placeholder={suggestion ? "Other brand…" : "Move to brand…"}
            options={others.map((b) => ({ value: b._id, label: b.name }))}
            disabled={mover.busy}
            aria-label={`Move "${title}" to a brand`}
            onChange={(e) => {
              const brand = others.find((b) => b._id === e.target.value);
              if (brand) void mover.move([{ briefId, brandId: brand._id }], `Moved "${title}" to ${brand.name}.`);
            }}
          />
        </div>
      )}
      {suggestion && <span className="text-[12px] text-[var(--text-muted)]">{suggestion.reason}</span>}
    </div>
  );
}

/** At the top of the No Brand folder, when two or more of its briefs have a suggestion: moves them all, after one
 *  look at what goes where. */
export function MoveAllSuggested({
  items,
  mover,
}: {
  items: { briefId: Id<"briefs">; title: string; suggestion: BrandSuggestion }[];
  mover: Mover;
}) {
  const [asking, setAsking] = useState(false);
  if (items.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]">
      <span className="text-[12px] text-[var(--text-secondary)]">{items.length} of these have a suggested brand.</span>
      <Button variant="secondary" className="ml-auto" disabled={mover.busy} onClick={() => setAsking(true)}>
        Move {items.length} to their suggested brands
      </Button>
      <ConfirmModal
        open={asking}
        title={`Move ${items.length} briefs?`}
        message="Each goes to the brand suggested for it. The message that follows offers Undo."
        confirmLabel={`Move ${items.length}`}
        confirmingLabel="Moving…"
        onCancel={() => setAsking(false)}
        onConfirm={async () => {
          await mover.move(
            items.map((i) => ({ briefId: i.briefId, brandId: i.suggestion.brandId })),
            `Moved ${items.length} briefs to their suggested brands.`
          );
          setAsking(false);
        }}
      >
        <ul className="mt-3 max-h-[50vh] overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {items.map((i) => (
            <li key={i.briefId} className="py-1.5">
              <p className="text-[13px] text-[var(--text-primary)]">{i.title}</p>
              <p className="text-[12px] text-[var(--text-muted)]">
                To {i.suggestion.brandName}: {i.suggestion.reason}
              </p>
            </li>
          ))}
        </ul>
      </ConfirmModal>
    </div>
  );
}

/** On a brief's own page while it has no brand: the same controls, for whoever may move it. */
export function BriefBrandPicker({ briefId, title }: { briefId: Id<"briefs">; title: string }) {
  const offer = useQuery(api.briefs.brandSuggestions, { briefId });
  const mover = useMoveToBrand();
  const mine = offer?.briefs[0];
  if (!offer || !mine) return null;
  return <MoveToBrandControls briefId={briefId} title={title} suggestion={mine.suggestion} brands={offer.brands} mover={mover} />;
}
