import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { computeManualRace } from "../src/core/manual/speed";
import { createClub, deleteRace, importManual, listMembers, mirrorRaces, previewImport, saveLocation, updateManualRace } from "../src/server/clubs";
import { raceDetail } from "../src/server/queries";
import { calculateResults, getRace, publish, syncRaces, type Ctx } from "../src/server/services";
import { pidexxCoord, readSheet } from "../src/web/admin/excel";
import { testDb } from "./helpers/d1";
import { fakeBenzing } from "./helpers/fakeBenzing";

const ADMIN = "admin@example.com";
const NOW = new Date("2026-11-18T08:00:00Z");

/** Same columns and value formats as a real Pidexx result export (made-up fanciers). */
async function pidexxFile(rows: (string | number | null)[][]): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet2");
  wb.addWorksheet("Sheet1");
  ws.addRow([null, "CC", "YY", "ClCd", "Number", "Chip Nr", "S", "Col", "Clocking", "Arrival Time", "Fancier Number", "First Name", "Last Name", "Name for Clock", "Longitude", "Latitude", "Duration", "Distance", "Speed", "minutes", "Nom"]);
  for (const r of rows) ws.addRow(r);
  return new File([await wb.xlsx.writeBuffer()], "pidexx.xlsx");
}

describe("Pidexx export", () => {
  it("reads rings, clock times, distances, speeds and DDMMSSs coordinates", async () => {
    expect(pidexxCoord(-3153599)).toBeCloseTo(-31.8999722, 6);
    expect(pidexxCoord(2619574)).toBeCloseTo(26.3326111, 6);
    expect(pidexxCoord(26.5)).toBe(26.5);
    const file = await pidexxFile([
      [1, "ZA", 24, "BORD", 3376, null, "h", "CH", 202505310952560, "2025.05.31 09:52:56,0", 3, "Anna", "Smith", "Anna Smith", 2619574, -3153599, "1:54:56,0", 141.726, 1233.119, 114.93, "NOM"],
      [2, "ZA", 24, "OUD", 198, null, "c", "BBWF", 202505310957130, null, 1, "Ben", "Jones", "", 2618283, -3206532, "1:59:13,0", "153,465", "1287,282", 119.2, "NOM"],
    ]);
    const sheet = await readSheet(file, "2025-05-31");
    expect(sheet.format).toBe("pidexx");
    expect(sheet.basketing).toEqual([]);
    expect(sheet.arrivals[0]).toEqual({
      row: 2, fancier: "Anna Smith", ring: "ZA-24-BORD-3376", date: "2025-05-31", time: "09:52:56", distanceM: 141726, speed: 1233.119, lat: -31.8999722, lon: 26.3326111,
    });
    // No "Name for Clock": first + last name. No Arrival Time: the Clocking number. Decimal commas.
    expect(sheet.arrivals[1]).toMatchObject({ fancier: "Ben Jones", date: "2025-05-31", time: "09:57:13", distanceM: 153465, speed: 1287.282 });
  });

  it("uses the file's distances, accepts new fanciers and flags speeds from another liberation time", () => {
    const base = {
      liberation: { lat: NaN, lon: NaN, date: "2025-05-31", time: "07:58:00" },
      night: null,
      members: [{ name: "Anna Smith", lat: NaN, lon: NaN }],
      basketing: [{ row: 1, fancier: "anna smith", basketed: 3 }, { row: 2, fancier: "Ben Jones", basketed: 2 }],
      givenDistances: true,
    };
    const arrivals = [
      { row: 2, fancier: "Anna Smith", ring: "ZA-24-B-1", date: "2025-05-31", time: "09:52:56", distanceM: 141726, speed: 1233.119, lat: -31.9, lon: 26.33 },
      { row: 3, fancier: "Ben Jones", ring: "ZA-24-B-2", date: "2025-05-31", time: "09:57:13", distanceM: 153465, speed: 1287.282, lat: -32.11, lon: 26.31 },
    ];
    const r = computeManualRace({ ...base, arrivals });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.arrivals.map((a) => [a.fancierName, a.speedMilli, a.distanceM])).toEqual([
      ["Ben Jones", 1287282, 153465],
      ["Anna Smith", 1233119, 141726],
    ]);
    expect(r.newMembers).toEqual([{ name: "Ben Jones", lat: -32.11, lon: 26.31 }]);

    // The race says 08:00:00 but Pidexx used 07:58:00.
    const late = computeManualRace({ ...base, liberation: { ...base.liberation, time: "08:00:00" }, arrivals });
    expect(late.warnings.join()).toMatch(/2 speeds in the file differ from ours. The file seems to use liberation at 07:58:00; this race has 08:00:00/);

    // A file from another race (a year off) is refused.
    const wrong = computeManualRace({ ...base, liberation: { ...base.liberation, date: "2024-05-31" }, arrivals });
    expect(wrong.errors.join()).toMatch(/days after the race/);
    // Birds basketed are still required.
    expect(computeManualRace({ ...base, basketing: [], arrivals }).errors.join()).toMatch(/no birds basketed/);
  });
});

