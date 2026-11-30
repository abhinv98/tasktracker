import { PageHeader } from "@/components/ui/PageHeader";
import { InterviewSlots } from "@/components/recruitment/InterviewBooking";

/** "My interview slots": reached from Your interviews on the dashboard; HR open anyone's with ?user=. */
export default async function InterviewSlotsPage({ searchParams }: { searchParams: Promise<{ user?: string }> }) {
  const { user } = await searchParams;
  return (
    <div className="p-4 sm:p-8">
      <PageHeader title="Interview slots" subtitle="Free times candidates can book an interview in." />
      <InterviewSlots userId={user} />
    </div>
  );
}
