"use client";

// /days-off — the only page a domestic-staff login can open. English and Urdu, big tap targets.
// Display only: days, balances and blocked dates all come from ds_me() in the database (supabase/326).
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase, authFetch } from "../lib/supabase";
import { formatDateUK } from "../lib/dateUtils";
import { COLOURS, RADII, SHADOWS, cardStyle, primaryButtonStyle, SkeletonRows } from "../lib/SharedUI";

type Check = { problem: string | null; days: number; left: number; after: number; back: string; max: number };
type Me = {
  name: string; left: number; can_apply: boolean; next_apply: string | null; max: number; today: string;
  months: { month: string; lead: number; days: { d: string; n: number; s: "x" | "b" | "m" | "f" }[] }[];
  bookings: { id: string; start: string; last: string; back: string; days: number; status: string }[];
};

const UR = { fontFamily: "'Noto Nastaliq Urdu','Jameel Noori Nastaleeq','Urdu Typesetting',Tahoma,sans-serif", lineHeight: 2 } as const;
const MONTHS: [string, string][] = [["January", "جنوری"], ["February", "فروری"], ["March", "مارچ"], ["April", "اپریل"], ["May", "مئی"], ["June", "جون"], ["July", "جولائی"], ["August", "اگست"], ["September", "ستمبر"], ["October", "اکتوبر"], ["November", "نومبر"], ["December", "دسمبر"]];
const WEEK: [string, string][] = [["Su", "اتوار"], ["Mo", "پیر"], ["Tu", "منگل"], ["We", "بدھ"], ["Th", "جمعرات"], ["Fr", "جمعہ"], ["Sa", "ہفتہ"]];
const STATUS: Record<string, { en: string; ur: string; c: string; b: string }> = {
  pending: { en: "Waiting", ur: "انتظار میں", c: COLOURS.AMBER, b: COLOURS.WARNING_SOFT },
  approved: { en: "Approved", ur: "منظور", c: COLOURS.GREEN, b: COLOURS.SUCCESS_SOFT },
  rejected: { en: "Not approved", ur: "نامنظور", c: COLOURS.RED, b: COLOURS.DANGER_SOFT },
  cancelled: { en: "Cancelled", ur: "منسوخ", c: COLOURS.SLATE, b: COLOURS.TRACK },
};

/** One line in English with the Urdu under it. */
function Two({ en, ur, size = 15, color, bold }: { en: string; ur: string; size?: number; color?: string; bold?: boolean }) {
  return (
    <span style={{ display: "block", color, fontWeight: bold ? 600 : 400 }}>
      <span style={{ display: "block", fontSize: size }}>{en}</span>
      <span lang="ur" dir="rtl" style={{ ...UR, display: "block", fontSize: size, textAlign: "inherit" }}>{ur}</span>
    </span>
  );
}

function problemText(c: Check, me: Me): { en: string; ur: string } {
  switch (c.problem) {
    case "balance": return { en: `You have no days left. You can ask from ${formatDateUK(me.next_apply)}.`, ur: `آپ کی کوئی چھٹی باقی نہیں۔ آپ ${formatDateUK(me.next_apply)} سے درخواست دے سکتے ہیں۔` };
    case "too_many": return { en: `That is too many days. The most you can ask for is ${c.max}.`, ur: `یہ دن زیادہ ہیں۔ آپ زیادہ سے زیادہ ${c.max} دن مانگ سکتے ہیں۔` };
    case "own": return { en: "You already have days off then.", ur: "ان دنوں میں آپ کی چھٹی پہلے سے ہے۔" };
    case "too_soon": return { en: "The first day must be tomorrow or later.", ur: "پہلا دن کل یا اس کے بعد کا ہونا چاہیے۔" };
    default: return { en: "These days are unavailable. Please choose other days.", ur: "یہ دن دستیاب نہیں۔ براہ کرم دوسرے دن چنیں۔" };
  }
}

