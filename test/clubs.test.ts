import { describe, expect, it } from "vitest";
import { createClub, createJointRace, createManualRace, deleteRace, importManual, listClubs, listMembers, previewImport, saveLocation, saveMember, updateManualRace } from "../src/server/clubs";
import { adminRaceDetail, championship, home, listRaces, raceDetail } from "../src/server/queries";
import { calculateResults, publish, syncRaces, type Ctx } from "../src/server/services";
import { handleApi } from "../src/server/api";
import type { Env } from "../src/server/env";
import { testDb } from "./helpers/d1";
import { fakeBenzing } from "./helpers/fakeBenzing";

const ADMIN = "admin@example.com";
const NOW = new Date("2026-11-18T08:00:00Z");

/** Counts D1 queries (the free plan allows 50 per request). */
function setup() {
  const db = testDb();
  let queries = 0;
  let inBatch = false;
  const counted = { ...db, prepare: (sql: string) => db.prepare(sql), batch: (s: Parameters<typeof db.batch>[0]) => db.batch(s) };
  counted.prepare = (sql: string) => {
    const st = db.prepare(sql);
    const wrap = (s: ReturnType<typeof db.prepare>): ReturnType<typeof db.prepare> => ({
      bind: (...v: unknown[]) => wrap(s.bind(...v)),
      first: (<T>() => (queries++, s.first<T>())) as typeof s.first,
      all: (<T>() => (queries++, s.all<T>())) as typeof s.all,
      // Statements inside a batch go to D1 in one call.
      run: () => (inBatch || queries++, s.run()),
    });
    return wrap(st);
  };
  counted.batch = async (s) => {
    queries++;
    inBatch = true;
    try {
      return await db.batch(s);
    } finally {
      inBatch = false;
    }
  };
  const fake = fakeBenzing({});
  const base: Omit<Ctx, "clubId"> = { db: counted, benzing: fake.client, now: () => NOW };
  return { db: counted, base, count: () => queries, reset: () => (queries = 0) };
}

async function manualClubWithRace(s: ReturnType<typeof setup>) {
  const { id: clubId, jointId } = await createClub({ ...s.base, clubId: 1 }, { name: "Komani Pigeon Club", shortName: "KPC" }, ADMIN);
  const ctx: Ctx = { ...s.base, clubId };
  const { id: locationId } = await saveLocation(ctx, { name: "Mooi River", lat: "29°12'30\"S", lon: "29.99" }, ADMIN);
  await saveMember(ctx, { name: "Anna Smith", lat: "-31.9", lon: "26.88" }, ADMIN);
  await saveMember(ctx, { name: "Ben Jones", lat: "-31.91", lon: "26.87" }, ADMIN);
  await saveMember(ctx, { name: "Cara Lee", lat: "-31.92", lon: "26.86" }, ADMIN);
  const { id: raceId } = await createManualRace(ctx, { name: "Mooi River", date: "2026-07-04", locationId: locationId as number, liberationTime: "08:15", nightStart: "18:00", nightEnd: "06:30" }, ADMIN);
  return { ctx, clubId, jointId, raceId: raceId as number };
}

const upload = {
  filename: "mooi.xlsx",
  arrivals: [
    { row: 2, fancier: "Anna Smith", ring: "ZA-2026-KPC-1", date: "2026-07-04", time: "13:10:00" },
    { row: 3, fancier: "Ben Jones", ring: "ZA-2026-KPC-2", date: "2026-07-04", time: "13:00:00" },
    { row: 4, fancier: "Anna Smith", ring: "ZA-2026-KPC-3", date: "2026-07-05", time: "07:00:00" },
  ],
  basketing: [
    { row: 2, fancier: "Anna Smith", basketed: 4 },
    { row: 3, fancier: "Ben Jones", basketed: 2 },
    { row: 4, fancier: "Cara Lee", basketed: 3 },
  ],
};

