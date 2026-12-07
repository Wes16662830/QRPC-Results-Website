/**
 * Drop-off for spreadsheet clubs: their secretary uploads a race sheet with the club's upload code,
 * and it waits for the admin, who checks it and imports it (or dismisses it). Nothing is imported automatically.
 */
import { hashPassword, verifyPassword } from "./auth";
import { cleanUpload, importManual, manualClub, previewImport } from "./clubs";
import type { D1Database } from "./env";
import { audit, getRace, iso, raiseAlert, UserError, type Ctx } from "./services";

const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
/** Base64 of the original file, kept so the admin can open exactly what was sent (about 1 MB of file). */
const MAX_FILE_B64 = 1_400_000;

export async function setUploadCode(ctx: Ctx, clubId: number, code: string, actor: string) {
  const c = await manualClub(ctx.db, clubId);
  const clean = code.trim();
  if (clean.length < 6) throw new UserError("Use at least 6 characters for the upload code.");
  await ctx.db.prepare("UPDATE club SET upload_code_hash = ? WHERE id = ?").bind(await hashPassword(clean), clubId).run();
  await audit(ctx.db, ctx.now(), actor, "upload-code-set", "club", clubId, { club: c.short_name });
}

/** Everything the submit page needs for one club. Only member-visible facts (race names, member names). */
export async function submitInfo(db: D1Database, clubId: number) {
  const c = await manualClub(db, clubId);
  const races = await db
    .prepare(
      `SELECT r.id, r.name, r.race_date, r.kind, r.location_id, r.liberation_time_local,
        EXISTS (SELECT 1 FROM race_calc x WHERE x.race_id = r.id AND x.status = 'published') AS published
       FROM race r WHERE r.club_id = ? ORDER BY r.race_date DESC LIMIT 40`,
    )
    .bind(clubId)
    .all<{ id: number; name: string; race_date: string; kind: string; location_id: number | null; liberation_time_local: string | null; published: number }>();
  const members = await db.prepare("SELECT name FROM fancier WHERE club_id = ? AND active = 1 ORDER BY name").bind(clubId).all<{ name: string }>();
  return {
    club: { id: c.id, name: c.name, shortName: c.short_name },
    uploadCodeSet: Boolean((c as { upload_code_hash?: string | null }).upload_code_hash),
    races: races.results.map((r) => ({
      id: r.id, name: r.name, date: r.race_date, kind: r.kind, liberationTime: r.liberation_time_local,
      /** The liberation time is known, so a sheet can be checked (the template also needs the site). */
      ready: Boolean(r.liberation_time_local),
      hasSite: r.location_id !== null,
      published: r.published === 1,
    })),
    members: members.results.map((m) => m.name),
  };
}

/** Wrong codes count against the same per-IP limit as wrong site passwords. */
async function checkCode(ctx: Ctx, clubId: number, code: unknown, ip: string) {
  const now = ctx.now();
  const since = new Date(now.getTime() - FAIL_WINDOW_MS).toISOString();
  const fails = await ctx.db.prepare("SELECT COUNT(*) AS n FROM login_failure WHERE ip = ? AND at > ?").bind(ip, since).first<{ n: number }>();
  if ((fails?.n ?? 0) >= MAX_FAILURES) throw new UserError("Too many attempts. Try again in 15 minutes.", 429);
  const row = await ctx.db.prepare("SELECT upload_code_hash FROM club WHERE id = ?").bind(clubId).first<{ upload_code_hash: string | null }>();
  if (!row?.upload_code_hash) throw new UserError("This club has no upload code yet. Ask the site admin to set one.", 403);
  if (!(await verifyPassword(String(code ?? "").trim(), row.upload_code_hash))) {
    await ctx.db.prepare("INSERT INTO login_failure (ip, at) VALUES (?, ?)").bind(ip, now.toISOString()).run();
    throw new UserError("Wrong upload code.", 403);
  }
}

async function raceOfClub(db: D1Database, clubId: number, raceId: unknown) {
  if (raceId === null || raceId === undefined || raceId === "") return null;
  const race = await getRace(db, Number(raceId));
  if (race.club_id !== clubId) throw new UserError("That race belongs to another club.");
  return race;
}

/** Lets the secretary see problems before sending (needs the race's site and time to be set). */
export async function submitPreview(ctx: Ctx, raw: Record<string, unknown>, ip: string) {
  await manualClub(ctx.db, ctx.clubId);
  await checkCode(ctx, ctx.clubId, raw.code, ip);
  const race = await raceOfClub(ctx.db, ctx.clubId, raw.raceId);
  if (!race) throw new UserError("Pick the race to check the sheet against.");
  return previewImport(ctx, race.id, raw);
}

