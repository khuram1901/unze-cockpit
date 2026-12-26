"use client";
// CCTV shift check: one screen for the whole shift. One tap per location when all is well, details only for a problem.
import { useEffect, useRef, useState } from "react";
import AuthWrapper from "../../lib/AuthWrapper";
import { useRequireCapability } from "../../lib/useRouteGuard";
import { canViewCctv } from "../../lib/permissions";
import { COLOURS, RADII, ErrorBanner, SectionTitle, useToast } from "../../lib/SharedUI";
import { formatDateTimeUK, formatDateUK } from "../../lib/dateUtils";
import { Btn, CAMERA_FAULTS, LinksInput, Loading, Pills, SITE_FAULTS, Tag, type Toast, card, cctvPost, errText, field, h3, muted, useCctv, what } from "../shared";
import IncidentForm from "../IncidentForm";
import HandoverPanel from "../HandoverPanel";

type Fault = { id: string; camera_id: string | null; camera: string; type: string; status: string; fix_note: string | null };
type Site = {
  id: string; name: string; type: string; cameras: number; cams: { id: string; no: number; name: string | null }[]; faults: Fault[]; issues: string[]; found: string[];
  down: number | null; issue: number | null; done_by: string | null; done_at: string | null; recording_due: boolean;
};
type Problem = { type: string; item: string; group: string; option: string; risk: string; needs_note: boolean };
type Spot = { site: string; name: string; item: string; question: string; good: string; risk: string };
type Home = { shift: string; shift_date: string; sites: Site[]; done: number; total: number; problems: Problem[]; spot: Spot | null; spot_done: boolean };
type Saved = { new_faults: number; exceptions: number };

const two = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 } as const;
const label = { ...muted, fontSize: 14 } as const;

export default function CctvCheckPage() {
  const { checking, ctx } = useRequireCapability("cctv_check");
  const { show, element } = useToast();
  const [tab, setTab] = useState("check");
  return (
    <AuthWrapper>
      <main style={{ padding: "14px 16px 96px", maxWidth: 720, minWidth: 0 }}>
        {checking ? <Loading /> : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
              <SectionTitle title="CCTV shift check" style={{ margin: 0 }} />
              {ctx && canViewCctv(ctx) && <a href="/cctv" style={{ fontSize: 13, fontWeight: 600, color: COLOURS.BLUE }}>Open dashboard</a>}
            </div>
            <div style={{ marginBottom: 14 }}><Pills options={[["check", "Shift check"], ["incident", "Report incident"], ["handover", "Handover"]]} value={tab} onChange={setTab} /></div>
            {tab === "handover" ? <HandoverPanel canAct toast={show} /> : <Shift incident={tab === "incident"} toast={show} onDone={() => setTab("check")} />}
          </>
        )}
      </main>
      {element}
    </AuthWrapper>
  );
}

function Shift({ incident, toast, onDone }: { incident: boolean; toast: Toast; onDone: () => void }) {
  const { data, err, reload } = useCctv<Home>("home");
  const [open, setOpen] = useState(""); // the location whose problem form is showing
  if (err && !data) return <ErrorBanner message={err} onRetry={reload} />;
  if (!data) return <Loading />;
  if (incident) return <IncidentForm sites={data.sites} toast={toast} onDone={onDone} onCancel={onDone} />;
  const due = data.done === data.total ? data.sites.filter((s) => s.recording_due) : [];
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {err && <ErrorBanner message={err} onRetry={reload} />}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={label}>{data.shift} shift, {formatDateUK(data.shift_date)}</span>
        <span aria-live="polite"><Tag text={`${data.done} of ${data.total} done`} tone={data.done === data.total ? "good" : "warn"} /></span>
      </div>
      {data.spot && <SpotCard spot={data.spot} toast={toast} onSaved={reload} />}
      {data.sites.map((s) => (
        <SiteRow key={s.id} s={s} shift={data.shift} date={data.shift_date} problems={data.problems.filter((p) => p.type === s.type)}
          open={open === s.id} setOpen={(on) => setOpen(on ? s.id : "")} toast={toast} reload={reload} />
      ))}
      {due.length > 0 && <Recording sites={due} toast={toast} onSaved={reload} />}
    </div>
  );
}