describe("clubs", () => {
  it("creating a club adds the joint club and copies QRPC's competitions", async () => {
    const s = setup();
    const { clubId, jointId } = await manualClubWithRace(s);
    expect((await listClubs(s.db)).map((c) => [c.short_name, c.source])).toEqual([["QRPC", "benzing"], ["KPC", "manual"], ["Joint", "joint"]]);
    const slugs = async (id: number) => (await s.db.prepare("SELECT slug FROM competition WHERE club_id = ? ORDER BY slug").bind(id).all<{ slug: string }>()).results.map((r) => r.slug);
    expect(await slugs(clubId)).toEqual(await slugs(1));
    expect(await slugs(jointId)).toEqual(await slugs(1));
    // Second club: no second joint club.
    const again = await createClub({ ...s.base, clubId: 1 }, { name: "Another", shortName: "AN" }, ADMIN);
    expect(again.jointId).toBe(jointId);
    await expect(createClub({ ...s.base, clubId: 1 }, { name: "another", shortName: "X" }, ADMIN)).rejects.toThrow(/already exists/);
  });

  it("members need readable coordinates and unique names", async () => {
    const s = setup();
    const { ctx } = await manualClubWithRace(s);
    await expect(saveMember(ctx, { name: "Dan", lat: "x", lon: "26" }, ADMIN)).rejects.toThrow(/latitude/);
    await expect(saveMember(ctx, { name: "anna smith", lat: "-31", lon: "26" }, ADMIN)).rejects.toThrow(/already a member/);
    await expect(saveMember({ ...ctx, clubId: 1 }, { name: "Dan", lat: "-31", lon: "26" }, ADMIN)).rejects.toThrow(/not from a spreadsheet/);
    expect((await listMembers(s.db, ctx.clubId)).map((m) => m.name)).toEqual(["Anna Smith", "Ben Jones", "Cara Lee"]);
  });
});

