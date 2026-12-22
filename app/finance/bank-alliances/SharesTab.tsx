"use client";
import React, { useCallback, useEffect, useState } from "react";
import { COLOURS, inputStyle, labelStyle, SkeletonRows, ErrorBanner, useConfirm } from "../../lib/SharedUI";
import DateInput from "../../lib/DateInput";
import { formatDateUK, formatDateTimeUK, todayPakistanISO } from "../../lib/dateUtils";
import { Btn, Modal, Panel, Table, getJson, postAction, pkr, int, pct, monthLabel, GROUP_LABEL, type Config, type Overview } from "./shared";

type ShareLog = {
  id: number; action: "add" | "edit" | "end" | "auto_end"; changed_by: string | null; changed_at: string; admin_override: boolean;
  bank_short: string | null; group_code: string | null;
  old_values: Record<string, unknown> | null; new_values: Record<string, unknown> | null;
};

// Does a change covering [from, to] (to empty = open ended) touch a month that already has a claim?
// Display hint only — the database enforces the lock.
function touchesClaimedMonth(claimed: string[] | undefined, from: string, to: string | null): boolean {
  if (!claimed?.length || !from) return false;
  const f = from.slice(0, 7), t = to ? to.slice(0, 7) : null;
  return claimed.some((m) => m.slice(0, 7) >= f && (t === null || m.slice(0, 7) <= t));
}

type InUse = {
  bank_short: string; group_code: string; group_label: string; share_pct: number; bin_prefix: string | null; rule_mid: string | null;
  effective_from: string; note: string | null; swipes: number; discount: number; bank_amount: number; our_amount: number;
};

