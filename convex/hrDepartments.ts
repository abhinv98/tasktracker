import { query } from "./_generated/server";
import { nameOf, requireViewer, staffLine } from "./lib/hrms";

// Departments: the HR grouping (teams stay the grouping for work). Only the
// list for now, which attendance filters by; adding and editing them comes
// with the org chart.

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireViewer(ctx);
    const departments = await ctx.db.query("hrDepartments").collect();
    const line = await staffLine(ctx);
    return departments
      .map((d) => {
        const head = line.find((e) => e._id === d.headId);
        return {
          ...d,
          headName: head ? nameOf(head.user) : null,
          headcount: line.filter((e) => e.departmentId === d._id).length,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});