describe("spreadsheet import", () => {
  it("previews, imports, drafts every competition, publishes, and stays inside the D1 query budget", async () => {
    const s = setup();
    const { ctx, raceId, clubId } = await manualClubWithRace(s);
    const p = await previewImport(ctx, raceId, upload);
    expect(p.errors).toEqual([]);
    expect(p.arrivals.map((a) => [a.position, a.fancierName, a.arrivalDay])).toEqual([
      [1, "Ben Jones", 1], [2, "Anna Smith", 1], [3, "Anna Smith", 2],
    ]);
    expect(p.entries.find((e) => e.fancierName === "Cara Lee")).toMatchObject({ basketed: 3, returned: 0 });
    expect(await s.db.prepare("SELECT COUNT(*) AS n FROM snapshot").first()).toEqual({ n: 0 });

    s.reset();
    const res = await importManual(ctx, raceId, ADMIN, upload);
    expect(s.count()).toBeLessThan(50);
    expect(res.changed).toBe(true);
    const race = await s.db.prepare("SELECT basketed_total, fanciers_total, min_distance_m, max_distance_m, liberation_point FROM race WHERE id = ?").bind(raceId).first();
    expect(race).toMatchObject({ basketed_total: 9, fanciers_total: 3, liberation_point: "Mooi River" });
    const admin = await adminRaceDetail(s.db, raceId, NOW);
    expect(admin.results.filter((r) => r.draft).length).toBeGreaterThan(3);
    expect(admin.entries.map((e) => [e.fancierName, e.basketed, e.returned])).toEqual([["Anna Smith", 4, 2], ["Ben Jones", 2, 1], ["Cara Lee", 3, 0]]);

    await publish(ctx, raceId, ADMIN, false);
    const champ = await championship(s.db, clubId, "five-bird", 2026);
    // N = 3 birds: Ben 3 points, Anna 2 + 1. Equal totals share first place.
    expect(champ.standings.map((x) => [x.rank, x.total]).sort()).toEqual([[1, 3], [1, 3]]);
    // QRPC's standings are untouched.
    expect((await championship(s.db, 1, "five-bird", 2026)).standings).toEqual([]);
    expect((await listRaces(s.db, clubId, 2026, NOW))[0]).toMatchObject({ hasImport: true, state: "published" });
    expect((await home(s.db, clubId, NOW)).championshipTop5).toHaveLength(2);

    // Same sheet again: nothing changes.
    expect((await importManual(ctx, raceId, ADMIN, upload)).changed).toBe(false);
    // Changing the liberation time recomputes speeds from the stored sheet.
    const re = await updateManualRace(ctx, raceId, { name: "Mooi River", date: "2026-07-04", locationId: 1, liberationTime: "08:00", nightStart: "18:00", nightEnd: "06:30" }, ADMIN);
    expect(re.changed).toBe(true);
    await expect(deleteRace(ctx, raceId, ADMIN)).rejects.toThrow(/already has results/);
  });

  it("refuses a sheet with problems and stores nothing", async () => {
    const s = setup();
    const { ctx, raceId } = await manualClubWithRace(s);
    const bad = { ...upload, arrivals: [...upload.arrivals, { row: 5, fancier: "Zed", ring: "R9", date: "2026-07-04", time: "13:00" }] };
    expect((await previewImport(ctx, raceId, bad)).errors[0]).toMatch(/"Zed" is not a member/);
    await expect(importManual(ctx, raceId, ADMIN, bad)).rejects.toThrow(/1 problem/);
    expect(await s.db.prepare("SELECT COUNT(*) AS n FROM manual_import").first()).toEqual({ n: 0 });
    await expect(importManual(ctx, raceId, ADMIN, null)).rejects.toThrow(/Import the race's spreadsheet first/);
  });

  it("needs a liberation site and time", async () => {
    const s = setup();
    const { ctx } = await manualClubWithRace(s);
    const { id } = await createManualRace(ctx, { name: "Training 1", date: "2026-05-01", kind: "training" }, ADMIN);
    await expect(previewImport(ctx, id as number, upload)).rejects.toThrow(/no liberation time/);
    const { id: noSite } = await createManualRace(ctx, { name: "Training 2", date: "2026-05-02", kind: "training", liberationTime: "08:00" }, ADMIN);
    await expect(previewImport(ctx, noSite as number, upload)).rejects.toThrow(/liberation site/);
    await expect(createManualRace(ctx, { name: "X", date: "2026-05-01", nightStart: "06:00", nightEnd: "18:00" }, ADMIN)).rejects.toThrow(/evening/);
    await deleteRace(ctx, id as number, ADMIN);
  });
});

describe("joint races", () => {
  it("merges a Benzing race and a spreadsheet race by speed into the joint club's own results", async () => {
    const s = setup();
    const qrpc: Ctx = { ...s.base, clubId: 1 };
    await syncRaces(qrpc, 2026, ADMIN);
    const mooi = (await s.db.prepare("SELECT id FROM race WHERE benzing_race_id = 6975").first<{ id: number }>())!.id;
    await calculateResults(qrpc, mooi, ADMIN);
    const { ctx, raceId, jointId } = await manualClubWithRace(s);
    const jctx: Ctx = { ...s.base, clubId: jointId };
    await expect(createJointRace(jctx, { sourceRaceIds: [mooi] }, ADMIN)).rejects.toThrow(/at least two/);
    const { id: joint } = await createJointRace(jctx, { sourceRaceIds: [mooi, raceId] }, ADMIN);
    // A club without results yet is left out, with a warning.
    expect((await calculateResults(jctx, joint, ADMIN)).warnings.join()).toMatch(/KPC has no results for Mooi River/);

    await importManual(ctx, raceId, ADMIN, upload);
    s.reset();
    const res = await calculateResults(jctx, joint, ADMIN);
    expect(s.count()).toBeLessThan(50);
    expect(res.changed).toBe(true);
    await publish(jctx, joint, ADMIN, false);
    const d = await raceDetail(s.db, joint, NOW);
    expect(d.fullResult).toHaveLength(265 + 3);
    const speeds = d.fullResult.map((a) => a.speed);
    expect([...speeds].sort((a, b) => b - a)).toEqual(speeds);
    expect(d.fullResult.map((a) => a.fancierName)).toContain("Ben Jones");
    expect(d.race.basketed).toBe(372 + 9);
    expect(d.entries.find((e) => e.fancierName === "Cara Lee")).toMatchObject({ basketed: 3, returned: 0 });
    const champ = await championship(s.db, jointId, "five-bird", 2026);
    expect(champ.standings.length).toBe(7 + 2);

    // A re-import of a club race tells the admin the joint race needs recalculating.
    const again = await importManual(ctx, raceId, ADMIN, { ...upload, filename: "v2.xlsx", arrivals: upload.arrivals.slice(0, 2) });
    expect(again.warnings.join()).toMatch(/joint race "MooiRiver"/);
    await expect(deleteRace(ctx, raceId, ADMIN)).rejects.toThrow(/already has results|joint race uses/);
  });
});

describe("API: ?org= selects the club", () => {
  it("serves clubs and per-club races; admin creates members over HTTP", async () => {
    const s = setup();
    const { clubId } = await manualClubWithRace(s);
    const env = { DB: s.db, SESSION_SECRET: "x".repeat(32), DEV_ADMIN_EMAIL: ADMIN } as unknown as Env;
    const req = (path: string, init: RequestInit = {}) =>
      new Request(`http://localhost${path}`, { ...init, headers: { "X-QRPC": "1", "Content-Type": "application/json", ...(init.headers ?? {}) } });
    const clubs = await (await handleApi(req("/api/clubs"), env, { now: () => NOW })).json();
    expect(clubs.map((c: { shortName: string }) => c.shortName)).toEqual(["QRPC", "KPC", "Joint"]);
    const races = await (await handleApi(req(`/api/admin/races?org=${clubId}&season=2026`), env, { now: () => NOW })).json();
    expect(races.map((r: { name: string }) => r.name)).toEqual(["Mooi River"]);
    const add = await handleApi(req(`/api/admin/members?org=${clubId}`, { method: "POST", body: JSON.stringify({ name: "Dan Dee", lat: "-31.5", lon: "26.5" }) }), env, { now: () => NOW });
    expect(add.status).toBe(200);
    expect((await handleApi(req("/api/seasons?org=99"), env, { now: () => NOW })).status).toBe(404);
  });
});
