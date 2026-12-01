"use client";

import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { api } from "@/convex/_generated/api";
import { atLeast } from "@/convex/lib/hrmsRole";

/** The way in: HR and super admins go to People, everyone else to their own page. */
export default function HrmsHome() {
  const me = useQuery(api.hrms.me);
  const router = useRouter();
  useEffect(() => {
    if (me) router.replace(atLeast(me.role, "hr") ? "/hrms/people" : "/hrms/me");
  }, [me, router]);
  return null;
}
