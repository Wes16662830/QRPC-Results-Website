/**
 * Clubs without Benzing (members, liberation sites, races, spreadsheet import) and the joint club that
 * merges linked races of several clubs. Both produce an ordinary "sheet" snapshot, so every competition,
 * standings page and export works unchanged.
 */
import { computeManualRace, mergeJoint, normaliseTime, parseCoordinate, type ArrivalRow, type BasketingRow } from "../core/manual/speed";
import type { D1Database } from "./env";
import {
  audit, createDrafts, getClub, getRace, iso, latestSnapshot, sha256, upsertFanciers, UserError,
  type ClubRow, type Ctx, type RaceRow, type StoredArrival,
} from "./services";

// ---------- clubs ----------

export async function listClubs(db: D1Database): Promise<ClubRow[]> {
  return (await db.prepare("SELECT * FROM club ORDER BY display_order, id").all<ClubRow>()).results;
}

export const clubInfo = (c: ClubRow) => ({ id: c.id, name: c.name, shortName: c.short_name, source: c.source });

/** Copies the club's competitions (latest settings) from QRPC, so every club has the same set. */
async function copyCompetitions(db: D1Database, toClub: number, now: Date, actor: string) {
  const at = iso(now);
  await db.batch([
    db
      .prepare(
        `INSERT INTO competition (club_id, name, slug, system, display_order, active, created_at, visibility, race_selection)
         SELECT ?, name, slug, system, display_order, active, ?, visibility, race_selection FROM competition WHERE club_id = 1`,
      )
      .bind(toClub, at),
    db
      .prepare(
        `INSERT INTO competition_version (competition_id, params_json, races_counted, best_x, distance_weighting, created_at, actor)
         SELECT n.id, v.params_json, v.races_counted, v.best_x, v.distance_weighting, ?, ?
         FROM competition n JOIN competition o ON o.club_id = 1 AND o.slug = n.slug
         JOIN competition_version v ON v.id = (SELECT MAX(id) FROM competition_version WHERE competition_id = o.id)
         WHERE n.club_id = ?`,
      )
      .bind(at, actor, toClub),
  ]);
}

async function insertClub(ctx: Ctx, name: string, shortName: string, source: "manual" | "joint", actor: string): Promise<number> {
  const order = await ctx.db.prepare("SELECT COALESCE(MAX(display_order), 0) + 1 AS n, COALESCE(MAX(id), 0) + 1 AS next FROM club").first<{ n: number; next: number }>();
  // benzing_org_id is unique and required: clubs without Benzing get a negative placeholder.
  const res = await ctx.db
    .prepare("INSERT INTO club (benzing_org_id, country, name, short_name, source, display_order) VALUES (?, 'za', ?, ?, ?, ?)")
    .bind(-(order!.next), name, shortName, source, source === "joint" ? 100 : order!.n)
    .run();
  const id = res.meta.last_row_id!;
  await copyCompetitions(ctx.db, id, ctx.now(), actor);
  await audit(ctx.db, ctx.now(), actor, "club-create", "club", id, { name, shortName, source });
  return id;
}

/** Adds a club that captures results by spreadsheet. The joint club is created with the first one. */
export async function createClub(ctx: Ctx, input: { name?: string; shortName?: string }, actor: string) {
  const name = (input.name ?? "").trim();
  const shortName = (input.shortName ?? "").trim();
  if (!name || !shortName) throw new UserError("Name and short name are required.");
  if (shortName.length > 12) throw new UserError("Short name: 12 characters at most.");
  const clubs = await listClubs(ctx.db);
  if (clubs.some((c) => c.name.toLowerCase() === name.toLowerCase() || c.short_name.toLowerCase() === shortName.toLowerCase())) {
    throw new UserError("A club with that name already exists.");
  }
  const id = await insertClub(ctx, name, shortName, "manual", actor);
  let jointId = clubs.find((c) => c.source === "joint")?.id ?? null;
  if (jointId === null) jointId = await insertClub(ctx, "Joint results", "Joint", "joint", actor);
  // The new club flies QRPC's races: copy this season's (older seasons are copied when they are synced).
  await mirrorRaces(ctx.db, Number(iso(ctx.now()).slice(0, 4)));
  return { id, jointId };
}