function SiteRow({ s, shift, date, problems, open, setOpen, toast, reload }: {
  s: Site; shift: string; date: string; problems: Problem[]; open: boolean; setOpen: (on: boolean) => void; toast: Toast; reload: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const fixed = s.faults.filter((f) => f.status === "Fixed"), out = s.faults.filter((f) => f.status === "Open");
  const shown = all ? out : out.slice(0, 3);
  const siteDown = out.some((f) => !f.camera_id);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    try { toast(await fn(), "success"); setOpen(false); } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); reload(); }
  }
  const save = (extra: Record<string, unknown>) => run(async () => {
    const r = await cctvPost<Saved>("submit_check", { site: s.id, shift, shift_date: date, ...extra });
    return r.new_faults > 0 ? `${s.name}: saved. IT and the CCTV managers are being emailed.` : `${s.name}: saved.`;
  });
  const answer = (list: Fault[], yes: boolean) => run(async () => {
    for (const f of list) await cctvPost("fault", { do: yes ? "confirm" : "still_broken" }, f.id);
    return yes ? "Thank you. Marked as working." : "Sent back to IT.";
  });

  return (
    <section aria-label={s.name} style={{ ...card, display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: COLOURS.NAVY }}>{s.name}</div>
          <div style={muted}>{s.done_at ? `${s.done_by}, ${formatDateTimeUK(s.done_at)}` : `${s.cameras} cameras`}</div>
        </div>
        {s.done_at && <Tag text={s.found.length || s.down || s.issue ? "Done, with problems" : "All OK"} tone={s.found.length || s.down || s.issue ? "warn" : "good"} />}
      </div>
      {s.found.length > 0 && <div style={{ fontSize: 14, color: COLOURS.INK_700 }}>{s.found.join(". ")}</div>}
      {!s.done_at && s.issues.length > 0 && <div style={muted}>Already reported: {s.issues.join(", ").toLowerCase()}. Report it again only if something new happens.</div>}

      {fixed.length > 0 && (
        <div style={{ background: COLOURS.INFO_SOFT, borderRadius: RADII.SM, padding: 12, display: "grid", gap: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: COLOURS.NAVY }}>IT says this is fixed. Is the picture back?</div>
          {fixed.length > 1 && <Btn full tone="good" disabled={busy} onClick={() => answer(fixed, true)}>All {fixed.length} are back</Btn>}
          {fixed.map((f) => (
            <div key={f.id} style={{ display: "grid", gap: 6 }}>
              <div style={{ fontSize: 14, color: COLOURS.NAVY }}>{f.camera}{f.fix_note && `: ${f.fix_note}`}</div>
              <div style={two}><Btn full disabled={busy} onClick={() => answer([f], true)}>Yes, it is back</Btn><Btn full disabled={busy} onClick={() => answer([f], false)}>Still not working</Btn></div>
            </div>
          ))}
        </div>
      )}
      {out.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          {shown.map((f) => (
            <div key={f.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: 14, color: COLOURS.NAVY }}>
              <span style={{ minWidth: 0 }}>With IT: {what(f)}</span><Btn small disabled={busy} onClick={() => answer([f], true)}>It is back</Btn>
            </div>
          ))}
          {out.length > 3 && <div><Btn small onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${out.length} with IT`}</Btn></div>}
        </div>
      )}

      {open ? <ProblemForm s={s} problems={problems} busy={busy} siteDown={siteDown} onCancel={() => setOpen(false)} onSave={save} />
        : s.done_at ? <div><Btn small onClick={() => setOpen(true)}>Add a problem</Btn></div>
        : (
          <div style={two}>
            <Btn full tone="good" disabled={busy || fixed.length > 0} onClick={() => save({})}>{busy ? "Saving…" : out.length || s.issues.length ? "Nothing new" : "All OK"}</Btn>
            <Btn full disabled={busy} onClick={() => setOpen(true)}>Problem</Btn>
          </div>
        )}
      {fixed.length > 0 && !s.done_at && !open && <div style={muted}>Answer the question above first.</div>}
    </section>
  );
}

function Choice({ on, children, onClick, aria }: { on: boolean; children: React.ReactNode; onClick: () => void; aria?: string }) {
  return (
    <button type="button" aria-pressed={on} aria-label={aria} onClick={onClick} style={{
      minHeight: 46, minWidth: 0, padding: "8px 6px", borderRadius: RADII.SM, fontSize: 14, fontWeight: 600, fontFamily: "inherit", lineHeight: 1.25, cursor: "pointer", overflowWrap: "anywhere",
      background: on ? COLOURS.NAVY : COLOURS.CARD, color: on ? "white" : COLOURS.NAVY, border: `1px solid ${on ? COLOURS.NAVY : COLOURS.INK_300}`,
    }}>{children}</button>
  );
}

function ProblemForm({ s, problems, busy, siteDown, onCancel, onSave }: { s: Site; problems: Problem[]; busy: boolean; siteDown: boolean; onCancel: () => void; onSave: (extra: Record<string, unknown>) => void }) {
  const [group, setGroup] = useState("");
  const [cams, setCams] = useState<string[]>([]);
  const [whole, setWhole] = useState(false);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState("");
  const [links, setLinks] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const groups = ["Camera", ...new Set(problems.map((p) => p.group).filter((g) => g !== "Other")), "Other"];
  const options = group === "Camera" ? (whole ? SITE_FAULTS : CAMERA_FAULTS) : problems.filter((p) => p.group === group).map((p) => p.option);
  const chosen = problems.find((p) => p.group === group && p.option === pick);
  const already = new Set(s.faults.map((f) => f.camera_id));

  function submit() {
    if (!group) return setErr("Choose what is wrong.");
    if (group === "Camera" && !whole && !cams.length) return setErr("Choose the cameras.");
    if (!pick) return setErr("Choose what happened.");
    if (chosen?.needs_note && !note.trim()) return setErr("Please say what you saw.");
    if (group !== "Camera") return onSave({ problems: [{ item: chosen?.item, option: pick, note, links }] });
    onSave(whole ? { site_fault: { type: pick, details: note, links } } : { cameras: cams.map((id) => ({ id, type: pick, details: note, links })) });
  }
  return (
    <div style={{ borderTop: `1px solid ${COLOURS.HAIRLINE}`, paddingTop: 12, display: "grid", gap: 10 }}>
      <div style={label}>What is wrong?</div>
      <div style={two}>{groups.map((g) => <Choice key={g} on={group === g} onClick={() => { setGroup(g); setPick(""); setCams([]); setWhole(false); setErr(""); }}>{g}</Choice>)}</div>
      {group === "Camera" && (
        <>
          <div style={label}>Which cameras? Tap one or more.</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(46px, 1fr))", gap: 6 }}>
            {s.cams.filter((c) => !already.has(c.id)).map((c) => (
              <Choice key={c.id} on={cams.includes(c.id)} aria={`Camera ${c.no}${c.name ? ` ${c.name}` : ""}`}
                onClick={() => { if (whole) setPick(""); setWhole(false); setErr(""); setCams((v) => (v.includes(c.id) ? v.filter((x) => x !== c.id) : [...v, c.id])); }}>{c.no}</Choice>
            ))}
          </div>
          {cams.length > 0 && s.cams.some((c) => c.name && cams.includes(c.id)) && <div style={muted}>{s.cams.filter((c) => cams.includes(c.id)).map((c) => `CAM ${c.no} ${c.name ?? ""}`.trim()).join(", ")}</div>}
          {!siteDown && <Choice on={whole} onClick={() => { setWhole(!whole); setCams([]); setPick(""); setErr(""); }}>The whole site</Choice>}
        </>
      )}
      {group && (
        <>
          <div style={label}>What happened?</div>
          <div style={two}>{options.map((o) => <Choice key={o} on={pick === o} onClick={() => { setPick(o); setErr(""); }}>{o}</Choice>)}</div>
          {chosen?.risk === "Critical" && <div style={{ ...label, color: COLOURS.RED }}>This is Critical. The managers are emailed as soon as you save.</div>}
          <input value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} placeholder={chosen?.needs_note ? "What did you see? (needed)" : "Note (optional)"} aria-label="Note" style={field} />
          <LinksInput value={links} onChange={setLinks} />
        </>
      )}
      <div aria-live="polite" style={{ fontSize: 14, color: COLOURS.RED, minHeight: err ? undefined : 0 }}>{err}</div>
      <div style={two}><Btn full disabled={busy} onClick={onCancel}>Cancel</Btn><Btn full tone="dark" disabled={busy} onClick={submit}>{busy ? "Saving…" : s.done_at ? "Save problem" : "Save, rest is OK"}</Btn></div>
    </div>
  );
}

function SpotCard({ spot, toast, onSaved }: { spot: Spot; toast: Toast; onSaved: () => void }) {
  const [bad, setBad] = useState("");
  const box = useRef<HTMLElement>(null);
  // It appears after the last location is saved, often further down the page, so bring it into view.
  useEffect(() => { box.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, []);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(answer: string) {
    setBusy(true);
    try { await cctvPost("spot", { site: spot.site, item: spot.item, answer, note }); toast(answer === spot.good ? "Thank you. The shift check is complete." : "Reported.", "success"); }
    catch (e) { toast(errText(e), "error"); } finally { setBusy(false); onSaved(); }
  }
  return (
    <section ref={box} aria-label="Spot check" style={{ ...card, border: `1px solid ${COLOURS.BLUE}`, display: "grid", gap: 10 }}>
      <h3 style={{ ...h3, margin: 0 }}>One last question: {spot.name}</h3>
      <div style={{ fontSize: 15, color: COLOURS.NAVY, lineHeight: 1.45 }}>Look now. {spot.question.replace(/\?$/, "")}?</div>
      <div style={two}>{["Yes", "No"].map((v) => <Btn key={v} full tone={bad === v ? "bad" : "plain"} disabled={busy} onClick={() => (v === spot.good ? save(v) : setBad(v))}>{v}</Btn>)}</div>
      {bad && (
        <>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you see? (optional)" aria-label="What did you see" style={field} />
          <div style={muted}>This is {spot.risk}. The managers are emailed as soon as you report it.</div>
          <Btn full tone="dark" disabled={busy} onClick={() => save(bad)}>{busy ? "Saving…" : "Report it"}</Btn>
        </>
      )}
    </section>
  );
}

function Recording({ sites, toast, onSaved }: { sites: Site[]; toast: Toast; onSaved: () => void }) {
  const [days, setDays] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await cctvPost("recording", { days }); toast("Days of recording saved.", "success"); setDays({}); onSaved(); } catch (e) { toast(errText(e), "error"); } finally { setBusy(false); }
  }
  return (
    <section aria-label="Days of recording" style={{ ...card, display: "grid", gap: 10 }}>
      <h3 style={{ ...h3, margin: 0 }}>Once a week: days of recording</h3>
      <div style={muted}>How many days back can each recorder play? Any shift can fill this in.</div>
      {sites.map((s) => (
        <label key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 14, color: COLOURS.NAVY }}>{s.name}
          <input type="number" inputMode="numeric" min={0} value={days[s.id] ?? ""} onChange={(e) => setDays((d) => ({ ...d, [s.id]: e.target.value }))} style={{ ...field, width: 96 }} /></label>
      ))}
      <Btn full tone="dark" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save days"}</Btn>
    </section>
  );
}