export default function DaysOffPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState<"load" | "access" | null>(null);
  const [start, setStart] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ en: string; ur: string; good: boolean } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setFailed(null);
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { router.replace("/login"); return; }
    if (session.user.app_metadata?.domestic_staff !== true) { router.replace("/welcome"); return; }
    const r = await authFetch("/api/days-off").catch(() => null);
    const b = await r?.json().catch(() => null);
    if (r?.status === 403 && b?.error === "password_change_required") { router.replace("/change-password"); return; }
    if (r?.status === 401) { router.replace("/login"); return; }
    if (!r?.ok) { setFailed(r?.status === 403 ? "access" : "load"); return; }
    setMe(b.data as Me);
  }, [router]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setCheck(null);
    if (!start || !last) return;
    let on = true;
    (async () => {
      const r = await authFetch(`/api/days-off?view=check&start=${start}&last=${last}`).catch(() => null);
      const b = await r?.json().catch(() => null);
      if (!on) return;
      if (r?.ok) setCheck(b.data as Check);
      else setMsg({ en: "No connection. Please try again.", ur: "رابطہ نہیں ہو سکا۔ دوبارہ کوشش کریں۔", good: false });
    })();
    return () => { on = false; };
  }, [start, last]);

  function tap(d: string) {
    setMsg(null);
    if (!start || last || d < start) { setStart(d); setLast(null); } else setLast(d);
  }

  async function send(body: Record<string, unknown>, good: { en: string; ur: string }) {
    setBusy(true); setMsg(null);
    try {
      const r = await authFetch("/api/days-off", { method: "POST", body: JSON.stringify(body) });
      const b = await r.json().catch(() => null);
      if (!r.ok) setMsg({ en: "That did not work. Please try again.", ur: "یہ نہیں ہو سکا۔ دوبارہ کوشش کریں۔", good: false });
      else if (b.data.saved === false && me) { setMsg({ ...problemText(b.data.check as Check, me), good: false }); }
      else { setMsg({ ...good, good: true }); setStart(null); setLast(null); }
      setAsking(null);
      await load();
    } catch { setMsg({ en: "No connection. Please try again.", ur: "رابطہ نہیں ہو سکا۔ دوبارہ کوشش کریں۔", good: false }); }
    finally { setBusy(false); }
  }

  const big: React.CSSProperties = { ...primaryButtonStyle, width: "100%", borderRadius: RADII.CARD, padding: "10px 16px", minHeight: "64px" };
  const wrap: React.CSSProperties = { maxWidth: "460px", margin: "0 auto", padding: "14px", display: "grid", gap: "14px", width: "100%", boxSizing: "border-box" };
  const signOut = async () => { await supabase.auth.signOut(); router.replace("/login"); };

  if (failed) return (
    <main style={wrap}><div style={{ ...cardStyle, padding: "18px", textAlign: "center" }}>
      {failed === "load" ? <Two en="Could not load the page." ur="صفحہ نہیں کھل سکا۔" /> : <Two en="Your page is not ready. Please speak to Akhlaq." ur="آپ کا صفحہ تیار نہیں۔ براہ کرم اخلاق صاحب سے بات کریں۔" />}
      <button style={{ ...big, marginTop: "14px" }} onClick={failed === "load" ? load : signOut}>{failed === "load" ? <Two en="Try again" ur="دوبارہ کوشش کریں" /> : <Two en="Sign out" ur="باہر نکلیں" />}</button>
    </div></main>);
  if (!me) return <main style={wrap}><SkeletonRows count={4} height="80px" /></main>;

  return (
    <main style={wrap}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
        <h1 style={{ margin: 0, fontSize: "21px", fontWeight: 600, color: COLOURS.NAVY }}>{me.name}</h1>
        <button onClick={signOut} style={{ background: "none", border: `1px solid ${COLOURS.INK_300}`, borderRadius: RADII.SM, padding: "4px 12px", cursor: "pointer", color: COLOURS.SLATE }}><Two en="Sign out" ur="باہر نکلیں" size={12} /></button>
      </header>

      <section style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", textAlign: "center" }}>
        <div style={{ ...cardStyle, padding: "12px 8px" }}>
          <Two en="Days left" ur="باقی چھٹیاں" size={13} color={COLOURS.SLATE} />
          <div dir="ltr" style={{ fontSize: "34px", fontWeight: 600, color: me.left > 0 ? COLOURS.GREEN : COLOURS.RED }}>{me.left}</div>
        </div>
        <div style={{ ...cardStyle, padding: "12px 8px" }}>
          <Two en="You can ask from" ur="درخواست کب سے" size={13} color={COLOURS.SLATE} />
          <div style={{ fontSize: me.can_apply ? "24px" : "21px", fontWeight: 600, color: COLOURS.NAVY, marginTop: "6px" }}>{me.can_apply ? <Two en="Today" ur="آج" size={18} bold /> : formatDateUK(me.next_apply)}</div>
        </div>
      </section>

      <div aria-live="polite">{msg && (
        <div style={{ borderRadius: RADII.CARD, padding: "12px 14px", background: msg.good ? COLOURS.SUCCESS_SOFT : COLOURS.DANGER_SOFT, color: msg.good ? COLOURS.GREEN : COLOURS.RED, textAlign: "center" }}><Two en={msg.en} ur={msg.ur} /></div>)}</div>

      {me.can_apply ? (
        <section style={{ ...cardStyle, padding: "14px 10px" }}>
          <div style={{ textAlign: "center", marginBottom: "8px" }}>
            {!start || last ? <Two en="Tap your first day off" ur="چھٹی کا پہلا دن دبائیں" bold color={COLOURS.NAVY} /> : <Two en="Now tap your last day off" ur="اب چھٹی کا آخری دن دبائیں" bold color={COLOURS.NAVY} />}
          </div>
          {me.months.map((m) => {
            const [en, ur] = MONTHS[Number(m.month.slice(5, 7)) - 1];
            return (
              <div key={m.month} style={{ marginBottom: "14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 4px", fontSize: "15px", fontWeight: 600, color: COLOURS.NAVY }}><span>{en} {m.month.slice(0, 4)}</span><span lang="ur" style={UR}>{ur}</span></div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: "3px" }}>
                  {WEEK.map(([w, wu]) => <div key={w} style={{ textAlign: "center", fontSize: "11px", color: COLOURS.SLATE }}>{w}<div lang="ur" style={{ ...UR, fontSize: "9.5px", lineHeight: 1.8 }}>{wu}</div></div>)}
                  {Array.from({ length: m.lead }, (_, i) => <span key={`l${i}`} />)}
                  {m.days.map((d) => {
                    const on = d.d === start || d.d === last || (!!start && !!last && d.d > start && d.d < last);
                    const free = d.s === "f";
                    return (
                      <button key={d.d} disabled={!free} onClick={() => tap(d.d)} aria-pressed={on}
                        aria-label={`${formatDateUK(d.d)}${d.s === "b" ? ", unavailable" : d.s === "m" ? ", your day off" : ""}`}
                        style={{ height: "44px", minHeight: 0, padding: 0, borderRadius: "8px", fontSize: "16px", fontWeight: on ? 700 : 500, cursor: free ? "pointer" : "default",
                          border: `1px solid ${on ? COLOURS.NAVY : free ? COLOURS.INK_300 : "transparent"}`,
                          background: on ? COLOURS.NAVY : d.s === "m" ? COLOURS.SUCCESS_SOFT : d.s === "b" ? COLOURS.DANGER_SOFT : d.s === "x" ? "transparent" : COLOURS.CARD,
                          color: on ? "#fff" : d.s === "m" ? COLOURS.GREEN : d.s === "b" ? COLOURS.RED : d.s === "x" ? COLOURS.INK_300 : COLOURS.NAVY,
                          textDecoration: d.s === "b" ? "line-through" : "none" }}>{d.n}</button>);
                  })}
                </div>
              </div>);
          })}
          <div style={{ display: "flex", justifyContent: "center", gap: "18px", fontSize: "12px" }}>
            <span style={{ color: COLOURS.RED }}><s>5</s> <Two en="Unavailable" ur="دستیاب نہیں" size={12} /></span>
            <span style={{ color: COLOURS.GREEN }}>5 <Two en="Your days off" ur="آپ کی چھٹی" size={12} /></span>
          </div>
        </section>
      ) : (
        <section style={{ ...cardStyle, padding: "16px", textAlign: "center" }}>
          <Two en={`You have no days left now. You can ask again from ${formatDateUK(me.next_apply)}.`} ur={`ابھی آپ کی کوئی چھٹی باقی نہیں۔ آپ ${formatDateUK(me.next_apply)} سے دوبارہ درخواست دے سکتے ہیں۔`} />
        </section>
      )}

      {start && (
        <section style={{ ...cardStyle, padding: "14px", position: "fixed", left: "10px", right: "10px", bottom: "10px", maxWidth: "432px", margin: "0 auto", zIndex: 20, boxShadow: SHADOWS.DROPDOWN, textAlign: "center" }}>
          {!last ? (
            <>
              <Two en={`First day off: ${formatDateUK(start)}`} ur={`پہلا دن: ${formatDateUK(start)}`} bold />
              <button style={{ ...big, backgroundColor: COLOURS.CARD, color: COLOURS.NAVY, border: `1px solid ${COLOURS.INK_300}`, marginTop: "8px", minHeight: "52px" }} onClick={() => setLast(start)}><Two en="Only this one day" ur="صرف یہی ایک دن" size={14} /></button>
            </>
          ) : !check ? <SkeletonRows count={2} height="28px" /> : check.problem ? (
            <div style={{ color: COLOURS.RED }}><Two {...problemText(check, me)} /></div>
          ) : (
            <>
              <Two en={`${check.days} day${check.days === 1 ? "" : "s"} off: ${formatDateUK(start)} to ${formatDateUK(last)}`} ur={`${check.days} دن کی چھٹی`} bold />
              <Two en={`Back at work: ${formatDateUK(check.back)}`} ur={`کام پر واپسی: ${formatDateUK(check.back)}`} color={COLOURS.NAVY} />
              <div style={{ fontSize: "13px", color: COLOURS.SLATE, marginBottom: "8px" }}><Two en={`Days left after this: ${check.after}`} ur={`اس کے بعد باقی: \u2066${check.after}\u2069`} size={13} /></div>
              <button disabled={busy} style={{ ...big, backgroundColor: COLOURS.GREEN }} onClick={() => send({ action: "request", start, last }, { en: "Sent. You will see the answer here.", ur: "درخواست بھیج دی گئی۔ جواب یہیں نظر آئے گا۔" })}><Two en="Ask for these days" ur="ان دنوں کی درخواست دیں" size={16} bold /></button>
            </>
          )}
        </section>
      )}

      <section style={{ ...cardStyle, padding: "14px" }}>
        <Two en="My requests" ur="میری درخواستیں" bold color={COLOURS.NAVY} />
        {me.bookings.length === 0 && <Two en="None yet." ur="ابھی کوئی نہیں۔" size={13} color={COLOURS.SLATE} />}
        {me.bookings.map((b) => {
          const st = STATUS[b.status];
          return (
            <div key={b.id} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, padding: "10px 0" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                <div style={{ fontSize: "14px", color: COLOURS.NAVY, minWidth: 0 }}>{formatDateUK(b.start)} – {formatDateUK(b.last)}<Two en={`Back: ${formatDateUK(b.back)}`} ur={`واپسی: ${formatDateUK(b.back)}`} size={12} color={COLOURS.SLATE} /></div>
                <span style={{ background: st.b, color: st.c, borderRadius: RADII.SM, padding: "4px 12px", textAlign: "center", flexShrink: 0 }}><Two en={st.en} ur={st.ur} size={12} bold /></span>
              </div>
              {b.status === "pending" && (asking === b.id ? (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "8px" }}>
                  <button disabled={busy} style={{ ...big, minHeight: "52px", backgroundColor: COLOURS.RED }} onClick={() => send({ action: "cancel", id: b.id }, { en: "Cancelled.", ur: "منسوخ کر دی گئی۔" })}><Two en="Yes, cancel" ur="جی، منسوخ کریں" size={13} /></button>
                  <button style={{ ...big, minHeight: "52px", backgroundColor: COLOURS.CARD, color: COLOURS.NAVY, border: `1px solid ${COLOURS.INK_300}` }} onClick={() => setAsking(null)}><Two en="No, keep it" ur="نہیں، رہنے دیں" size={13} /></button>
                </div>
              ) : <button style={{ background: "none", border: `1px solid ${COLOURS.INK_300}`, borderRadius: RADII.SM, padding: "4px 14px", marginTop: "8px", cursor: "pointer", color: COLOURS.RED }} onClick={() => setAsking(b.id)}><Two en="Cancel this request" ur="درخواست منسوخ کریں" size={12} /></button>)}
            </div>);
        })}
      </section>
      {start && <div aria-hidden style={{ height: "230px" }} />}
    </main>
  );
}
