"use client";

import { useState, useEffect, useRef, createContext } from "react";
import { supabase, authFetch, loadMyPermissions, loadMyWidgetOverrides, ensureFreshSession, pendingSessionRefresh, clearPermissionCaches } from "./supabase";
import { useRouter, usePathname } from "next/navigation";
import SidebarLayout from "./SidebarLayout";
import ChatPanel from "./ChatPanel";
import CommentsInboxPanel from "../tasks/CommentsInboxPanel";
import FloatingTaskButton from "./FloatingTaskButton";
import { canSeeAllTasks, canCreateAssignments, isSecondaryCEO, myIdentityEmails, type UserCtx, type PermOverrides, type WidgetOverrides } from "./permissions";
import { COLOURS } from "./SharedUI";

type Member = {
  id: string;
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  role: string;
  department: string | null;
  company: string | null;
  photo_url?: string | null;
};

const { SLATE } = COLOURS;

// ── Shared user context — consumed by useRequireCapability so pages skip re-fetching ──
export type UserCtxContextValue = {
  userCtx: UserCtx | null;
  userEmail: string | null;
  member: Member | null;
};
export const UserCtxContext = createContext<UserCtxContextValue | null>(null);


function displayName(member: Member | null, email: string | null) {
  if (!member) return email || "User";
  const fullName = `${member.first_name || ""} ${member.last_name || ""}`.trim();
  return fullName || member.name || email || "User";
}