export default function SharesTab({ month, canManage, isAdmin, tick, onChanged, toast }: {
  month: string; canManage: boolean; isAdmin: boolean; tick: number; onChanged: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void;
}) {
  const [inUse, setInUse] = useState<InUse[] | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [endRule, setEndRule] = useState<Config["rules"][number] | null>(null);
  const [editRule, setEditRule] = useState<Config["rules"][number] | null>(null);
  const [log, setLog] = useState<ShareLog[]>([]);
  const { confirm, element: confirmEl } = useConfirm();

  const load = useCallback(async () => {
    setErr("");
    try {
      const [a, b, c, d] = await Promise.all([getJson<InUse[]>("shares", { month }), getJson<Config>("config"), getJson<Overview>("overview", { month }), getJson<ShareLog[]>("share_log")]);
      setInUse(a.data); setCfg(b.data); setOv(c.data); setLog(d.data);
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }, [month]);
  useEffect(() => { void load(); }, [load, tick]);

  const reload = () => { onChanged(); void load(); };

  if (err) return <ErrorBanner message={err} onRetry={load} />;
  if (!inUse || !cfg || !ov) return <SkeletonRows count={5} />;

  async function confirmShares() {
    if (!(await confirm(`Confirm that the bank shares listed above are correct for ${monthLabel(month)}? Claims are generated from them.`))) return;
    setBusy(true);
    try { await postAction("confirm_shares", { month }); toast("Shares confirmed for the month.", "success"); reload(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
    setBusy(false);
  }

  return (
    <>
      {confirmEl}
      <Panel
        title={`Shares used in ${monthLabel(month)}`}
        tone={ov.confirmed ? undefined : "warn"}
        right={ov.confirmed
          ? <span style={{ fontSize: 12.5, color: COLOURS.GREEN, fontWeight: 600 }}>✓ Confirmed by {ov.confirmed.by.split("@")[0]} on {formatDateTimeUK(ov.confirmed.at)}</span>
          : canManage && inUse.length > 0 ? <Btn onClick={confirmShares} disabled={busy}>Confirm these shares</Btn> : null}
      >
        {!ov.confirmed && inUse.length > 0 && <p style={{ margin: "0 0 10px", fontSize: 13, color: COLOURS.INK_700 }}>Banks change their percentage from time to time. Check each line against what the bank has agreed for this month, change anything that is wrong below, then confirm.</p>}
        <Table
          head={["Bank", "Brand", "Card prefix", "Bank pays", "Swipes", "Discount", "Bank owes", "We carry"]}
          right={[3, 4, 5, 6, 7]}
          empty="No data for this month yet — upload the bank files first."
          rows={inUse.map((r) => [
            <strong key="b">{r.bank_short}</strong>, r.group_label, r.bin_prefix ?? "All cards",
            <strong key="p">{pct(r.share_pct, 2)}</strong>, int(r.swipes), pkr(r.discount), pkr(r.bank_amount), pkr(r.our_amount),
          ])}
        />
      </Panel>

      {canManage && <ChangeShare cfg={cfg} month={month} isAdmin={isAdmin} onDone={() => { toast("Share saved. Re-confirm the month if it was already confirmed.", "success"); reload(); }} toast={toast} />}

      <Panel title="All share rules">
        <Table
          head={["Bank", "Applies to", "Card prefix", "Bank pays", "From", "Last day", "Note", ""]}
          right={[3]}
          rows={cfg.rules.map((r) => [
            r.bank_short, r.group_code ? GROUP_LABEL[r.group_code] ?? r.group_code : "All brands", r.bin_prefix ?? "All cards",
            <strong key="p">{pct(r.bank_share_pct, 2)}</strong>, formatDateUK(r.effective_from),
            r.effective_to ? formatDateUK(r.effective_to) : <span key="n" style={{ color: COLOURS.GREEN, fontWeight: 600 }}>current</span>,
            r.note ?? "",
            canManage ? (() => {
              const locked = !isAdmin && (touchesClaimedMonth(cfg.claimed_months, r.effective_from, r.effective_to));
              return locked
                ? <span key="e" title="A claim exists for this period. Only the CEO or an admin can change it." style={{ fontSize: 12, color: COLOURS.SLATE }}>🔒 Claimed</span>
                : <span key="e" style={{ display: "inline-flex", gap: 6 }}>
                    <Btn small kind="ghost" onClick={() => setEditRule(r)}>Edit</Btn>
                    {!r.effective_to && <Btn small kind="ghost" onClick={() => setEndRule(r)}>End</Btn>}
                  </span>;
            })() : "",
          ])}
        />
        <p style={{ fontSize: 12, color: COLOURS.SLATE, margin: "10px 0 0" }}>The most specific rule wins: a card prefix beats a brand, and a brand beats “all brands”. A swipe uses the rule in force on the day of the swipe, and the last day counts: a swipe on that day still gets this share, even if the bank processes it later.</p>
      </Panel>

      <Panel title="Change history">
        <Table
          head={["When", "Who", "Bank", "What changed"]}
          empty="No share changes recorded yet."
          rows={log.slice(0, 25).map((l) => [
            formatDateTimeUK(l.changed_at), (l.changed_by ?? "").split("@")[0],
            `${l.bank_short ?? ""}${l.group_code ? " · " + (GROUP_LABEL[l.group_code] ?? l.group_code) : ""}`,
            describeLog(l),
          ])}
        />
      </Panel>

      <BanksPanel cfg={cfg} canManage={canManage} onDone={reload} toast={toast} />

      {editRule && <EditModal rule={editRule} onClose={() => setEditRule(null)} onDone={() => { setEditRule(null); toast("Share updated. Re-confirm the month if it was already confirmed.", "success"); reload(); }} toast={toast} />}
      {endRule && <EndModal rule={endRule} onClose={() => setEndRule(null)} onDone={() => { setEndRule(null); toast("Share ended.", "success"); reload(); }} toast={toast} />}
    </>
  );
}

type Preview = { swipes: number; discount: number; current_bank: number; new_bank: number; locked: boolean; claimed_months: string[] };

function describeLog(l: ShareLog): string {
  const n = l.new_values ?? {}, o = l.old_values ?? {};
  const d = (v: unknown) => (typeof v === "string" && v ? formatDateUK(v) : "open");
  const tail = l.admin_override ? " (changed by admin after a claim was generated)" : "";
  if (l.action === "add") return `Added ${pct(Number(n.pct), 2)} from ${d(n.from)}${n.to ? " to " + d(n.to) : ""}${tail}`;
  if (l.action === "edit") return `Changed ${pct(Number(o.pct), 2)} (${d(o.from)}–${d(o.to)}) to ${pct(Number(n.pct), 2)} (${d(n.from)}–${d(n.to)})${tail}`;
  if (l.action === "end") return `Ended on ${d(n.to)}${tail}`;
  return `Previous share closed on ${d(n.effective_to)}${tail}`;
}

function PreviewLine({ p, isAdmin }: { p: Preview | null; isAdmin: boolean }) {
  if (!p) return null;
  const diff = Number(p.new_bank) - Number(p.current_bank);
  return (
    <div style={{ margin: "0 0 10px", padding: "10px 12px", borderRadius: 8, background: p.locked ? COLOURS.WARNING_SOFT : COLOURS.TRACK, fontSize: 12.5, color: COLOURS.INK_700 }}>
      {p.swipes === 0
        ? "No uploaded swipes fall in this period yet."
        : <>Touches up to <strong>{int(p.swipes)}</strong> swipes. Bank owes now <strong>{pkr(p.current_bank)}</strong>, would be <strong>{pkr(p.new_bank)}</strong> ({diff >= 0 ? "+" : "−"}{pkr(Math.abs(diff))}).</>}
      {p.locked && <div style={{ marginTop: 4, fontWeight: 600, color: COLOURS.AMBER }}>
        {isAdmin ? "A claim has already been generated for this period. Existing claims will not change — cancel and regenerate them if needed." : "A claim has already been generated for this period. Only the CEO or an admin can change it."}
      </div>}
    </div>
  );
}

function usePreview(args: { bank: string; group: string; bin: string; share: string; from: string; to: string }) {
  const [p, setP] = useState<Preview | null>(null);
  useEffect(() => {
    if (!args.bank || !args.from) { setP(null); return; }
    const t = setTimeout(() => {
      postAction<Preview>("preview_share", { bank_id: args.bank, group_code: args.group, bin_prefix: args.bin, pct: args.share === "" ? null : Number(args.share), effective_from: args.from, effective_to: args.to })
        .then(setP).catch(() => setP(null));
    }, 400);
    return () => clearTimeout(t);
  }, [args.bank, args.group, args.bin, args.share, args.from, args.to]);
  return p;
}

function ChangeShare({ cfg, month, isAdmin, onDone, toast }: { cfg: Config; month: string; isAdmin: boolean; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [bank, setBank] = useState("");
  const [group, setGroup] = useState("");
  const [bin, setBin] = useState("");
  const [share, setShare] = useState("");
  const [from, setFrom] = useState(month);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const preview = usePreview({ bank, group, bin, share, from, to });

  async function save() {
    setBusy(true);
    try {
      await postAction("set_share", { bank_id: bank, group_code: group, bin_prefix: bin, pct: Number(share), effective_from: from, effective_to: to, note });
      setShare(""); setBin(""); setNote(""); setTo(""); onDone();
    } catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
    setBusy(false);
  }
  const ok = bank && from && share !== "" && Number(share) >= 0 && Number(share) <= 100 && (!bin || /^\d{4,8}$/.test(bin)) && (!to || to >= from);
  const blocked = !!preview?.locked && !isAdmin;

  return (
    <Panel title="Set or change a share">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: 12 }}>
        <div><label style={labelStyle}>Bank</label>
          <select style={inputStyle} value={bank} onChange={(e) => setBank(e.target.value)}>
            <option value="">Choose…</option>
            {cfg.banks.filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.short_name} — {b.name}</option>)}
          </select></div>
        <div><label style={labelStyle}>Applies to</label>
          <select style={inputStyle} value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">All brands</option>
            {cfg.groups.map((g) => <option key={g.code} value={g.code}>{g.label}</option>)}
          </select></div>
        <div><label style={labelStyle}>Card prefix (optional)</label>
          <input style={inputStyle} inputMode="numeric" value={bin} onChange={(e) => setBin(e.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="first 4–8 digits" /></div>
        <div><label style={labelStyle}>Bank pays (%)</label>
          <input style={inputStyle} inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} placeholder="e.g. 40" /></div>
        <div><label style={labelStyle}>From (first day)</label>
          <DateInput value={from} onChange={(e) => setFrom(e.target.value)} style={{ ...inputStyle }} /></div>
        <div><label style={labelStyle}>Last day (optional)</label>
          <DateInput value={to} onChange={(e) => setTo(e.target.value)} style={{ ...inputStyle }} /></div>
        <div><label style={labelStyle}>Note (optional)</label>
          <input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. letter from bank 12/11" /></div>
      </div>
      <p style={{ fontSize: 12, color: COLOURS.SLATE, margin: "10px 0" }}>“From” starts at the first day of the month you are viewing. Leave “Last day” empty if the share continues until you change it. The last day counts: swipes on that day still get this share. Saving closes the previous share the day before this one starts.</p>
      <PreviewLine p={preview} isAdmin={isAdmin} />
      <Btn onClick={save} disabled={!ok || busy || blocked}>{busy ? "Saving…" : "Save share"}</Btn>
    </Panel>
  );
}

function EditModal({ rule, onClose, onDone, toast }: { rule: Config["rules"][number]; onClose: () => void; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [share, setShare] = useState(String(rule.bank_share_pct));
  const [from, setFrom] = useState(rule.effective_from);
  const [to, setTo] = useState(rule.effective_to ?? "");
  const [note, setNote] = useState(rule.note ?? "");
  const [busy, setBusy] = useState(false);
  const ok = share !== "" && Number(share) >= 0 && Number(share) <= 100 && from && (!to || to >= from);
  async function go() {
    setBusy(true);
    try { await postAction("update_share", { rule_id: rule.id, pct: Number(share), effective_from: from, effective_to: to, note }); onDone(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); setBusy(false); }
  }
  return (
    <Modal title={`Edit ${rule.bank_short} share`} onClose={onClose}>
      <div style={{ display: "grid", gap: 10 }}>
        <div><label style={labelStyle}>Bank pays (%)</label><input style={inputStyle} inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} /></div>
        <div><label style={labelStyle}>From (first day)</label><DateInput value={from} onChange={(e) => setFrom(e.target.value)} style={{ ...inputStyle }} /></div>
        <div><label style={labelStyle}>Last day (empty = continues)</label><DateInput value={to} onChange={(e) => setTo(e.target.value)} style={{ ...inputStyle }} /></div>
        <div><label style={labelStyle}>Note</label><input style={inputStyle} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
      <p style={{ fontSize: 12, color: COLOURS.SLATE }}>Every change is recorded in the change history.</p>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn onClick={go} disabled={!ok || busy}>{busy ? "Saving…" : "Save changes"}</Btn>
      </div>
    </Modal>
  );
}

function EndModal({ rule, onClose, onDone, toast }: { rule: Config["rules"][number]; onClose: () => void; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [to, setTo] = useState(todayPakistanISO());
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { await postAction("end_share", { rule_id: rule.id, to }); onDone(); }
    catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); setBusy(false); }
  }
  return (
    <Modal title={`End ${rule.bank_short} ${pct(rule.bank_share_pct, 2)} share`} onClose={onClose}>
      <p style={{ fontSize: 13, color: COLOURS.SLATE, marginTop: 0 }}>Swipes after this date will have no share, will not be claimed, and will show in the Exceptions list until you set a new share.</p>
      <label style={labelStyle}>Last day it applies (this day still counts)</label>
      <DateInput value={to} onChange={(e) => setTo(e.target.value)} style={{ ...inputStyle }} />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn kind="danger" onClick={go} disabled={busy || !to}>End share</Btn>
      </div>
    </Modal>
  );
}

