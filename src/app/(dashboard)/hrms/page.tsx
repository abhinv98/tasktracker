"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** The way in: everyone lands on the HRMS dashboard. */
export default function HrmsHome() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/hrms/dashboard");
  }, [router]);
  return null;
}
