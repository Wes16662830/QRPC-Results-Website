import { describe, expect, it } from "vitest";
import { createClub, createManualRace, saveLocation, saveMember } from "../src/server/clubs";
import { listRaces } from "../src/server/queries";
import { type Ctx } from "../src/server/services";
import { dismissSubmission, getSubmission, importSubmission, listSubmissions, setUploadCode, submitInfo, submitPreview, submitSheet } from "../src/server/submissions";
import { testDb } from "./helpers/d1";
import { fakeBenzing } from "./helpers/fakeBenzing";

const ADMIN = "admin@example.com";
const NOW = new Date("2026-11-18T08:00:00Z");
const IP = "203.0.113.9";

const sheet = {
  filename: "mooi.xlsx",
  arrivals: [
    { row: 2, fancier: "Anna Smith", ring: "ZA-2026-KPC-1", date: "2026-07-04", time: "13:10:00" },
    { row: 3, fancier: "Ben Jones", ring: "ZA-2026-KPC-2", date: "2026-07-04", time: "13:00:00" },
  ],
  basketing: [
    { row: 2, fancier: "Anna Smith", basketed: 4 },
    { row: 3, fancier: "Ben Jones", basketed: 2 },
  ],
};

async function setup() {
  const db = testDb();
  const base = { db, benzing: fakeBenzing({}).client, now: () => NOW };
  const { id: clubId } = await createClub({ ...base, clubId: 1 }, { name: "Komani Pigeon Club", shortName: "KPC" }, ADMIN);
  const ctx: Ctx = { ...base, clubId };
  const { id: loc } = await saveLocation(ctx, { name: "Mooi River", lat: "-29.21", lon: "29.99" }, ADMIN);
  await saveMember(ctx, { name: "Anna Smith", lat: "-31.9", lon: "26.88" }, ADMIN);
  await saveMember(ctx, { name: "Ben Jones", lat: "-31.91", lon: "26.87" }, ADMIN);
  const { id: raceId } = await createManualRace(ctx, { name: "Mooi River", date: "2026-07-04", locationId: loc as number, liberationTime: "08:15" }, ADMIN);
  return { db, ctx, clubId, raceId: raceId as number };
}

describe("race sheet drop-off", () => {
  it("needs the club's upload code; wrong codes are rate limited", async () => {
    const { ctx, clubId, raceId } = await setup();
    await expect(submitSheet(ctx, { ...sheet, raceId, code: "x", submittedBy: "Sec" }, IP)).rejects.toThrow(/no upload code yet/);
    await expect(setUploadCode(ctx, clubId, "short", ADMIN)).rejects.toThrow(/at least 6/);
    await expect(setUploadCode(ctx, 1, "komani-2026", ADMIN)).rejects.toThrow(/not from a spreadsheet/);
    await setUploadCode(ctx, clubId, "komani-2026", ADMIN);
    expect((await submitInfo(ctx.db, clubId)).uploadCodeSet).toBe(true);
    for (let i = 0; i < 10; i++) await expect(submitSheet(ctx, { ...sheet, raceId, code: "nope", submittedBy: "Sec" }, IP)).rejects.toThrow(/Wrong upload code/);
    await expect(submitSheet(ctx, { ...sheet, raceId, code: "komani-2026", submittedBy: "Sec" }, IP)).rejects.toThrow(/Too many attempts/);
  });

  it("secretary checks and sends; admin sees it waiting and imports it into the race", async () => {
    const { db, ctx, clubId, raceId } = await setup();
    await setUploadCode(ctx, clubId, "komani-2026", ADMIN);
    const info = await submitInfo(db, clubId);
    expect(info.members).toEqual(["Anna Smith", "Ben Jones"]);
    expect(info.races[0]).toMatchObject({ id: raceId, ready: true, published: false });

    const p = await submitPreview(ctx, { ...sheet, raceId, code: "komani-2026" }, IP);
    expect(p.errors).toEqual([]);
    expect(p.arrivals[0]!.fancierName).toBe("Ben Jones");

    await expect(submitSheet(ctx, { ...sheet, raceId, code: "komani-2026", submittedBy: "" }, IP)).rejects.toThrow(/your name/);
    const { id } = await submitSheet(ctx, { ...sheet, raceId, code: "komani-2026", submittedBy: "KPC Secretary", fileBase64: "UEsDBA==" }, IP);
    // Nothing imported yet.
    expect((await listRaces(db, clubId, 2026, NOW))[0]).toMatchObject({ calculated: false });
    const pending = await listSubmissions(db, clubId);
    expect(pending[0]).toMatchObject({ id, status: "pending", raceName: "Mooi River", submittedBy: "KPC Secretary", arrivals: 2, fanciers: 2, hasFile: true });
    expect(await db.prepare("SELECT source, level FROM alert").first()).toEqual({ source: "submission", level: "info" });
    expect((await getSubmission(db, id as number)).fileBase64).toBe("UEsDBA==");

    const res = await importSubmission({ ...ctx, clubId: 1 }, id as number, undefined, ADMIN);
    expect(res.changed).toBe(true);
    expect((await listRaces(db, clubId, 2026, NOW))[0]).toMatchObject({ calculated: true, draftWaiting: true });
    expect((await listSubmissions(db, clubId))[0]).toMatchObject({ status: "imported", handledBy: ADMIN });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM alert WHERE resolved_at IS NULL").first()).toEqual({ n: 0 });
    await expect(importSubmission(ctx, id as number, raceId, ADMIN)).rejects.toThrow(/already imported/);
  });

  it("a sheet for a race not on the site yet waits until the admin picks the race; or is dismissed", async () => {
    const { db, ctx, clubId, raceId } = await setup();
    await setUploadCode(ctx, clubId, "komani-2026", ADMIN);
    await expect(submitSheet(ctx, { ...sheet, code: "komani-2026", submittedBy: "Sec" }, IP)).rejects.toThrow(/say in the note/);
    const { id } = await submitSheet(ctx, { ...sheet, code: "komani-2026", submittedBy: "Sec", note: "Mooi River, 4 July" }, IP);
    await expect(importSubmission(ctx, id as number, undefined, ADMIN)).rejects.toThrow(/Pick the race/);
    await expect(importSubmission(ctx, id as number, 999, ADMIN)).rejects.toThrow(/not found/i);
    expect((await importSubmission(ctx, id as number, raceId, ADMIN)).raceId).toBe(raceId);

    const { id: id2 } = await submitSheet(ctx, { ...sheet, code: "komani-2026", submittedBy: "Sec", note: "duplicate" }, IP);
    await dismissSubmission(ctx, id2 as number, ADMIN);
    expect((await getSubmission(db, id2 as number)).status).toBe("dismissed");
  });
});
