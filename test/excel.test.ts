import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildTemplate, cellDate, cellTime, readSheet } from "../src/web/admin/excel";

const race = { name: "Mooi River", date: "2026-07-04", liberationTime: "08:15:00", liberationPoint: "Mooi River", clubName: "Komani PC" };

async function fill(blob: Blob, edit: (wb: ExcelJS.Workbook) => void): Promise<File> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await blob.arrayBuffer());
  edit(wb);
  const buf = await wb.xlsx.writeBuffer();
  return new File([buf], "filled.xlsx");
}

describe("race spreadsheet", () => {
  it("template → filled in → read back", async () => {
    const blob = await buildTemplate(race, ["Anna Smith", "Ben Jones", "Cara Lee"]);
    const file = await fill(blob, (wb) => {
      expect(wb.worksheets.map((w) => w.name)).toEqual(["Instructions", "Basketing", "Arrivals", "Members"]);
      const b = wb.getWorksheet("Basketing")!;
      expect(b.getCell("A2").value).toBe("Anna Smith");
      b.getCell("B2").value = 4;
      b.getCell("B3").value = 2; // Cara Lee (row 4) left empty: didn't send birds
      const a = wb.getWorksheet("Arrivals")!;
      // Excel time cell: a Date on 1899-12-30, date left empty (= liberation day)
      a.getRow(2).values = ["Anna Smith", "ZA-2026-KPC-1", null, new Date(Date.UTC(1899, 11, 30, 13, 10, 5))];
      // Typed as text, South African date order
      a.getRow(3).values = ["Ben Jones", "ZA-2026-KPC-2", "05/07/2026", "07.01.00"];
      // Numbers: an Excel date serial and a time fraction
      a.getRow(5).values = ["Anna Smith", "ZA-2026-KPC-3", 46208, 0.5];
    });
    const parsed = await readSheet(file, race.date);
    expect(parsed.basketing).toEqual([
      { row: 2, fancier: "Anna Smith", basketed: 4 },
      { row: 3, fancier: "Ben Jones", basketed: 2 },
    ]);
    expect(parsed.arrivals).toEqual([
      { row: 2, fancier: "Anna Smith", ring: "ZA-2026-KPC-1", date: "2026-07-04", time: "13:10:05" },
      { row: 3, fancier: "Ben Jones", ring: "ZA-2026-KPC-2", date: "2026-07-05", time: "07:01:00" },
      { row: 5, fancier: "Anna Smith", ring: "ZA-2026-KPC-3", date: "2026-07-05", time: "12:00:00" },
    ]);
  });

  it("explains a wrong workbook", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Sheet1");
    const file = new File([await wb.xlsx.writeBuffer()], "x.xlsx");
    await expect(readSheet(file, race.date)).rejects.toThrow(/needs sheets named "Arrivals" and "Basketing"/);
    await expect(readSheet(new File(["not excel"], "x.xlsx"), race.date)).rejects.toThrow(/can't be read/);
  });

  it("cell conversions", () => {
    expect(cellTime(new Date(Date.UTC(1899, 11, 30, 23, 59, 59, 600)))).toBe("00:00:00");
    expect(cellTime(0.25)).toBe("06:00:00");
    expect(cellDate("", "2026-07-04")).toBe("2026-07-04");
    expect(cellDate(new Date(Date.UTC(2026, 6, 5)), "x")).toBe("2026-07-05");
    expect(cellDate("2026-07-05", "x")).toBe("2026-07-05");
  });
});
