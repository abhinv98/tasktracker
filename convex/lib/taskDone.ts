/**
 * Whether a task's work is finished, as far as whoever does it is concerned: Done, or Client Approved (the
 * client has signed the content off and it waits to go live; Done is when it is live). Use it wherever a
 * task counts as open work, overdue, workload or completed by the person. Brief completion and what a
 * client is shown go by Done alone.
 */
export const isFinished = (status: string | null | undefined) => status === "done" || status === "client-approved";
