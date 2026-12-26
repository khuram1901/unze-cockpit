"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import AuthWrapper from "../../lib/AuthWrapper";
import { useRequireCapability } from "../../lib/useRouteGuard";
import { canViewCctv } from "../../lib/permissions";
import { COLOURS, RADII, ErrorBanner, SectionTitle, useToast } from "../../lib/SharedUI";
import { formatDateTimeUK, formatDateUK } from "../../lib/dateUtils";
import { Btn, CAMERA_FAULTS, Field, LinksInput, Loading, Pills, SITE_FAULTS, Tag, card, cctvGet, cctvPost, errText, field, h3, muted, useCctv } from "../shared";
import IncidentForm from "../IncidentForm";
import HandoverPanel from "../HandoverPanel";

type Home = { shift: string; shift_date: string; sites: { id: string; name: string; cameras: number; open_faults: number; to_confirm: number; done_by: string | null; done_at: string | null }[] };
type OpenFault = { id: string; type: string; status: string; since: string; details: string | null; fix_note: string | null };
type Form = {
  id: string; name: string; shift: string; shift_date: string; check: { by: string; at: string } | null; site_fault: OpenFault | null;
  cameras: { id: string; no: number; name: string | null; fault: OpenFault | null }[];
  items: { id: string; no: number; question: string; good: string; risk: string; open_issue: string | null; open_since: string | null }[];
};
type Mark = { type: string; details: string; links: string[] };

export default function CctvCheckPage() {
  const { checking, ctx } = useRequireCapability("cctv_check");
  const { show, element } = useToast();
  const [tab, setTab] = useState("check");
  const [site, setSite] = useState("");
  return (
    <AuthWrapper>
      <main style={{ padding: "14px 16px 40px", maxWidth: 860, minWidth: 0 }}>
        {checking ? <Loading /> : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <SectionTitle title="CCTV shift check" style={{ margin: 0 }} />
              {ctx && canViewCctv(ctx) && <a href="/cctv" style={{ fontSize: 13, fontWeight: 600, color: COLOURS.BLUE }}>Open dashboard</a>}
            </div>
            <div style={{ marginBottom: 14 }}><Pills options={[["check", "Shift check"], ["incident", "Report incident"], ["handover", "Handover"]]} value={tab} onChange={(t) => { setTab(t); setSite(""); }} /></div>
            {tab === "handover" ? <HandoverPanel canAct toast={show} />
              : site && tab === "check" ? <CheckForm site={site} toast={show} onBack={() => setSite("")} />
              : <SitePicker incident={tab === "incident"} toast={show} onPick={setSite} onDone={() => setTab("check")} />}
          </>
        )}
      </main>
      {element}
    </AuthWrapper>
  );
}

function SitePicker({ incident, toast, onPick, onDone }: { incident: boolean; toast: ReturnType<typeof useToast>["show"]; onPick: (id: string) => void; onDone: () => void }) {
  const { data, err, reload } = useCctv<Home>("home");
  if (err) return <ErrorBanner message={err} onRetry={reload} />;
  if (!data) return <Loading />;
  if (incident) return <IncidentForm sites={data.sites} toast={toast} onDone={onDone} onCancel={onDone} />;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ ...muted, fontSize: 14 }}>{data.shift} shift, {formatDateUK(data.shift_date)}. Choose a location.</div>
      {data.sites.map((s) => (
        <button key={s.id} type="button" onClick={() => onPick(s.id)} style={{ ...card, textAlign: "left", cursor: "pointer", fontFamily: "inherit", display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", minHeight: 68 }}>
          <span style={{ minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 16, fontWeight: 600, color: COLOURS.NAVY }}>{s.name}</span>
            <span style={muted}>{s.cameras} cameras{s.open_faults > 0 && `, ${s.open_faults} open faults`}{s.to_confirm > 0 && `, ${s.to_confirm} to confirm`}{s.done_by && `. Checked by ${s.done_by}`}</span>
          </span>
          <Tag text={s.done_at ? "Done" : "To do"} tone={s.done_at ? "good" : "warn"} />
        </button>
      ))}
    </div>
  );
}