describe("QRPC's races are copied to the other clubs", () => {
  async function setup() {
    const db = testDb();
    const base = { db, benzing: fakeBenzing({}).client, now: () => NOW };
    const qrpc: Ctx = { ...base, clubId: 1 };
    await syncRaces(qrpc, 2026, ADMIN);
    const mooi = (await db.prepare("SELECT * FROM race WHERE benzing_race_id = 6975").first<{ id: number; race_date: string; liberation_time_local: string }>())!;
    const { id: clubId, jointId } = await createClub(qrpc, { name: "Komani Pigeon Club", shortName: "KPC" }, ADMIN);
    const copy = (club: number) => db.prepare("SELECT * FROM race WHERE club_id = ? AND mirror_of = ?").bind(club, mooi.id).first<{ id: number }>();
    return { db, base, qrpc, mooi, clubId, jointId, ctx: { ...base, clubId } as Ctx, kpcRace: (await copy(clubId))!.id, jointRace: (await copy(jointId))!.id };
  }

  it("each club and the joint club get every Benzing race of the season, which follows Benzing", async () => {
    const { db, qrpc, mooi, clubId, jointId, ctx, kpcRace, jointRace } = await setup();
    const n = async (club: number) => (await db.prepare("SELECT COUNT(*) AS n FROM race WHERE club_id = ?").bind(club).first<{ n: number }>())!.n;
    const qrpcRaces = (await db.prepare("SELECT COUNT(*) AS n FROM race WHERE club_id = 1 AND kind = 'race' AND season = 2026").first<{ n: number }>())!.n;
    expect(await n(clubId)).toBe(qrpcRaces);
    expect(await n(jointId)).toBe(qrpcRaces);
    const links = await db.prepare("SELECT source_race_id AS id FROM joint_link WHERE joint_race_id = ? ORDER BY 1").bind(jointRace).all<{ id: number }>();
    expect(links.results.map((l) => l.id)).toEqual([mooi.id, kpcRace].sort((a, b) => a - b));
    expect(await getRace(db, kpcRace)).toMatchObject({ race_date: mooi.race_date, liberation_time_local: mooi.liberation_time_local, live_mode: "off" });

    // A re-sync is idempotent and carries Benzing's changes over.
    await db.prepare("UPDATE race SET liberation_time_local = '07:30:00' WHERE id = ?").bind(mooi.id).run();
    await syncRaces(qrpc, 2026, ADMIN);
    await mirrorRaces(db, 2026);
    expect(await n(clubId)).toBe(qrpcRaces);
    expect((await getRace(db, kpcRace)).liberation_time_local).toBe(mooi.liberation_time_local); // sync restored Benzing's time
    // A liberation site named like the race is picked up; name and time can't be changed on a copy.
    const { id: site } = await saveLocation(ctx, { name: "mooiriver", lat: "-29.21", lon: "29.99" }, ADMIN);
    expect((await getRace(db, kpcRace)).location_id).toBe(site);
    await updateManualRace(ctx, kpcRace, { name: "Renamed", date: "2026-01-01", liberationTime: "06:00", locationId: site as number, nightStart: "18:30", nightEnd: "06:00" }, ADMIN);
    expect(await getRace(db, kpcRace)).toMatchObject({ name: "MooiRiver", liberation_time_local: mooi.liberation_time_local, night_start: "18:30:00" });
    await expect(deleteRace(ctx, kpcRace, ADMIN)).rejects.toThrow(/copied from QRPC/);
  });

  it("a Pidexx export goes into the copied race without a liberation site; the joint race combines both clubs", async () => {
    const { db, qrpc, mooi, jointId, ctx, kpcRace, jointRace } = await setup();
    const [h, m] = mooi.liberation_time_local.split(":").map(Number) as [number, number];
    const at = (mins: number) => `${String(h + Math.floor((m + mins) / 60)).padStart(2, "0")}:${String((m + mins) % 60).padStart(2, "0")}:00`;
    // 450 km in 360 min = 1250 m/min: well behind QRPC's winners.
    const sheet = {
      filename: "pidexx.xlsx",
      arrivals: [
        { row: 2, fancier: "Anna Smith", ring: "ZA-24-KPC-1", date: mooi.race_date, time: at(360), distanceM: 450000, speed: 1250, lat: -31.9, lon: 26.88 },
        { row: 3, fancier: "Ben Jones", ring: "ZA-24-KPC-2", date: mooi.race_date, time: at(400), distanceM: 452000, speed: 1130, lat: -31.91, lon: 26.87 },
      ],
      basketing: [{ row: 1, fancier: "Anna Smith", basketed: 4 }, { row: 2, fancier: "Ben Jones", basketed: 2 }, { row: 3, fancier: "Cara Lee", basketed: 1 }],
    };
    const p = await previewImport(ctx, kpcRace, sheet);
    expect(p.errors).toEqual([]);
    expect(p.newMembers).toEqual(["Anna Smith", "Ben Jones", "Cara Lee"]);
    const res = await importManual(ctx, kpcRace, ADMIN, sheet);
    expect(res.warnings.join()).toMatch(/Added as new members: Anna Smith, Ben Jones, Cara Lee/);
    const members = await listMembers(db, ctx.clubId);
    expect(members.find((x) => x.name === "Anna Smith")).toMatchObject({ lat: -31.9, lon: 26.88 });
    expect(members.find((x) => x.name === "Cara Lee")).toMatchObject({ lat: null });
    // Recompute re-uses the stored rows (still with the file's distances).
    await calculateResults(ctx, kpcRace, ADMIN);

    const jctx: Ctx = { ...ctx, clubId: jointId };
    expect((await calculateResults(jctx, jointRace, ADMIN)).warnings.join()).toMatch(/QRPC has no results/);
    await calculateResults(qrpc, mooi.id, ADMIN);
    const j = await calculateResults(jctx, jointRace, ADMIN);
    expect(j.warnings).toEqual([]);
    await publish(jctx, jointRace, ADMIN, false);
    const d = await raceDetail(db, jointRace, NOW);
    expect(d.fullResult).toHaveLength(265 + 2);
    expect(d.race.basketed).toBe(372 + 7);
  });
});