export async function updateClub(ctx: Ctx, clubId: number, input: { name?: string; shortName?: string }, actor: string) {
  const c = await getClub(ctx.db, clubId);
  const name = input.name?.trim() || c.name;
  const shortName = input.shortName?.trim() || c.short_name;
  if (shortName.length > 12) throw new UserError("Short name: 12 characters at most.");
  await ctx.db.prepare("UPDATE club SET name = ?, short_name = ? WHERE id = ?").bind(name, shortName, clubId).run();
  await audit(ctx.db, ctx.now(), actor, "club-update", "club", clubId, { before: { name: c.name, shortName: c.short_name }, after: { name, shortName } });
}

export async function manualClub(db: D1Database, clubId: number) {
  const c = await getClub(db, clubId);
  if (c.source !== "manual") throw new UserError(`${c.name} gets its results from ${c.source === "benzing" ? "Benzing" : "the clubs it joins"}, not from a spreadsheet.`);
  return c;
}

// ---------- members (lofts) ----------

export async function listMembers(db: D1Database, clubId: number) {
  const rows = await db
    .prepare("SELECT id, name, loft_lat, loft_lon, active FROM fancier WHERE club_id = ? ORDER BY active DESC, name")
    .bind(clubId)
    .all<{ id: number; name: string; loft_lat: number | null; loft_lon: number | null; active: number }>();
  return rows.results.map((r) => ({ id: r.id, name: r.name, lat: r.loft_lat, lon: r.loft_lon, active: r.active === 1 }));
}

function coords(lat: unknown, lon: unknown, what: string) {
  const la = parseCoordinate(String(lat ?? ""), "lat");
  const lo = parseCoordinate(String(lon ?? ""), "lon");
  if (la === null) throw new UserError(`${what}: latitude "${lat ?? ""}" is not a coordinate. Use decimal degrees (-31.870925) or 31°52'15.33"S.`);
  if (lo === null) throw new UserError(`${what}: longitude "${lon ?? ""}" is not a coordinate. Use decimal degrees (26.875) or 26°52'30"E.`);
  return { lat: la, lon: lo };
}