function CheckForm({ site, toast, onBack }: { site: string; toast: ReturnType<typeof useToast>["show"]; onBack: () => void }) {
  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState("");
  const [marks, setMarks] = useState<Record<string, Mark>>({});           // cameras with a problem this shift
  const [back, setBack] = useState<Record<string, boolean>>({});           // faults the operator says are working again
  const [siteFault, setSiteFault] = useState<Mark | null>(null);
  const [answers, setAnswers] = useState<Record<string, { answer: string; remarks: string }>>({});
  const [backup, setBackup] = useState("");
  const [remarks, setRemarks] = useState("");
  const [sel, setSel] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ total: number; down: number; issue: number; new_faults: number; exceptions: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    setErr("");
    cctvGet<Form>("form", { site }).then((f) => {
      setForm(f);
      // Everyday questions start on "normal". Critical ones must be answered by hand.
      setAnswers(Object.fromEntries(f.items.filter((i) => i.risk !== "Critical" && !i.open_issue).map((i) => [i.id, { answer: i.good, remarks: "" }])));
    }).catch((e) => setErr(errText(e)));
  }, [site]);
  useEffect(load, [load]);

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!form) return <Loading />;
  if (done) return (
    <div style={{ ...card, display: "grid", gap: 12 }}>
      <h3 style={{ ...h3, margin: 0, color: COLOURS.GREEN }}>{form.name}: saved</h3>
      <div style={{ fontSize: 15, color: COLOURS.NAVY, lineHeight: 1.6 }}>{done.total - done.down} of {done.total} cameras working{done.issue > 0 && `, ${done.issue} with a view or time problem`}.<br />
        {done.new_faults > 0 ? `${done.new_faults} new ${done.new_faults === 1 ? "fault" : "faults"} emailed to IT and the CCTV managers.` : "No new faults."}{done.exceptions > 0 && ` ${done.exceptions} site ${done.exceptions === 1 ? "problem" : "problems"} recorded.`}</div>
      <div><Btn tone="dark" onClick={onBack}>Next location</Btn></div>
    </div>
  );

  const cam = form.cameras.find((c) => c.id === sel);
  const problem = (i: Form["items"][number]) => { const a = answers[i.id]; return !!a && a.answer !== "NA" && a.answer !== i.good; };
  const allDown = !!siteFault || (form.site_fault && !back[form.site_fault.id]);
  const waiting = form.cameras.filter((c) => c.fault?.status === "Fixed" && !back[c.fault.id] && !marks[c.id]);
  const siteWaiting = form.site_fault?.status === "Fixed" && !back[form.site_fault.id] && !siteFault;
  const good = form.cameras.filter((c) => !marks[c.id] && (!c.fault || back[c.fault.id])).length;
  const unanswered = form.check ? [] : form.items.filter((i) => !answers[i.id]);
  const noRemark = form.check ? [] : form.items.filter((i) => problem(i) && !answers[i.id].remarks.trim());

  function pick(id: string) { setSel(id); setTimeout(() => panel.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 50); }
  function mark(id: string, type: string) {
    setMarks((m) => ({ ...m, [id]: { ...(m[id] ?? { details: "", links: [] }), type } }));
    const f = form?.cameras.find((c) => c.id === id)?.fault;
    if (f) setBack((b) => ({ ...b, [f.id]: false }));
  }
  function clear(id: string) {
    setMarks((m) => { const n = { ...m }; delete n[id]; return n; });
    const f = form?.cameras.find((c) => c.id === id)?.fault;
    if (f) setBack((b) => ({ ...b, [f.id]: true }));
  }

  async function submit() {
    if (!form) return;
    if (siteWaiting || waiting.length) return toast(`IT says ${siteWaiting ? "the site" : "CAM " + waiting.map((c) => c.no).join(", ")} is fixed. Please say if it is back.`, "warning");
    if (unanswered.length) return toast(`Please answer: ${unanswered[0].question}`, "warning");
    if (noRemark.length) return toast(`Please add a remark for: ${noRemark[0].question}`, "warning");
    setBusy(true);
    try {
      setDone(await cctvPost("submit_check", {
        site, shift: form.shift, shift_date: form.shift_date, backup_days: backup, remarks,
        back: Object.keys(back).filter((k) => back[k]), site_fault: siteFault,
        cameras: Object.entries(marks).map(([id, m]) => ({ id, ...m })),
        answers: Object.entries(answers).map(([id, a]) => ({ id, ...a })),
      }));
      window.scrollTo({ top: 0 });
    } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div><div style={{ fontSize: 18, fontWeight: 600, color: COLOURS.NAVY }}>{form.name}</div><div style={muted}>{form.shift} shift, {formatDateUK(form.shift_date)}</div></div>
        <Btn small onClick={onBack}>All locations</Btn>
      </div>
      {form.check && <div style={{ ...card, background: COLOURS.SUCCESS_SOFT, fontSize: 14, color: COLOURS.NAVY }}>Already checked by {form.check.by} at {formatDateTimeUK(form.check.at)}. You can still report a new fault or confirm a camera is back.</div>}

      <div style={{ ...card, display: "grid", gap: 12 }}>
        <h3 style={{ ...h3, margin: 0 }}>1. Cameras</h3>
        <div style={{ ...muted, fontSize: 14 }}>Tap only the cameras with a problem. Faults already open stay marked.</div>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13, color: COLOURS.INK_700 }}>
          {([["OK", COLOURS.CARD, COLOURS.INK_400], ["New fault", COLOURS.RED, COLOURS.RED], ["Already open", COLOURS.DANGER_SOFT, COLOURS.RED], ["Fixed by IT, please check", COLOURS.INFO_SOFT, COLOURS.BLUE]] as const).map(([t, bg, bd]) => (
            <span key={t} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: bg, border: `1px solid ${bd}` }} />{t}</span>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(76px, 1fr))", gap: 8, opacity: allDown ? 0.5 : 1 }}>
          {form.cameras.map((c) => {
            const isNew = !!marks[c.id], cleared = !!c.fault && !!back[c.fault.id];
            const fixed = c.fault?.status === "Fixed" && !isNew && !cleared, open = !!c.fault && !isNew && !cleared && !fixed;
            return (
              <button key={c.id} type="button" onClick={() => pick(c.id)} aria-pressed={sel === c.id} aria-label={`Camera ${c.no} ${c.name ?? ""}: ${isNew ? marks[c.id].type : open ? c.fault?.type : fixed ? "fixed by IT, please check" : "OK"}`} style={{
                minHeight: 52, padding: "6px 4px", borderRadius: RADII.SM, cursor: "pointer", fontFamily: "inherit", fontSize: 13, fontWeight: 600, lineHeight: 1.2, overflow: "hidden",
                background: isNew ? COLOURS.RED : open ? COLOURS.DANGER_SOFT : fixed ? COLOURS.INFO_SOFT : cleared ? COLOURS.SUCCESS_SOFT : COLOURS.CARD,
                color: isNew ? "white" : open ? COLOURS.RED : fixed ? COLOURS.BLUE : COLOURS.NAVY,
                border: sel === c.id ? `3px solid ${COLOURS.BLUE}` : `1px solid ${open ? COLOURS.RED : fixed ? COLOURS.BLUE : COLOURS.INK_300}`,
              }}>CAM {c.no}{c.name && <span style={{ display: "block", fontSize: 11, fontWeight: 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>}</button>
            );
          })}
        </div>
        {cam && (
          <div ref={panel} style={{ border: `1px solid ${COLOURS.INK_300}`, borderRadius: RADII.CARD, padding: 14, display: "grid", gap: 12 }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: COLOURS.NAVY }}>CAM {cam.no} {cam.name}</div>
            {cam.fault && <div style={muted}>{cam.fault.type} since {formatDateTimeUK(cam.fault.since)}{cam.fault.details && `. ${cam.fault.details}`}{cam.fault.status === "Fixed" && ` IT says it is fixed: ${cam.fault.fix_note ?? ""}`}</div>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
              {CAMERA_FAULTS.map((t) => <Btn key={t} full tone={marks[cam.id]?.type === t ? "bad" : "plain"} onClick={() => mark(cam.id, t)}>{t}</Btn>)}
            </div>
            <Btn full tone={!marks[cam.id] && (!cam.fault || back[cam.fault.id]) ? "good" : "plain"} onClick={() => { clear(cam.id); setSel(""); }}>{cam.fault ? "It is working again" : "Camera is OK"}</Btn>
            {marks[cam.id] && (
              <>
                <Field label="Details (optional)"><input value={marks[cam.id].details} onChange={(e) => setMarks((m) => ({ ...m, [cam.id]: { ...m[cam.id], details: e.target.value } }))} style={field} /></Field>
                <Field label="Photos in Folder-it (optional)"><LinksInput value={marks[cam.id].links} onChange={(links) => setMarks((m) => ({ ...m, [cam.id]: { ...m[cam.id], links } }))} /></Field>
              </>
            )}
          </div>
        )}
        {form.site_fault ? (
          <div style={{ border: `1px solid ${COLOURS.RED}`, borderRadius: RADII.CARD, padding: 14, display: "grid", gap: 10 }}>
            <div style={{ fontSize: 14, color: COLOURS.NAVY }}><b>{form.site_fault.type}</b> since {formatDateTimeUK(form.site_fault.since)}.{form.site_fault.status === "Fixed" && ` IT says it is fixed: ${form.site_fault.fix_note ?? ""}`}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Btn tone={back[form.site_fault.id] ? "good" : "plain"} onClick={() => { setBack((b) => ({ ...b, [form.site_fault!.id]: !b[form.site_fault!.id] })); setSiteFault(null); }}>It is working again</Btn>
              {form.site_fault.status === "Fixed" && <Btn tone={siteFault ? "bad" : "plain"} onClick={() => { setSiteFault({ type: form.site_fault!.type, details: "", links: [] }); setBack((b) => ({ ...b, [form.site_fault!.id]: false })); }}>Still not working</Btn>}
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{SITE_FAULTS.map((t) => <Btn key={t} small tone={siteFault?.type === t ? "bad" : "plain"} onClick={() => setSiteFault((s) => (s?.type === t ? null : { type: t, details: s?.details ?? "", links: s?.links ?? [] }))}>{t}</Btn>)}</div>
            {siteFault && <Field label="Why, if you know (internet bill, power, recorder…)"><input value={siteFault.details} onChange={(e) => setSiteFault({ ...siteFault, details: e.target.value })} style={field} /></Field>}
          </div>
        )}
        {!form.check && <div style={{ maxWidth: 260 }}><Field label="Days of recording available (optional)"><input type="number" inputMode="numeric" min={0} value={backup} onChange={(e) => setBackup(e.target.value)} style={field} /></Field></div>}
      </div>

      {!form.check && (
        <div style={{ ...card, display: "grid", gap: 4 }}>
          <h3 style={{ ...h3, margin: 0 }}>2. Site checklist</h3>
          <div style={{ ...muted, fontSize: 14 }}>Set to normal for you. Change anything that is not, and answer the ones marked Critical yourself.</div>
          {form.items.map((i) => {
            const a = answers[i.id], bad = problem(i);
            return (
              <div key={i.id} style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, padding: "12px 0", display: "grid", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <div style={{ flex: "1 1 220px", fontSize: 14, color: COLOURS.NAVY, lineHeight: 1.45 }}>{i.question} {i.risk === "Critical" && <Tag text="Critical" tone="bad" />}
                    {i.open_issue && <div style={{ ...muted, color: COLOURS.AMBER }}>Still open since {formatDateTimeUK(i.open_since)}. Same again?</div>}</div>
                  <div role="group" aria-label={i.question} style={{ display: "flex", gap: 6 }}>
                    {(["Yes", "No", "NA"] as const).map((v) => {
                      const on = a?.answer === v, tone = !on ? null : v === "NA" ? COLOURS.SLATE : v === i.good ? COLOURS.GREEN : COLOURS.RED;
                      return <button key={v} type="button" aria-pressed={on} onClick={() => setAnswers((s) => ({ ...s, [i.id]: { remarks: s[i.id]?.remarks ?? "", answer: v } }))}
                        style={{ minWidth: 52, minHeight: 44, borderRadius: RADII.SM, fontSize: 14, fontWeight: 600, fontFamily: "inherit", cursor: "pointer", background: tone ?? COLOURS.CARD, color: on ? "white" : COLOURS.NAVY, border: `1px solid ${tone ?? COLOURS.INK_300}` }}>{v === "NA" ? "N/A" : v}</button>;
                    })}
                  </div>
                </div>
                {bad && <input value={a.remarks} placeholder="What did you see? (needed)" aria-label={`Remark: ${i.question}`} onChange={(e) => setAnswers((s) => ({ ...s, [i.id]: { ...s[i.id], remarks: e.target.value } }))} style={field} />}
              </div>
            );
          })}
          <Field label="Anything else (optional)"><textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} style={field} /></Field>
        </div>
      )}
      <Btn full tone="dark" onClick={submit} disabled={busy}>{busy ? "Saving…" : allDown ? "Save: site is down" : form.check ? "Save changes" : `Save check: ${good} cameras OK`}</Btn>
    </div>
  );
}
