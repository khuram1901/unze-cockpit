"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "./supabase";

// Domestic-staff logins belong on /days-off and nowhere else. In the root layout so it covers every page,
// present and future. This is only the redirect: middleware.ts and the database refuse the data.
const ALLOWED = ["/days-off", "/login", "/change-password", "/auth/callback", "/forgot-password", "/reset-password"];

export default function DomesticStaffFence() {
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (ALLOWED.some((p) => pathname.startsWith(p))) return;
    let on = true;
    supabase.auth.getSession().then(({ data }) => {
      if (on && data.session?.user?.app_metadata?.domestic_staff === true) router.replace("/days-off");
    }).catch(() => {});
    return () => { on = false; };
  }, [pathname, router]);
  return null;
}