export default function AuthWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState<string | null>(null);
  const [member, setMember] = useState<Member | null>(null);
  const [userPhotoUrl, setUserPhotoUrl] = useState<string | null>(null);
  const [userCtx, setUserCtx] = useState<UserCtx | null>(null);
  const [notifCount, setNotifCount] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ type: string; label: string; sub: string; href: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifItems, setNotifItems] = useState<{ label: string; count: number; href: string; action?: () => void }[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [commentsInboxOpen, setCommentsInboxOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const daysOffRef = useRef({ at: 0, count: 0 });
  const searchCacheRef = useRef<{
    tasks: { id: string; description: string; assigned_to: string | null; status: string }[];
    members: { name: string | null; email: string | null; role: string; department: string | null }[];
    meetings: { id: string; title: string; meeting_date: string }[];
  } | null>(null);

  // ── Inactivity auto-logout (security) ──────────────────────────────
  // Timeout is user-configurable (30 min / 1 hr / 2 hr) stored in
  // localStorage under "unze:session-timeout-ms". Defaults to 30 min.
  // Warning modal appears in the final 60 seconds before logout.
  const IDLE_LIMIT_MS = (() => {
    try {
      const v = Number(localStorage.getItem("unze:session-timeout-ms"));
      if (v === 60 * 60_000 || v === 120 * 60_000) return v;
    } catch { /* ignore */ }
    return 30 * 60_000; // default: 30 minutes
  })();
  const IDLE_WARN_MS = 60_000; // warning shown for the final 60 seconds
  // Activity is tracked ACROSS TABS via localStorage — otherwise a
  // forgotten background tab would sign out a user actively working in
  // another tab (signOut clears the shared session for every tab).
  const ACTIVITY_KEY = "unze:last-activity";
  const lastActivityRef = useRef<number>(Date.now());
  function sharedLastActivity(): number {
    let stored = 0;
    try { stored = Number(localStorage.getItem(ACTIVITY_KEY)) || 0; } catch { /* private mode */ }
    return Math.max(lastActivityRef.current, stored);
  }
  const [idleCountdown, setIdleCountdown] = useState<number | null>(null);
  useEffect(() => {
    // If the user ticked "Keep me signed in for 30 days", skip inactivity logout entirely.
    const keepSignedIn = (() => { try { return localStorage.getItem("unze:keep-signed-in") === "true"; } catch { return false; } })();
    if (keepSignedIn) return;

    try { localStorage.setItem(ACTIVITY_KEY, String(Date.now())); } catch { /* ignore */ }
    let last = 0;
    function activity() {
      const now = Date.now();
      if (now - last < 1000) return; // throttle bursts
      last = now;
      lastActivityRef.current = now;
      try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* ignore */ }
      setIdleCountdown((c) => (c !== null ? null : c));
    }
    const events: (keyof WindowEventMap)[] = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel"];
    for (const ev of events) window.addEventListener(ev, activity, { passive: true });

    const tick = setInterval(async () => {
      const idleFor = Date.now() - sharedLastActivity();
      if (idleFor >= IDLE_LIMIT_MS) {
        clearInterval(tick);
        // Let any in-flight token refresh settle first, so its response
        // can't write a new session back after we clear it.
        await pendingSessionRefresh();
        clearPermissionCaches();
        await supabase.auth.signOut();
        const mins = Math.round(IDLE_LIMIT_MS / 60_000);
        router.push(`/login?error=You were signed out after ${mins} minutes of inactivity.`);
      } else if (idleFor >= IDLE_LIMIT_MS - IDLE_WARN_MS) {
        setIdleCountdown(Math.max(1, Math.ceil((IDLE_LIMIT_MS - idleFor) / 1000)));
      } else {
        // Another tab's activity pulled us back under the threshold.
        setIdleCountdown((c) => (c !== null ? null : c));
      }
    }, 1000);

    return () => {
      for (const ev of events) window.removeEventListener(ev, activity);
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Session keep-alive: when the tab comes back to the foreground (or the
  // network returns), refresh an expired/near-expiry token BEFORE the user's
  // next click — otherwise every direct Supabase call fires with a stale JWT
  // ("JWT expired") until a manual logout/login. If the refresh token itself
  // is dead, send them to login cleanly instead of a wall of errors.
  useEffect(() => {
    async function revive() {
      // If the user has been idle past the logout limit, don't refresh —
      // the idle-logout tick is about to sign them out, and a refresh
      // response landing after signOut() would resurrect the session.
      const keepSignedIn = (() => { try { return localStorage.getItem("unze:keep-signed-in") === "true"; } catch { return false; } })();
      if (!keepSignedIn && Date.now() - sharedLastActivity() >= IDLE_LIMIT_MS) return;
      const session = await ensureFreshSession();
      if (!session) router.push("/login");
    }
    function onVisible() {
      if (document.visibilityState === "visible") revive();
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", revive);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", revive);
      window.removeEventListener("focus", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auth check
  useEffect(() => {
    async function checkAuth() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.push("/login");
        return;
      }
      // One-page domestic-staff login: never load the app shell for it.
      if (session.user.app_metadata?.domestic_staff === true) {
        router.replace("/days-off");
        return;
      }
      // Enrolled in an authenticator app but only passed the password step
      // (aal1)? Send them to the code box — never show the app on aal1.
      {
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aal && aal.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
          router.push("/login?mfa=1");
          return;
        }
      }
      const user = session.user;
      setEmail(user.email ?? null);
      // Parallelise member lookup + permissions — cuts one sequential round-trip
      // off every initial page load. Both calls are independent of each other.
      const [{ data: memberData }, permData, widgetData] = await Promise.all([
        supabase
          .from("members")
          .select("id, name, first_name, last_name, role, department, company, photo_url")
          .eq("email", user.email)
          .single(),
        loadMyPermissions(session.access_token),
        loadMyWidgetOverrides(session.access_token),
      ]);
      if (memberData) {
        setMember(memberData);
        setUserPhotoUrl(memberData.photo_url ?? null);
        // If permissions returned null (transient API failure), retry once after
        // a short delay before falling back to null. Without overrides, banking
        // and other override-gated pages break for users who have explicit grants.
        let resolvedPermData = permData;
        if (!resolvedPermData) {
          // Retry with a fresh session token in case the original was near-expiry
          // or the API experienced a transient failure (Vercel cold start, etc.).
          await new Promise((r) => setTimeout(r, 1500));
          const freshSession = await supabase.auth.getSession();
          const retryToken = freshSession.data.session?.access_token ?? session.access_token;
          resolvedPermData = await loadMyPermissions(retryToken);
        }
        const overrides = resolvedPermData ? (resolvedPermData as PermOverrides) : null;
        setUserCtx({
          email: user.email,
          role: memberData.role,
          department: memberData.department,
          company: memberData.company,
          overrides,
          widgetOverrides: widgetData ? (widgetData as WidgetOverrides) : null,
        });
        // Members land on /tasks (their to-do list) instead of the CEO dashboard.
        // Admin, Executive, Manager, and HOD users keep going to /home.
        if (memberData.role === "Member") {
          const currentPath = typeof window !== "undefined" ? window.location.pathname : "";
          if (currentPath === "/" || currentPath === "/home") {
            router.push("/tasks");
            return;
          }
        }
      }
      setLoading(false);
    }
    checkAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        router.push("/login");
      }
    });

    return () => { subscription.unsubscribe(); };
  }, [router]);

  // Listen for photo uploads so the sidebar updates instantly without a reload.
  // Only update if it's the current user's own photo (memberId absent = self-upload from Profile).
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handler = (e: any) => {
      const { url, memberId: uploadedFor } = e.detail ?? {};
      if (!url) return;
      // Profile page fires without memberId → always our own photo
      // MembersManager fires with memberId → only update if it matches our row
      setMember((prev) => {
        if (!uploadedFor || uploadedFor === prev?.id) {
          setUserPhotoUrl(url);
        }
        return prev; // don't mutate member itself
      });
    };
    window.addEventListener("unze:photo-updated", handler);
    return () => window.removeEventListener("unze:photo-updated", handler);
  }, []);

  // Register service worker + auto-subscribe to push on login.
  // Shows the browser "Allow notifications?" prompt automatically.
  // If granted, saves the subscription silently. User can disable from Profile.
  useEffect(() => {
    if (loading || !email || !("serviceWorker" in navigator)) return;

    async function setupPush() {
      if (!("Notification" in window)) return;
      const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!vapidKey) return;

      try {
        const reg = await navigator.serviceWorker.register("/sw.js");

        // Request permission if not yet decided
        let permission = Notification.permission;
        if (permission === "default") {
          permission = await Notification.requestPermission();
        }
        if (permission !== "granted") return;

        // Get or create subscription
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: vapidKey,
          });
        }

        // Save to DB (fire and forget — failures are silent)
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;
        fetch("/api/notifications/push-subscribe", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ email, subscription: sub.toJSON() }),
        }).catch(() => {});
      } catch {
        // Push not supported or blocked — fail silently
      }
    }

    setupPush();
  }, [loading, email]);

  // Load notification counts — always scoped to the logged-in user's own tasks
  async function loadNotifications() {
    if (!email || !member) return;
    const todayStr = new Date().toISOString().slice(0, 10);
    const role = member.role;
    const isAdmin = userCtx ? canSeeAllTasks(userCtx) : (role === "Admin" || role === "CEO" || role === "Executive");

    const { data } = await supabase.rpc("get_notification_badge_counts", {
      p_emails: myIdentityEmails(email),
      p_today: todayStr,
      p_is_admin: isAdmin,
    });
    const counts = data?.[0];
    if (!counts) return;

    // Khuram (18/07/2026): each item deep-links straight into the matching
    // Tasks-page filter (?filter=...&scope=mine) instead of the bare /tasks
    // URL — clicking "Overdue" now actually shows only overdue tasks, not
    // the whole list. See TasksList.tsx's filterFromUrl/scopeFromUrl read.
    const items: { label: string; count: number; href: string; action?: () => void }[] = [];
    if (counts.overdue_count > 0) items.push({ label: "Overdue tasks", count: counts.overdue_count, href: "/tasks?filter=overdue&scope=mine" });
    if (counts.waiting_count > 0) items.push({ label: "Waiting reply", count: counts.waiting_count, href: "/tasks?filter=waiting&scope=mine" });
    if (counts.submitted_count > 0) items.push({ label: "Submitted — awaiting your sign-off", count: counts.submitted_count, href: "/tasks?filter=submitted&scope=mine" });
    if (counts.exception_count > 0) items.push({ label: "Needs explanation", count: counts.exception_count, href: "/tasks?filter=exception&scope=mine" });
    if (isAdmin && counts.machines_down_count > 0) items.push({ label: "Machines down", count: counts.machines_down_count, href: "/dashboard" });
    if (isAdmin && counts.pending_minutes_count > 0) items.push({ label: "Minutes pending", count: counts.pending_minutes_count, href: "/meetings" });
    if (counts.chat_unread_count > 0) items.push({ label: "Unread messages", count: counts.chat_unread_count, href: "#", action: () => setChatOpen(true) });
    if (counts.unread_comments_count > 0) items.push({ label: "New task comments", count: counts.unread_comments_count, href: "#", action: () => setCommentsInboxOpen(true) });

    // Days-off requests waiting for a decision (Akhlaq, Asad, Sunaina). Checked at most once a minute.
    if (userCtx?.widgetOverrides?.["admin_ops.domestic_staff"] === true) {
      const last = daysOffRef.current;
      if (Date.now() - last.at > 60_000) {
        const res = await authFetch("/api/domestic-staff?view=waiting").catch(() => null);
        const body = res?.ok ? await res.json().catch(() => null) : null;
        daysOffRef.current = { at: Date.now(), count: typeof body?.data === "number" ? body.data : last.count };
      }
      if (daysOffRef.current.count > 0) items.push({ label: "Days-off requests waiting", count: daysOffRef.current.count, href: "/admin?tab=domestic_staff" });
    }

    setNotifItems(items);
    setNotifCount(items.reduce((s, i) => s + i.count, 0));
  }

  useEffect(() => {
    if (!loading && email && member) {
      loadNotifications();

      // Realtime — fires instantly when DB changes
      const channel = supabase
        .channel("notif-bell")
        .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, () => loadNotifications())
        .on("postgres_changes", { event: "*", schema: "public", table: "machine_issues" }, () => loadNotifications())
        .on("postgres_changes", { event: "*", schema: "public", table: "pending_minutes" }, () => loadNotifications())
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages" }, () => loadNotifications())
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chat_participants" }, () => loadNotifications())
        .subscribe();

      // Polling fallback — Realtime on RLS-protected tables can silently drop
      // events if the auth token isn't forwarded. 15 s poll ensures the bell
      // is never stale by more than one check interval.
      const poll = setInterval(loadNotifications, 15_000);

      return () => {
        supabase.removeChannel(channel);
        clearInterval(poll);
      };
    }
  }, [loading, email, member]);

  // Global search — data is fetched once per session and cached in memory
  async function runSearch(q: string) {
    if (q.length < 2) { setSearchResults([]); return; }
    setSearching(true);
    const lower = q.toLowerCase();
    const results: { type: string; label: string; sub: string; href: string }[] = [];

    if (!searchCacheRef.current) {
      const [{ data: tasksData }, { data: membersData }, { data: meetingsData }] = await Promise.all([
        supabase.from("tasks").select("id, description, assigned_to, status").not("status", "in", '("Completed","Cancelled")').order("created_at", { ascending: false }).limit(200),
        supabase.from("members").select("name, email, role, department").limit(50),
        supabase.from("meetings").select("id, title, meeting_date").order("meeting_date", { ascending: false }).limit(50),
      ]);
      searchCacheRef.current = { tasks: tasksData || [], members: membersData || [], meetings: meetingsData || [] };
    }

    const { tasks, members: membersList, meetings } = searchCacheRef.current;
    for (const t of tasks) {
      if (t.description?.toLowerCase().includes(lower) || t.assigned_to?.toLowerCase().includes(lower)) {
        results.push({ type: "Task", label: t.description, sub: `${t.assigned_to || "Unassigned"} · ${t.status}`, href: `/tasks?task=${t.id}` });
      }
      if (results.length >= 8) break;
    }

    for (const m of (membersList || [])) {
      if (m.name?.toLowerCase().includes(lower) || m.email?.toLowerCase().includes(lower)) {
        const roleLabel = m.email === "k.saleem@unzegroup.com" ? "CEO" : m.role;
        results.push({ type: "Member", label: m.name || m.email || "", sub: `${roleLabel} · ${m.department || "—"}`, href: "/members" });
      }
      if (results.length >= 12) break;
    }

    for (const mt of meetings) {
      if (mt.title?.toLowerCase().includes(lower)) {
        results.push({ type: "Meeting", label: mt.title, sub: mt.meeting_date ? mt.meeting_date.split("-").reverse().join("/") : "—", href: `/my-minutes?meeting=${mt.id}` });
      }
      if (results.length >= 15) break;
    }

    setSearchResults(results.slice(0, 10));
    setSearching(false);
  }

  useEffect(() => {
    const timer = setTimeout(() => { if (searchQuery) runSearch(searchQuery); else setSearchResults([]); }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Close dropdowns when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) { setSearchOpen(false); setSearchQuery(""); setSearchResults([]); }
    }
    if (notifOpen || searchOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [notifOpen, searchOpen]);

  async function handleSignOut() {
    try { localStorage.removeItem("unze:keep-signed-in"); } catch { /* ignore */ }
    clearPermissionCaches();
    await supabase.auth.signOut();
    router.push("/login");
  }

  if (loading) {
    return (
      <main style={{ padding: "24px", maxWidth: "100%", overflowX: "hidden" }}>
        <p style={{ color: SLATE }}>Loading…</p>
      </main>
    );
  }

  const currentRole = member?.role || "Member";
  const isCEOUser = userCtx ? (userCtx.email === "k.saleem@unzegroup.com" || userCtx.email === "kamran@unze.co.uk") : false;
  const displayRoleLabel = isCEOUser ? "CEO" : currentRole;

  const roleColor = isCEOUser
    ? COLOURS.BLUE
    : currentRole === "Admin"
    ? "#111827"
    : currentRole === "Executive"
    ? COLOURS.PURPLE
    : currentRole === "Manager"
    ? COLOURS.GREEN
    : SLATE;

  return (
    <UserCtxContext.Provider value={{ userCtx, userEmail: email, member }}>
    <>
      {idleCountdown !== null && (
        <>
          {/* Backdrop */}
          <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,32,0.45)", zIndex: 9990 }} />
          {/* Modal */}
          <div style={{
            position: "fixed", top: "50%", left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 9991,
            background: "#fff",
            borderRadius: 16,
            boxShadow: "0 20px 60px rgba(15,23,32,0.30)",
            padding: "32px 36px",
            width: 360,
            maxWidth: "calc(100vw - 32px)",
            textAlign: "center",
            fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          }}>
            {/* Icon */}
            <div style={{ fontSize: 36, marginBottom: 14 }}>⏱️</div>
            <div style={{ fontSize: 17, fontWeight: 700, color: "#0F1720", marginBottom: 8 }}>
              Still there?
            </div>
            <div style={{ fontSize: 13, color: "#64748B", lineHeight: 1.5, marginBottom: 24 }}>
              You&apos;ll be signed out automatically in{" "}
              <span style={{ fontWeight: 700, color: "#B3261E", fontSize: 15 }}>{idleCountdown}s</span>
              {" "}due to inactivity.
            </div>
            {/* Countdown ring — simple progress bar */}
            <div style={{ height: 4, background: "#EEF0F3", borderRadius: 4, marginBottom: 24, overflow: "hidden" }}>
              <div style={{
                height: "100%",
                background: idleCountdown > 30 ? "#0F7B5F" : idleCountdown > 10 ? "#B4791F" : "#B3261E",
                borderRadius: 4,
                width: `${Math.min(100, (idleCountdown / 60) * 100)}%`,
                transition: "width 1s linear, background 0.3s",
              }} />
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                onClick={async () => {
                  lastActivityRef.current = Date.now();
                  try { localStorage.setItem(ACTIVITY_KEY, String(Date.now())); } catch { /* ignore */ }
                  setIdleCountdown(null);
                }}
                style={{
                  flex: 1, padding: "10px 0", borderRadius: 8,
                  background: "#0F1720", color: "#fff",
                  border: "none", cursor: "pointer",
                  fontWeight: 700, fontSize: 13,
                  minHeight: 0,
                }}
              >
                Stay signed in
              </button>
              <button
                onClick={handleSignOut}
                style={{
                  flex: 1, padding: "10px 0", borderRadius: 8,
                  background: "transparent", color: "#64748B",
                  border: "1.5px solid #EEF0F3", cursor: "pointer",
                  fontWeight: 600, fontSize: 13,
                  minHeight: 0,
                }}
              >
                Sign out
              </button>
            </div>
          </div>
        </>
      )}
      <SidebarLayout
        userCtx={userCtx}
        userName={displayName(member, email)}
        userEmail={email || ""}
        userRole={displayRoleLabel}
        roleColor={roleColor}
        userPhotoUrl={userPhotoUrl}
        notifCount={notifCount}
        notifItems={notifItems}
        searchOpen={searchOpen}
        setSearchOpen={setSearchOpen}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        searchResults={searchResults}
        searching={searching}
        searchRef={searchRef}
        notifOpen={notifOpen}
        setNotifOpen={setNotifOpen}
        notifRef={notifRef}
        onSignOut={handleSignOut}
      >
        {children}
      </SidebarLayout>
      <ChatPanel
        email={email}
        memberId={member?.id ?? null}
        memberName={displayName(member, email)}
        isOpen={chatOpen}
        onToggle={() => setChatOpen((o) => !o)}
        onClose={() => setChatOpen(false)}
        unreadCount={notifItems.find((i) => i.label === "Unread messages")?.count ?? 0}
        onMessagesRead={() => setTimeout(loadNotifications, 1500)}
      />
      <CommentsInboxPanel
        open={commentsInboxOpen}
        onClose={() => setCommentsInboxOpen(false)}
        userEmail={email || ""}
        userName={displayName(member, email)}
        onCommentPosted={() => setTimeout(loadNotifications, 1500)}
      />
      {userCtx && canCreateAssignments(userCtx) && (
        <FloatingTaskButton />
      )}
    </>
    </UserCtxContext.Provider>
  );
}
