"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { useUiLab } from "@/lib/uiLab";
import * as Current from "@/components/dashboard/current/Dashboard";
import * as V1 from "@/components/ui-lab/v1/Dashboard";
import * as V2 from "@/components/ui-lab/v2/Dashboard";
import * as V3 from "@/components/ui-lab/v3/Dashboard";

// The dashboard each UI lab version draws (staging only, see lib/uiLab).
const VERSIONS = { current: Current, v1: V1, v2: V2, v3: V3 };

export default function DashboardPage() {
  const user = useQuery(api.users.getCurrentUser);
  const { AdminDashboard, EmployeeDashboard, ReviewerDashboard } = VERSIONS[useUiLab()];
  // Two components, not an `if` around hooks: a role change then remounts
  // instead of changing the hook count mid-render.
  if (user?.isReviewer === true) return <ReviewerDashboard firstName={(user.name ?? "").split(" ")[0]} email={user.email} />;
  return user?.role === "admin" ? <AdminDashboard /> : <EmployeeDashboard />;
}