function BanksPanel({ cfg, canManage, onDone, toast }: { cfg: Config; canManage: boolean; onDone: () => void; toast: (m: string, t?: "success" | "error" | "info" | "warning") => void }) {
  const [nb, setNb] = useState({ name: "", short_name: "", offer_code: "" });
  const [nc, setNc] = useState({ bank_id: "", name: "", email: "", role: "" });
  const [al, setAl] = useState({ bank_id: "", alias: "" });

  async function run(fn: () => Promise<unknown>, okMsg: string, reset: () => void) {
    try { await fn(); toast(okMsg, "success"); reset(); onDone(); } catch (e) { toast(e instanceof Error ? e.message : "Failed", "error"); }
  }

  return (
    <Panel title="Banks & contacts">
      <Table
        head={["Bank", "Offer code in file", "Contacts for claims", ""]}
        rows={cfg.banks.map((b) => [
          <span key="n"><strong>{b.short_name}</strong> <span style={{ color: COLOURS.SLATE }}>{b.name}</span></span>,
          b.offer_code,
          <div key="c" style={{ display: "grid", gap: 4 }}>
            {cfg.contacts.filter((c) => c.bank_id === b.id).map((c) => (
              <span key={c.id} style={{ fontSize: 12.5 }}>{c.name} — {c.email}{c.is_primary ? " (main)" : ""}
                {canManage && <button type="button" onClick={() => run(() => postAction("remove_contact", { contact_id: c.id }), "Contact removed.", () => {})} style={{ marginLeft: 8, background: "none", border: "none", color: COLOURS.RED, cursor: "pointer", fontSize: 12 }}>remove</button>}
              </span>
            ))}
            {!cfg.contacts.some((c) => c.bank_id === b.id) && <span style={{ fontSize: 12.5, color: COLOURS.AMBER }}>none yet</span>}
          </div>,
          "",
        ])}
      />
      {canManage && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: 20, marginTop: 18 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: COLOURS.NAVY, marginBottom: 6 }}>Add contact(s)</div>
            <select style={inputStyle} value={nc.bank_id} onChange={(e) => setNc({ ...nc, bank_id: e.target.value })}>
              <option value="">Bank…</option>{cfg.banks.map((b) => <option key={b.id} value={b.id}>{b.short_name}</option>)}
            </select>
            <input style={{ ...inputStyle, marginTop: 8 }} placeholder="Name or team (used for every email entered)" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} />
            <textarea style={{ ...inputStyle, marginTop: 8, minHeight: 64, fontFamily: "inherit" }} placeholder="Email address(es) — add several at once, separated by commas or new lines" value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} />
            <input style={{ ...inputStyle, marginTop: 8 }} placeholder="Role (optional)" value={nc.role} onChange={(e) => setNc({ ...nc, role: e.target.value })} />
            <div style={{ marginTop: 8 }}><Btn small disabled={!nc.bank_id || !nc.name || !nc.email}
              onClick={() => run(() => postAction("add_contact", { ...nc, is_primary: !cfg.contacts.some((c) => c.bank_id === nc.bank_id) }), "Contact(s) added.", () => setNc({ bank_id: "", name: "", email: "", role: "" }))}>Add contact(s)</Btn></div>
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: COLOURS.NAVY, marginBottom: 6 }}>Add a new bank</div>
            <input style={inputStyle} placeholder="Full name (e.g. Meezan Bank)" value={nb.name} onChange={(e) => setNb({ ...nb, name: e.target.value })} />
            <input style={{ ...inputStyle, marginTop: 8 }} placeholder="Short name (e.g. MEEZAN)" value={nb.short_name} onChange={(e) => setNb({ ...nb, short_name: e.target.value })} />
            <input style={{ ...inputStyle, marginTop: 8 }} placeholder="Code in the offer name (e.g. MEZ)" value={nb.offer_code} onChange={(e) => setNb({ ...nb, offer_code: e.target.value })} />
            <div style={{ marginTop: 8 }}><Btn small disabled={!nb.name || !nb.short_name || !nb.offer_code}
              onClick={() => run(() => postAction("add_bank", nb), "Bank added. Now set its share.", () => setNb({ name: "", short_name: "", offer_code: "" }))}>Add bank</Btn></div>
            <div style={{ fontSize: 12, fontWeight: 600, color: COLOURS.NAVY, margin: "18px 0 6px" }}>Teach a spelling of a bank</div>
            <select style={inputStyle} value={al.bank_id} onChange={(e) => setAl({ ...al, bank_id: e.target.value })}>
              <option value="">Bank…</option>{cfg.banks.map((b) => <option key={b.id} value={b.id}>{b.short_name}</option>)}
            </select>
            <input style={{ ...inputStyle, marginTop: 8 }} placeholder="Spelling as it appears in the file" value={al.alias} onChange={(e) => setAl({ ...al, alias: e.target.value })} />
            <div style={{ marginTop: 8 }}><Btn small kind="ghost" disabled={!al.bank_id || !al.alias}
              onClick={() => run(() => postAction("add_alias", al), "Spelling saved.", () => setAl({ bank_id: "", alias: "" }))}>Save spelling</Btn></div>
          </div>
        </div>
      )}
    </Panel>
  );
}
