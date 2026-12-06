"use client";

import { useParams } from "next/navigation";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { DocumentPrintView } from "@/components/finance/DocumentPrintView";
import { Loader2 } from "lucide-react";

export default function PrintQuotationPage() {
  const params = useParams<{ id: string }>();
  // Quotations are super admins' only: the server refuses anyone else, so nobody else asks for one.
  // getCurrentUser answers null until the sign-in is attached, so wait for that before refusing.
  const { isLoading: authLoading } = useConvexAuth();
  const me = useQuery(api.users.getCurrentUser);
  const allowed = me?.isSuperAdmin === true;
  const quotation = useQuery(api.quotations.getQuotation, allowed ? { quotationId: params.id as Id<"quotations"> } : "skip");
  const agency = useQuery(api.agencyProfile.getAgencyProfile, allowed ? {} : "skip");

  if (!authLoading && me !== undefined && !allowed) {
    return (
      <div className="min-h-screen flex items-center justify-center text-[13px] text-[#57534e]">
        Only super admins can open quotations.
      </div>
    );
  }
  if (quotation === undefined || agency === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[#a8a29e]" />
      </div>
    );
  }
  if (!quotation || !agency) {
    return (
      <div className="min-h-screen flex items-center justify-center text-[13px] text-[#57534e]">
        {!agency ? "Set up the agency profile first." : "Quotation not found."}
      </div>
    );
  }

  return (
    <DocumentPrintView
      agency={agency}
      doc={{
        kind: "QUOTATION",
        number: quotation.quoteNumber,
        date: quotation.createdAt,
        dueOrValidLabel: "Valid until",
        dueOrValidDate: quotation.validUntil,
        projectName: quotation.projectName,
        brandName: quotation.brandName,
        lineItems: quotation.lineItems,
        gstPercent: quotation.gstPercent,
        subtotal: quotation.subtotal,
        taxAmount: quotation.taxAmount,
        total: quotation.total,
        notes: quotation.notes,
      }}
    />
  );
}
