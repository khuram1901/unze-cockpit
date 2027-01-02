// Server side of Domestic Staff. Every rule, date and balance lives in the ds_* Postgres
// functions (supabase/326); this file only calls them, emails requests and makes logins.
import { randomInt } from "crypto";
import { createServiceClient } from "./supabase-server";
import { sendNotificationEmail } from "./send-email";

type Result = { data?: unknown; response?: Response };

/** Call a ds_* function. Not authorised → 403, a rule broken → 400 with the plain message, anything else → 500 with no detail. */
export async function dsCall(fn: string, args: Record<string, unknown>): Promise<Result> {
  const { data, error } = await createServiceClient().rpc(fn, args);
  if (!error) return { data };
  if (error.code === "42501") return { response: Response.json({ error: "You don't have access to this." }, { status: 403 }) };
  if (error.code === "22023") return { response: Response.json({ error: error.message }, { status: 400 }) };
  if (["22P02", "22007", "22008", "23514", "23502", "22003"].includes(error.code ?? "")) {
    return { response: Response.json({ error: "Something on the form is missing or not valid." }, { status: 400 }) };
  }
  console.error(`[domestic-staff] ${fn} failed:`, error.code, error.message);
  return { response: Response.json({ error: "Something went wrong. Please try again." }, { status: 500 }) };
}

export async function dsRpc(fn: string, args: Record<string, unknown>): Promise<Response> {
  const r = await dsCall(fn, args);
  return r.response ?? Response.json({ data: r.data });
}

/** The signed-in user's id. Only call after requireAuth(), which has already verified this token with Supabase. */
export function verifiedUserId(req: Request): string | null {
  try {
    const part = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").split(".")[1];
    return (JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { sub?: string }).sub ?? null;
  } catch { return null; }
}

const uk = (d: string) => d.slice(0, 10).split("-").reverse().join("/");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Saved = { staff?: string; alerts?: { email: string; name: string | null }[]; check?: { start: string; last: string; back: string; days: number; left: number; after: number } };

/** Email the people the database named (never for TEST rows: the list comes back empty). */
export async function emailRequest(saved: Saved): Promise<void> {
  const c = saved.check;
  if (!c || !saved.staff) return;
  for (const to of saved.alerts ?? []) {
    await sendNotificationEmail({
      to: to.email, recipientName: to.name ?? undefined,
      subject: `Days off request: ${saved.staff}, ${uk(c.start)} to ${uk(c.last)}`,
      heading: `${esc(saved.staff)} has asked for ${c.days} day${c.days === 1 ? "" : "s"} off`,
      body: `<p>First day off: <strong>${uk(c.start)}</strong><br>Last day off: <strong>${uk(c.last)}</strong><br>Back at work: <strong>${uk(c.back)}</strong></p>
             <p>Days left now: ${c.left}. After this: ${c.after}.</p><p>These days are held until Akhlaq or Asad approves or rejects the request.</p>`,
      linkUrl: "https://pulse.unze.co.uk/admin?tab=domestic_staff", linkLabel: "Open Domestic Staff",
      triggerType: "domestic_staff_request",
    });
    await new Promise((ok) => setTimeout(ok, 550)); // Resend allows 2 a second
  }
}

// No look-alike letters or digits, so it can be read out over the phone.
const LETTERS = "abcdefghjkmnpqrstuvwxyz", DIGITS = "23456789";
function tempPassword(): string {
  const pick = (set: string, n: number) => Array.from({ length: n }, () => set[randomInt(set.length)]).join("");
  return `${pick(LETTERS, 5)}-${pick(DIGITS, 4)}-${pick(LETTERS, 5)}`;
}

/** Create, reset or remove a one-page login. The temporary password is returned once and never stored. */
export async function loginAction(actor: string, staffId: string, what: string, email: string | null): Promise<Response> {
  const login = what === "create" ? (email ?? "").trim().toLowerCase() : null;
  const chk = await dsCall("ds_login_check", { p_email: actor, p_staff: staffId, p_login: login });
  if (chk.response) return chk.response;
  const s = chk.data as { user_id: string | null; login_email: string | null; is_test: boolean };
  const admin = createServiceClient().auth.admin;
  const password = tempPassword();

  if (what === "create" && login) {
    const { data, error } = await admin.createUser({
      email: login, password, email_confirm: true,
      app_metadata: { domestic_staff: true, must_change_password: true, ...(s.is_test ? { test_user: true } : {}) },
    });
    if (error || !data.user) {
      return Response.json({ error: /already/i.test(error?.message ?? "") ? "That email already has a login in the app." : "The login could not be created. Please try again." }, { status: 400 });
    }
    const set = await dsCall("ds_login_set", { p_email: actor, p_staff: staffId, p_user: data.user.id, p_login: login, p_what: `Login created: ${login}` });
    if (set.response) { await admin.deleteUser(data.user.id); return set.response; }
    return Response.json({ data: { email: login, password } });
  }
  if (!s.user_id) return Response.json({ error: "No login yet." }, { status: 400 });
  if (what === "reset") {
    const { error } = await admin.updateUserById(s.user_id, {
      password, app_metadata: { domestic_staff: true, must_change_password: true, ...(s.is_test ? { test_user: true } : {}) },
    });
    if (error) return Response.json({ error: "The password could not be reset." }, { status: 400 });
    const set = await dsCall("ds_login_set", { p_email: actor, p_staff: staffId, p_user: s.user_id, p_login: s.login_email, p_what: "Password reset" });
    return set.response ?? Response.json({ data: { email: s.login_email, password } });
  }
  if (what === "remove") {
    const { error } = await admin.deleteUser(s.user_id);
    if (error && !/not found/i.test(error.message)) return Response.json({ error: "The login could not be removed." }, { status: 400 });
    const set = await dsCall("ds_login_set", { p_email: actor, p_staff: staffId, p_user: null, p_login: null, p_what: `Login removed: ${s.login_email}` });
    return set.response ?? Response.json({ data: { removed: true } });
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
}