export async function saveMember(ctx: Ctx, input: { id?: number; name?: string; lat?: unknown; lon?: unknown; active?: boolean }, actor: string) {
  await manualClub(ctx.db, ctx.clubId);
  const name = (input.name ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new UserError("Name is required.");
  const { lat, lon } = coords(input.lat, input.lon, name);
  const clash = await ctx.db.prepare("SELECT id FROM fancier WHERE club_id = ? AND lower(name) = lower(?)").bind(ctx.clubId, name).first<{ id: number }>();
  if (clash && clash.id !== input.id) throw new UserError(`${name} is already a member.`);
  const active = input.active === false ? 0 : 1;
  if (input.id) {
    const before = await ctx.db.prepare("SELECT * FROM fancier WHERE id = ? AND club_id = ?").bind(input.id, ctx.clubId).first();
    if (!before) throw new UserError("Member not found", 404);
    await ctx.db.prepare("UPDATE fancier SET name = ?, loft_lat = ?, loft_lon = ?, active = ? WHERE id = ?").bind(name, lat, lon, active, input.id).run();
    await audit(ctx.db, ctx.now(), actor, "member-update", "fancier", input.id, { before, after: { name, lat, lon, active } });
    return { id: input.id };
  }
  const res = await ctx.db.prepare("INSERT INTO fancier (club_id, name, loft_lat, loft_lon, active) VALUES (?, ?, ?, ?, ?)").bind(ctx.clubId, name, lat, lon, active).run();
  await audit(ctx.db, ctx.now(), actor, "member-create", "fancier", res.meta.last_row_id, { name, lat, lon });
  return { id: res.meta.last_row_id };
}

// ---------- liberation sites (shared by all clubs) ----------

export async function listLocations(db: D1Database) {
  return (await db.prepare("SELECT id, name, lat, lon FROM location ORDER BY name").all<{ id: number; name: string; lat: number; lon: number }>()).results;
}

export async function saveLocation(ctx: Ctx, input: { id?: number; name?: string; lat?: unknown; lon?: unknown }, actor: string) {
  const name = (input.name ?? "").trim();
  if (!name) throw new UserError("Name is required.");
  const { lat, lon } = coords(input.lat, input.lon, name);
  const clash = await ctx.db.prepare("SELECT id FROM location WHERE lower(name) = lower(?)").bind(name).first<{ id: number }>();
  if (clash && clash.id !== input.id) throw new UserError(`There is already a liberation site called ${name}.`);
  if (input.id) {
    await ctx.db.prepare("UPDATE location SET name = ?, lat = ?, lon = ? WHERE id = ?").bind(name, lat, lon, input.id).run();
    await audit(ctx.db, ctx.now(), actor, "location-update", "location", input.id, { name, lat, lon });
    return { id: input.id };
  }
  const res = await ctx.db.prepare("INSERT INTO location (name, lat, lon) VALUES (?, ?, ?)").bind(name, lat, lon).run();
  // Copied races at a site of this name use it from now on.
  await ctx.db
    .prepare("UPDATE race SET location_id = ? WHERE location_id IS NULL AND mirror_of IS NOT NULL AND lower(trim(?)) IN (lower(trim(COALESCE(liberation_point, ''))), lower(trim(name)))")
    .bind(res.meta.last_row_id, name)
    .run();
  await audit(ctx.db, ctx.now(), actor, "location-create", "location", res.meta.last_row_id, { name, lat, lon });
  return { id: res.meta.last_row_id };
}

// ---------- races (manual and joint clubs) ----------

const SITE_MATCH = `(SELECT l.id FROM location l WHERE lower(trim(l.name)) IN (lower(trim(COALESCE(s.liberation_point, ''))), lower(trim(s.name))) ORDER BY l.id LIMIT 1)`;

/**
 * Every club flies QRPC's races, so each Benzing race of the season gets a copy in every spreadsheet club and
 * in the joint club (linked to QRPC's race and the clubs' copies). Copies follow the Benzing race's name, date,
 * liberation time and kind; their liberation site and night hours are set by the admin. One D1 query.
 */
export async function mirrorRaces(db: D1Database, season: number) {
  await db.batch([
    db
      .prepare(
        `INSERT INTO race (club_id, benzing_race_id, season, race_number, name, slug, race_date, liberation_time_local, liberation_point, kind, included, live_mode, mirror_of, location_id)
         SELECT c.id, -1000000 - s.id, s.season, s.race_number, s.name, s.slug, s.race_date, s.liberation_time_local, s.liberation_point, s.kind, s.included, 'off', s.id, ${SITE_MATCH}
         FROM race s JOIN club sc ON sc.id = s.club_id AND sc.source = 'benzing' CROSS JOIN club c
         WHERE c.source IN ('manual', 'joint') AND s.season = ? AND s.kind = 'race'
           AND NOT EXISTS (SELECT 1 FROM race m WHERE m.club_id = c.id AND m.mirror_of = s.id)`,
      )
      .bind(season),
    db
      .prepare(
        `UPDATE race SET (season, race_number, name, slug, race_date, liberation_time_local, liberation_point, kind) =
           (SELECT s.season, s.race_number, s.name, s.slug, s.race_date, s.liberation_time_local, COALESCE(s.liberation_point, race.liberation_point), s.kind FROM race s WHERE s.id = race.mirror_of),
         location_id = COALESCE(location_id, (SELECT ${SITE_MATCH} FROM race s WHERE s.id = race.mirror_of))
         WHERE mirror_of IN (SELECT id FROM race WHERE season = ?)`,
      )
      .bind(season),
    db
      .prepare(
        `INSERT OR IGNORE INTO joint_link (joint_race_id, source_race_id)
         SELECT j.id, s.id FROM race j JOIN club jc ON jc.id = j.club_id AND jc.source = 'joint'
         JOIN race s ON s.id = j.mirror_of OR s.mirror_of = j.mirror_of JOIN club sc ON sc.id = s.club_id AND sc.source IN ('benzing', 'manual')
         WHERE j.season = ? AND j.mirror_of IS NOT NULL`,
      )
      .bind(season),
  ]);
}

export interface RaceInput {
  name?: string;
  date?: string;
  kind?: "race" | "training";
  locationId?: number | null;
  liberationTime?: string;
  nightStart?: string | null;
  nightEnd?: string | null;
}

function raceFields(input: RaceInput) {
  const name = (input.name ?? "").trim();
  if (!name) throw new UserError("Race name is required.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) throw new UserError("Date is required (YYYY-MM-DD).");
  const kind = input.kind === "training" ? "training" : "race";
  const time = input.liberationTime ? normaliseTime(input.liberationTime) : null;
  if (input.liberationTime && !time) throw new UserError("Liberation time must be HH:MM or HH:MM:SS.");
  const nightStart = input.nightStart ? normaliseTime(input.nightStart) : null;
  const nightEnd = input.nightEnd ? normaliseTime(input.nightEnd) : null;
  if (Boolean(nightStart) !== Boolean(nightEnd)) throw new UserError("Set both night hours (clock stops and clock starts), or neither.");
  if (nightStart && nightEnd && nightStart <= nightEnd) throw new UserError("Night hours must start in the evening and end the next morning (e.g. 18:30 to 06:00).");
  return { name, date: input.date!, kind, time, nightStart, nightEnd, season: Number(input.date!.slice(0, 4)) };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "race";

/** A race id from Benzing is required and unique per club: races without Benzing get negative ones. */
const NEXT_LOCAL_ID = "(SELECT COALESCE(MIN(benzing_race_id), 0) - 1 FROM race WHERE club_id = ? AND benzing_race_id < 0)";

export async function createManualRace(ctx: Ctx, input: RaceInput, actor: string) {
  await manualClub(ctx.db, ctx.clubId);
  const f = raceFields(input);
  const loc = input.locationId ? await ctx.db.prepare("SELECT name FROM location WHERE id = ?").bind(input.locationId).first<{ name: string }>() : null;
  if (input.locationId && !loc) throw new UserError("Liberation site not found.");
  const res = await ctx.db
    .prepare(
      `INSERT INTO race (club_id, benzing_race_id, season, name, slug, race_date, liberation_time_local, liberation_point, kind, live_mode, location_id, night_start, night_end)
       VALUES (?, ${NEXT_LOCAL_ID}, ?, ?, ?, ?, ?, ?, ?, 'off', ?, ?, ?)`,
    )
    .bind(ctx.clubId, ctx.clubId, f.season, f.name, slug(f.name), f.date, f.time, loc?.name ?? null, f.kind, input.locationId ?? null, f.nightStart, f.nightEnd)
    .run();
  await audit(ctx.db, ctx.now(), actor, "race-create", "race", res.meta.last_row_id, f);
  return { id: res.meta.last_row_id };
}

export async function updateManualRace(ctx: Ctx, raceId: number, input: RaceInput, actor: string) {
  const race = await getRace(ctx.db, raceId);
  await manualClub(ctx.db, race.club_id);
  const f = raceFields(input);
  // A copy of a QRPC race keeps Benzing's name, date, kind and liberation time; only site and night hours are set here.
  if (race.mirror_of) Object.assign(f, { name: race.name, date: race.race_date, kind: race.kind, time: race.liberation_time_local, season: race.season });
  const loc = input.locationId ? await ctx.db.prepare("SELECT name FROM location WHERE id = ?").bind(input.locationId).first<{ name: string }>() : null;
  if (input.locationId && !loc) throw new UserError("Liberation site not found.");
  await ctx.db
    .prepare("UPDATE race SET season = ?, name = ?, slug = ?, race_date = ?, liberation_time_local = ?, liberation_point = ?, kind = ?, location_id = ?, night_start = ?, night_end = ? WHERE id = ?")
    .bind(f.season, f.name, slug(f.name), f.date, f.time, loc?.name ?? null, f.kind, input.locationId ?? null, f.nightStart, f.nightEnd, raceId)
    .run();
  await audit(ctx.db, ctx.now(), actor, "race-update", "race", raceId, { before: race, after: f });
  // Speeds depend on these settings: recompute from the last imported sheet.
  const imported = await ctx.db.prepare("SELECT 1 FROM manual_import WHERE race_id = ?").bind(raceId).first();
  return imported ? importManual(ctx, raceId, actor, null) : { drafts: [], changed: false, warnings: [] };
}

/** Removes a race nobody has calculated yet (a mistake). Races with results are kept for the record. */
export async function deleteRace(ctx: Ctx, raceId: number, actor: string) {
  const race = await getRace(ctx.db, raceId);
  const c = await getClub(ctx.db, race.club_id);
  if (c.source === "benzing") throw new UserError("Benzing races come from Benzing; mark them as training or leave them out instead.");
  if (race.mirror_of) throw new UserError("This race is copied from QRPC's Benzing race and comes back on the next sync. Leave it empty instead.");
  if (await ctx.db.prepare("SELECT 1 FROM race_calc WHERE race_id = ?").bind(raceId).first()) {
    throw new UserError("This race already has results. It can't be deleted; mark it as training or leave it out of the championship instead.");
  }
  if (await ctx.db.prepare("SELECT 1 FROM joint_link WHERE source_race_id = ?").bind(raceId).first()) {
    throw new UserError("A joint race uses this race. Delete the joint race first.");
  }
  await ctx.db.batch([
    ...["manual_import", "snapshot", "race_entry", "override", "competition_race_param", "competition_inclusion", "competition_exclusion"].map((t) =>
      ctx.db.prepare(`DELETE FROM ${t} WHERE race_id = ?`).bind(raceId),
    ),
    ctx.db.prepare("DELETE FROM joint_link WHERE joint_race_id = ?").bind(raceId),
    ctx.db.prepare("DELETE FROM race WHERE id = ?").bind(raceId),
  ]);
  await audit(ctx.db, ctx.now(), actor, "race-delete", "race", raceId, { name: race.name, date: race.race_date });
}

// ---------- spreadsheet import ----------

export interface ImportUpload {
  filename: string;
  arrivals: ArrivalRow[];
  basketing: BasketingRow[];
}

export function cleanUpload(raw: unknown): ImportUpload {
  const u = (raw ?? {}) as Partial<ImportUpload>;
  if (!Array.isArray(u.arrivals) || !Array.isArray(u.basketing)) throw new UserError("The import needs an Arrivals and a Basketing sheet.");
  if (u.arrivals.length > 5000 || u.basketing.length > 500) throw new UserError("That sheet is too big for one race.");
  const str = (v: unknown) => (v === null || v === undefined ? "" : String(v)).trim();
  /** Optional numbers (Pidexx exports): kept only when they are real numbers. */
  const num = (k: string, v: unknown) => (typeof v === "number" && Number.isFinite(v) ? { [k]: v } : {});
  return {
    filename: str(u.filename).slice(0, 200) || "upload.xlsx",
    arrivals: u.arrivals.map((a, i) => ({
      row: Number(a?.row) || i + 2, fancier: str(a?.fancier), ring: str(a?.ring), date: str(a?.date), time: str(a?.time),
      ...num("distanceM", a?.distanceM), ...num("speed", a?.speed), ...num("lat", a?.lat), ...num("lon", a?.lon),
    })),
    basketing: u.basketing.map((b, i) => ({ row: Number(b?.row) || i + 2, fancier: str(b?.fancier), basketed: Number(b?.basketed) })),
  };
}

/** A Pidexx export carries each bird's distance; the template doesn't. */
export const givenDistances = (u: ImportUpload) => u.arrivals.some((a) => a.distanceM !== undefined);

async function computeFor(db: D1Database, race: RaceRow, upload: ImportUpload) {
  const given = givenDistances(upload);
  if (!race.liberation_time_local) throw new UserError("The race has no liberation time yet. It comes from Benzing once QRPC's race is liberated (or set it on the race page).");
  if (!race.location_id && !given) throw new UserError("Set the liberation site for this race first (the race page in admin). A Pidexx export doesn't need it.");
  const loc = race.location_id
    ? await db.prepare("SELECT name, lat, lon FROM location WHERE id = ?").bind(race.location_id).first<{ name: string; lat: number; lon: number }>()
    : null;
  if (!loc && !given) throw new UserError("The race's liberation site no longer exists.");
  const members = await db
    .prepare("SELECT name, loft_lat, loft_lon FROM fancier WHERE club_id = ?")
    .bind(race.club_id)
    .all<{ name: string; loft_lat: number | null; loft_lon: number | null }>();
  const noCoords = members.results.filter((m) => m.loft_lat === null || m.loft_lon === null).map((m) => m.name);
  const result = computeManualRace({
    liberation: { lat: loc?.lat ?? NaN, lon: loc?.lon ?? NaN, date: race.race_date, time: race.liberation_time_local },
    night: race.night_start && race.night_end ? { start: race.night_start, end: race.night_end } : null,
    members: given
      ? members.results.map((m) => ({ name: m.name, lat: m.loft_lat ?? NaN, lon: m.loft_lon ?? NaN }))
      : members.results.filter((m) => m.loft_lat !== null && m.loft_lon !== null).map((m) => ({ name: m.name, lat: m.loft_lat!, lon: m.loft_lon! })),
    arrivals: upload.arrivals,
    basketing: upload.basketing,
    givenDistances: given,
  });
  // A member without loft coordinates shows up as "not a member": say why.
  if (noCoords.length) result.errors = result.errors.map((e) => (noCoords.some((n) => e.includes(`"${n}"`)) ? `${e} (This member has no loft coordinates yet.)` : e));
  return { result, location: loc, given };
}

/** Checks a spreadsheet and shows the result it would give. Nothing is stored. */
export async function previewImport(ctx: Ctx, raceId: number, raw: unknown) {
  const race = await getRace(ctx.db, raceId);
  await manualClub(ctx.db, race.club_id);
  const { result } = await computeFor(ctx.db, race, cleanUpload(raw));
  return {
    errors: result.errors,
    warnings: result.warnings,
    arrivals: result.arrivals.map((a) => ({ ...a, speed: a.speedMilli / 1000, distanceKm: a.distanceM / 1000 })),
    entries: result.entries.map((e) => ({ ...e, distanceKm: e.distanceM / 1000 })),
    newMembers: result.newMembers.map((m) => m.name),
  };
}

/**
 * Stores a spreadsheet (or, with `raw` null, re-uses the last one) and turns it into the race result:
 * a sheet snapshot, basketed/returned per fancier and fresh drafts for every competition.
 */
export async function importManual(ctx: Ctx, raceId: number, actor: string, raw: unknown | null) {
  const now = ctx.now();
  const race = await getRace(ctx.db, raceId);
  await manualClub(ctx.db, race.club_id);
  let upload: ImportUpload;
  if (raw === null) {
    const last = await ctx.db
      .prepare("SELECT filename, arrivals_json, basketing_json FROM manual_import WHERE race_id = ? ORDER BY id DESC LIMIT 1")
      .bind(raceId)
      .first<{ filename: string; arrivals_json: string; basketing_json: string }>();
    if (!last) throw new UserError("Import the race's spreadsheet first.");
    upload = { filename: last.filename, arrivals: JSON.parse(last.arrivals_json), basketing: JSON.parse(last.basketing_json) };
  } else {
    upload = cleanUpload(raw);
  }
  const { result, location } = await computeFor(ctx.db, race, upload);
  if (result.errors.length) {
    const shown = result.errors.slice(0, 12).join("\n");
    throw new UserError(`The sheet has ${result.errors.length} problem${result.errors.length === 1 ? "" : "s"}, so nothing was imported:\n${shown}${result.errors.length > 12 ? "\n…" : ""}`);
  }
  if (result.arrivals.length === 0 && result.entries.length === 0) throw new UserError("The sheet has no birds basketed.");
  if (raw !== null) {
    await ctx.db
      .prepare("INSERT INTO manual_import (race_id, filename, arrivals_json, basketing_json, created_at, actor) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(raceId, upload.filename, JSON.stringify(upload.arrivals), JSON.stringify(upload.basketing), iso(now), actor)
      .run();
  }
  const ids = await upsertFanciers(ctx.db, race.club_id, result.entries.map((e) => ({ name: e.fancierName, benzingId: null })));
  // A Pidexx export carries each loft's position: fill in members who have none yet.
  const lofts = new Map<number, { lat: number; lon: number }>();
  for (const a of upload.arrivals) {
    const id = [...ids].find(([n]) => n.toLowerCase() === a.fancier.trim().replace(/\s+/g, " ").toLowerCase())?.[1];
    if (id !== undefined && a.lat !== undefined && a.lon !== undefined && !lofts.has(id)) lofts.set(id, { lat: a.lat, lon: a.lon });
  }
  if (lofts.size) {
    await ctx.db.batch(
      [...lofts].map(([id, c]) => ctx.db.prepare("UPDATE fancier SET loft_lat = ?, loft_lon = ? WHERE id = ? AND loft_lat IS NULL").bind(c.lat, c.lon, id)),
    );
  }
  const basketedTotal = result.entries.reduce((s, e) => s + e.basketed, 0);
  const point = location?.name ?? race.liberation_point;
  await storeSheet(ctx.db, race, result.arrivals, { liberationPoint: point, liberationTime: race.liberation_time_local, date: race.race_date }, `import:${upload.filename}`, now, [
    ...result.entries.map((e) => ({ fancierId: ids.get(e.fancierName)!, basketed: e.basketed, returned: e.returned })),
  ], {
    basketed: basketedTotal, fanciers: result.entries.length, minM: result.minDistanceM, maxM: result.maxDistanceM, point,
  });
  await audit(ctx.db, now, actor, raw === null ? "manual-recompute" : "manual-import", "race", raceId, {
    filename: upload.filename, arrivals: result.arrivals.length, basketed: basketedTotal, format: givenDistances(upload) ? "pidexx" : "template", newMembers: result.newMembers.map((m) => m.name),
  });
  const updated = await getRace(ctx.db, raceId);
  const drafts = await createDrafts(ctx.db, updated, actor, now, []);
  const added = result.newMembers.length ? [`Added as new members: ${result.newMembers.map((m) => m.name).join(", ")}.`] : [];
  const warnings = [...result.warnings, ...added, ...(await jointWarning(ctx.db, raceId))];
  return { drafts, changed: drafts.some((d) => d.changed), warnings };
}

async function jointWarning(db: D1Database, raceId: number): Promise<string[]> {
  const j = await db.prepare("SELECT r.name FROM joint_link l JOIN race r ON r.id = l.joint_race_id WHERE l.source_race_id = ?").bind(raceId).all<{ name: string }>();
  return j.results.map((r) => `The joint race "${r.name}" uses this race: open it and press Calculate results to bring it up to date.`);
}

/** Writes a sheet snapshot (only when changed), race_entry rows and the race's totals. */
async function storeSheet(
  db: D1Database,
  race: RaceRow,
  arrivals: readonly StoredArrival[],
  header: unknown,
  sourceUrl: string,
  now: Date,
  entries: { fancierId: number; basketed: number; returned: number }[],
  totals: { basketed: number; fanciers: number; minM: number | null; maxM: number | null; point: string | null },
) {
  const content = JSON.stringify(arrivals);
  const hash = await sha256(content);
  const prev = await latestSnapshot(db, race.id, "sheet");
  await db.batch([
    ...(!prev || prev.content_sha256 !== hash
      ? [
          db
            .prepare(
              `INSERT INTO snapshot (race_id, source, fetched_at, source_url, content_sha256, header_json, arrivals_json, arrival_count)
               VALUES (?, 'sheet', ?, ?, ?, ?, ?, ?)`,
            )
            .bind(race.id, iso(now), sourceUrl, hash, JSON.stringify(header), content, arrivals.length),
        ]
      : []),
    db.prepare("DELETE FROM race_entry WHERE race_id = ?").bind(race.id),
    ...entries.map((e) => db.prepare("INSERT INTO race_entry (race_id, fancier_id, basketed, returned) VALUES (?, ?, ?, ?)").bind(race.id, e.fancierId, e.basketed, e.returned)),
    db
      .prepare("UPDATE race SET basketed_total = ?, fanciers_total = ?, min_distance_m = ?, max_distance_m = ?, liberation_point = COALESCE(?, liberation_point), synced_at = ? WHERE id = ?")
      .bind(totals.basketed, totals.fanciers, totals.minM, totals.maxM, totals.point, iso(now), race.id),
  ]);
}

// ---------- joint races ----------

async function jointClub(db: D1Database, clubId: number) {
  const c = await getClub(db, clubId);
  if (c.source !== "joint") throw new UserError(`${c.name} is not the joint club.`);
  return c;
}

/** A joint race merges one race of each club (same liberation). It takes its name and date from the first. */
export async function createJointRace(ctx: Ctx, input: { sourceRaceIds?: number[]; name?: string }, actor: string) {
  await jointClub(ctx.db, ctx.clubId);
  const ids = [...new Set((input.sourceRaceIds ?? []).map(Number).filter(Boolean))];
  if (ids.length < 2) throw new UserError("Pick a race from at least two clubs.");
  const sources = await Promise.all(ids.map((id) => getRace(ctx.db, id)));
  const clubs = await Promise.all(sources.map((r) => getClub(ctx.db, r.club_id)));
  if (clubs.some((c) => c.source === "joint")) throw new UserError("A joint race can't include another joint race.");
  if (new Set(clubs.map((c) => c.id)).size !== clubs.length) throw new UserError("Pick one race per club.");
  const warnings: string[] = [];
  if (new Set(sources.map((r) => r.race_date)).size > 1) warnings.push("The races are on different dates. A joint race should be one liberation.");
  if (new Set(sources.map((r) => r.liberation_time_local ?? "")).size > 1) warnings.push("The liberation times differ. A joint race should be one liberation.");
  const first = sources[0]!;
  const name = input.name?.trim() || first.name;
  const res = await ctx.db
    .prepare(
      `INSERT INTO race (club_id, benzing_race_id, season, name, slug, race_date, liberation_time_local, liberation_point, kind, live_mode, location_id, night_start, night_end)
       VALUES (?, ${NEXT_LOCAL_ID}, ?, ?, ?, ?, ?, ?, ?, 'off', ?, ?, ?)`,
    )
    .bind(ctx.clubId, ctx.clubId, first.season, name, slug(name), first.race_date, first.liberation_time_local, first.liberation_point, first.kind, first.location_id, first.night_start, first.night_end)
    .run();
  const id = res.meta.last_row_id!;
  await ctx.db.batch(ids.map((s) => ctx.db.prepare("INSERT INTO joint_link (joint_race_id, source_race_id) VALUES (?, ?)").bind(id, s)));
  await audit(ctx.db, ctx.now(), actor, "joint-race-create", "race", id, { name, sources: ids });
  return { id, warnings };
}

/** Rebuilds a joint race from its clubs' current results and creates drafts for every competition. */
export async function rebuildJoint(ctx: Ctx, raceId: number, actor: string) {
  const now = ctx.now();
  const race = await getRace(ctx.db, raceId);
  await jointClub(ctx.db, race.club_id);
  const links = await ctx.db
    .prepare(
      `SELECT r.id, r.name, r.basketed_total, r.min_distance_m, r.max_distance_m, c.short_name,
              (SELECT arrivals_json FROM snapshot s WHERE s.race_id = r.id AND s.source = 'sheet' ORDER BY s.id DESC LIMIT 1) AS arrivals_json
       FROM joint_link l JOIN race r ON r.id = l.source_race_id JOIN club c ON c.id = r.club_id
       WHERE l.joint_race_id = ? ORDER BY c.display_order, c.id`,
    )
    .bind(raceId)
    .all<{ id: number; name: string; basketed_total: number | null; min_distance_m: number | null; max_distance_m: number | null; short_name: string; arrivals_json: string | null }>();
  if (links.results.length === 0) throw new UserError("This joint race has no club races linked.");
  const missing = links.results.filter((l) => !l.arrivals_json);
  const present = links.results.filter((l) => l.arrivals_json);
  if (present.length === 0) throw new UserError("None of the clubs has results for this race yet. Calculate their races first.");
  const sheets = present.map((l) => JSON.parse(l.arrivals_json!) as StoredArrival[]);
  const merged = mergeJoint(sheets);

  // Basketed / returned: every fancier of every linked race (also those with no birds home).
  const entries = await ctx.db
    .prepare(
      `SELECT f.name, e.basketed, e.returned, r.club_id FROM race_entry e JOIN fancier f ON f.id = e.fancier_id JOIN race r ON r.id = e.race_id
       WHERE e.race_id IN (SELECT source_race_id FROM joint_link WHERE joint_race_id = ?)`,
    )
    .bind(raceId)
    .all<{ name: string; basketed: number; returned: number; club_id: number }>();
  const warnings: string[] = missing.map((m) => `${m.short_name} has no results for ${m.name} yet, so the joint result leaves them out. Calculate again once they do.`);
  const byName = new Map<string, { basketed: number; returned: number; clubs: Set<number> }>();
  for (const e of entries.results) {
    const t = byName.get(e.name) ?? { basketed: 0, returned: 0, clubs: new Set<number>() };
    t.basketed += e.basketed;
    t.returned += e.returned;
    t.clubs.add(e.club_id);
    byName.set(e.name, t);
  }
  for (const [name, t] of byName) if (t.clubs.size > 1) warnings.push(`${name} flies in more than one club; the joint result counts them as one fancier.`);
  // loftBasketed must be the fancier's joint total.
  const arrivals = merged.map((a) => ({ ...a, loftBasketed: byName.get(a.fancierName)?.basketed ?? a.loftBasketed }));

  const ids = await upsertFanciers(ctx.db, race.club_id, [...byName.keys()].map((name) => ({ name, benzingId: null })));
  const mins = links.results.map((l) => l.min_distance_m).filter((x): x is number => x !== null);
  const maxs = links.results.map((l) => l.max_distance_m).filter((x): x is number => x !== null);
  await storeSheet(
    ctx.db,
    race,
    arrivals,
    { liberationPoint: race.liberation_point, liberationTime: race.liberation_time_local, date: race.race_date, sources: links.results.map((l) => l.id) },
    `joint:${links.results.map((l) => l.id).join(",")}`,
    now,
    [...byName].map(([name, t]) => ({ fancierId: ids.get(name)!, basketed: t.basketed, returned: t.returned })),
    {
      basketed: links.results.reduce((s, l) => s + (l.basketed_total ?? 0), 0),
      fanciers: byName.size,
      minM: mins.length ? Math.min(...mins) : null,
      maxM: maxs.length ? Math.max(...maxs) : null,
      point: null,
    },
  );
  await audit(ctx.db, now, actor, "joint-rebuild", "race", raceId, { sources: links.results.map((l) => l.id), arrivals: arrivals.length });
  const drafts = await createDrafts(ctx.db, await getRace(ctx.db, raceId), actor, now, []);
  return { drafts, changed: drafts.some((d) => d.changed), warnings };
}