export async function submitSheet(ctx: Ctx, raw: Record<string, unknown>, ip: string) {
  const c = await manualClub(ctx.db, ctx.clubId);
  await checkCode(ctx, ctx.clubId, raw.code, ip);
  const race = await raceOfClub(ctx.db, ctx.clubId, raw.raceId);
  const by = String(raw.submittedBy ?? "").trim().slice(0, 80);
  if (!by) throw new UserError("Please give your name.");
  const note = String(raw.note ?? "").trim().slice(0, 1000);
  if (!race && !note) throw new UserError("Pick the race, or say in the note which race this is.");
  const upload = cleanUpload(raw);
  if (upload.arrivals.length === 0 && upload.basketing.length === 0) throw new UserError("The sheet is empty.");
  const file = typeof raw.fileBase64 === "string" && raw.fileBase64.length <= MAX_FILE_B64 && /^[A-Za-z0-9+/=]*$/.test(raw.fileBase64) ? raw.fileBase64 : null;
  const now = ctx.now();
  const res = await ctx.db
    .prepare(
      `INSERT INTO submission (club_id, race_id, submitted_by, note, filename, file_b64, arrivals_json, basketing_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(ctx.clubId, race?.id ?? null, by, note, upload.filename, file, JSON.stringify(upload.arrivals), JSON.stringify(upload.basketing), iso(now))
    .run();
  const what = race ? `${race.name} (${race.race_date})` : "a race not yet on the site";
  await raiseAlert(ctx.db, now, "info", "submission", `${c.short_name}: ${by} sent a race sheet for ${what}. Check and import it on the Overview page.`, race?.id ?? null);
  await audit(ctx.db, now, `submitter:${by}`, "sheet-submitted", "submission", res.meta.last_row_id, { club: c.short_name, raceId: race?.id ?? null, filename: upload.filename });
  return { id: res.meta.last_row_id };
}

type Row = {
  id: number; club_id: number; race_id: number | null; submitted_by: string; note: string; filename: string; created_at: string;
  status: string; handled_at: string | null; handled_by: string | null; race_name: string | null; race_date: string | null; has_file: number;
  arrivals: number; basketing: number;
};

const LIST_SQL = `SELECT s.id, s.club_id, s.race_id, s.submitted_by, s.note, s.filename, s.created_at, s.status, s.handled_at, s.handled_by,
    r.name AS race_name, r.race_date, s.file_b64 IS NOT NULL AS has_file,
    json_array_length(s.arrivals_json) AS arrivals, json_array_length(s.basketing_json) AS basketing
  FROM submission s LEFT JOIN race r ON r.id = s.race_id`;

const info = (r: Row) => ({
  id: r.id, clubId: r.club_id, raceId: r.race_id, raceName: r.race_name, raceDate: r.race_date, submittedBy: r.submitted_by, note: r.note,
  filename: r.filename, createdAt: r.created_at, status: r.status, handledAt: r.handled_at, handledBy: r.handled_by, hasFile: r.has_file === 1,
  arrivals: r.arrivals, fanciers: r.basketing,
});

/** Pending sheets plus the last few handled ones, for one club (or every club with clubId null). */
export async function listSubmissions(db: D1Database, clubId: number | null) {
  const where = clubId === null ? "" : "WHERE s.club_id = ?";
  const stmt = db.prepare(`${LIST_SQL} ${where} ORDER BY s.status = 'pending' DESC, s.id DESC LIMIT 30`);
  const rows = await (clubId === null ? stmt : stmt.bind(clubId)).all<Row>();
  return rows.results.map(info);
}

export async function getSubmission(db: D1Database, id: number) {
  const r = await db.prepare(`${LIST_SQL} WHERE s.id = ?`).bind(id).first<Row>();
  if (!r) throw new UserError("Submission not found", 404);
  const data = await db.prepare("SELECT arrivals_json, basketing_json, file_b64 FROM submission WHERE id = ?").bind(id).first<{ arrivals_json: string; basketing_json: string; file_b64: string | null }>();
  return { ...info(r), arrivalRows: JSON.parse(data!.arrivals_json), basketingRows: JSON.parse(data!.basketing_json), fileBase64: data!.file_b64 };
}

/** Imports a submitted sheet into a race (the one it was sent for, or one the admin picks). */
/** `edited`: the sheet as the admin checked it (e.g. birds basketed corrected); otherwise the rows as sent. */
export async function importSubmission(ctx: Ctx, id: number, raceIdInput: unknown, actor: string, edited?: unknown) {
  const s = await getSubmission(ctx.db, id);
  if (s.status !== "pending") throw new UserError(`This sheet was already ${s.status}.`);
  const race = await raceOfClub(ctx.db, s.clubId, raceIdInput ?? s.raceId);
  if (!race) throw new UserError("Pick the race to import this sheet into.");
  const rows = edited ? { ...cleanUpload(edited), filename: s.filename } : { filename: s.filename, arrivals: s.arrivalRows, basketing: s.basketingRows };
  const res = await importManual({ ...ctx, clubId: s.clubId }, race.id, actor, rows);
  await ctx.db.batch([
    ctx.db.prepare("UPDATE submission SET status = 'imported', race_id = ?, handled_at = ?, handled_by = ? WHERE id = ?").bind(race.id, iso(ctx.now()), actor, id),
    ctx.db.prepare("UPDATE alert SET resolved_at = ? WHERE source = 'submission' AND resolved_at IS NULL AND message LIKE ?").bind(iso(ctx.now()), `%${s.submittedBy} sent a race sheet%`),
  ]);
  return { ...res, raceId: race.id };
}

export async function dismissSubmission(ctx: Ctx, id: number, actor: string) {
  const s = await getSubmission(ctx.db, id);
  if (s.status !== "pending") throw new UserError(`This sheet was already ${s.status}.`);
  await ctx.db.prepare("UPDATE submission SET status = 'dismissed', handled_at = ?, handled_by = ? WHERE id = ?").bind(iso(ctx.now()), actor, id).run();
  await audit(ctx.db, ctx.now(), actor, "sheet-dismissed", "submission", id, { filename: s.filename });
}
