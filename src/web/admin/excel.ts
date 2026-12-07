/**
 * Race spreadsheet for clubs without electronic clocks: a downloadable template and a reader for it.
 * ExcelJS is loaded only when the admin uses these (it is large).
 */
import type { CellValue, Workbook, Worksheet } from "exceljs";

async function excel() {
  const mod = await import("exceljs");
  return (mod.default ?? mod) as typeof import("exceljs");
}

export interface TemplateRace {
  name: string;
  date: string;
  liberationTime: string | null;
  liberationPoint: string | null;
  clubName: string;
}

export const ARRIVALS = "Arrivals";
export const BASKETING = "Basketing";

/** Builds the race template: Basketing pre-filled with every member, Arrivals with member drop-downs. */
export async function buildTemplate(race: TemplateRace, members: string[]): Promise<Blob> {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  wb.creator = "QRPC Results";

  const help = wb.addWorksheet("Instructions");
  help.getColumn(1).width = 110;
  [
    `${race.clubName}: ${race.name}, ${race.date}${race.liberationPoint ? `, liberated at ${race.liberationPoint}` : ""}${race.liberationTime ? ` ${race.liberationTime.slice(0, 5)}` : ""}`,
    "",
    "1. Basketing sheet: fill in how many birds each member basketed. Leave the number empty for members who did not send birds.",
    "2. Arrivals sheet: one row per bird home, in any order. Fancier (pick from the list), ring number, arrival date and clock time.",
    "   Arrival date: leave empty for birds home on liberation day. Time: HH:MM:SS as read from the clock (24-hour).",
    "3. Save and upload the file on the race page under Admin → Races. The site checks every row and shows the result before importing.",
    "",
    "Distances are calculated from each member's loft coordinates and the liberation site. Speeds and positions are calculated on import.",
    "Do not rename the sheets or the column headings.",
  ].forEach((line, i) => {
    help.getCell(i + 1, 1).value = line;
    if (i === 0) help.getCell(1, 1).font = { bold: true, size: 13 };
  });

  const range = `Members!$A$2:$A$${Math.max(2, members.length + 1)}`;

  const basket = wb.addWorksheet(BASKETING);
  basket.columns = [
    { header: "Fancier", key: "fancier", width: 30 },
    { header: "Birds basketed", key: "basketed", width: 16 },
  ];
  members.forEach((m) => basket.addRow({ fancier: m }));
  header(basket);

  const arr = wb.addWorksheet(ARRIVALS);
  arr.columns = [
    { header: "Fancier", key: "fancier", width: 30 },
    { header: "Ring", key: "ring", width: 22 },
    { header: "Arrival date", key: "date", width: 14, style: { numFmt: "yyyy-mm-dd" } },
    { header: "Arrival time", key: "time", width: 14, style: { numFmt: "hh:mm:ss" } },
  ];
  header(arr);
  for (let r = 2; r <= 1000; r++) {
    arr.getCell(r, 1).dataValidation = { type: "list", allowBlank: true, formulae: [range], showErrorMessage: true, errorTitle: "Not a member", error: "Pick a member from the list (add new members on the website first)." };
  }
  // The member list the Fancier drop-down reads from.
  const list = wb.addWorksheet("Members");
  list.getCell("A1").value = "Members";
  list.getCell("A1").font = { bold: true };
  members.forEach((m, i) => (list.getCell(i + 2, 1).value = m));
  list.getColumn(1).width = 30;

  for (const ws of [basket, arr]) ws.views = [{ state: "frozen", ySplit: 1 }];
  wb.views = [{ x: 0, y: 0, width: 10000, height: 20000, firstSheet: 0, activeTab: 1, visibility: "visible" }];
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function header(ws: Worksheet) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E3D" } };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Cell → plain text (rich text, formulas and hyperlinks resolved). */
function text(v: CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return text(v.result as CellValue);
    if ("text" in v) return String(v.text);
    return "";
  }
  return String(v).trim();
}

/** Excel stores dates as days since 1899-12-30 and times as fractions of a day; ExcelJS gives UTC Dates. */
export function cellDate(v: CellValue, fallback: string): string {
  if (v === null || v === undefined || v === "") return fallback;
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === "number") {
    const d = new Date(Math.round((v - 25569) * 86400000));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = text(v);
  if (!s) return fallback;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); // South African order: day/month/year
  if (dmy) return `${dmy[3]}-${pad(Number(dmy[2]))}-${pad(Number(dmy[1]))}`;
  return s;
}

export function cellTime(v: CellValue): string {
  if (v instanceof Date) {
    // Round to the second: Excel's fractions of a day are not exact.
    const secs = Math.round((v.getTime() % 86400000) / 1000 + 86400) % 86400;
    return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  }
  if (typeof v === "number") {
    const secs = Math.round((v % 1) * 86400) % 86400;
    return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor((secs % 3600) / 60))}:${pad(secs % 60)}`;
  }
  return text(v).replace(/\./g, ":");
}

export interface ParsedSheet {
  arrivals: { row: number; fancier: string; ring: string; date: string; time: string }[];
  basketing: { row: number; fancier: string; basketed: number }[];
}

function columns(ws: Worksheet, wanted: Record<string, RegExp>): Record<string, number> {
  const out: Record<string, number> = {};
  ws.getRow(1).eachCell((cell, col) => {
    const h = text(cell.value).toLowerCase();
    for (const [k, re] of Object.entries(wanted)) if (out[k] === undefined && re.test(h)) out[k] = col;
  });
  const missing = Object.keys(wanted).filter((k) => out[k] === undefined);
  if (missing.length) throw new Error(`The ${ws.name} sheet is missing the column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`);
  return out;
}

/** Reads a filled-in template. Empty rows are skipped; everything else is checked by the server. */
export async function readSheet(file: File, raceDate: string): Promise<ParsedSheet> {
  const ExcelJS = await excel();
  const wb: Workbook = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch {
    throw new Error("That file can't be read as an Excel workbook (.xlsx). Save it as .xlsx and try again.");
  }
  const find = (name: string) => wb.worksheets.find((w) => w.name.trim().toLowerCase() === name.toLowerCase());
  const arr = find(ARRIVALS);
  const bas = find(BASKETING);
  if (!arr || !bas) throw new Error(`The workbook needs sheets named "${ARRIVALS}" and "${BASKETING}". Download the template for this race.`);

  const a = columns(arr, { fancier: /fancier|member|name/, ring: /ring/, date: /date/, time: /time/ });
  const arrivals: ParsedSheet["arrivals"] = [];
  arr.eachRow((row, n) => {
    if (n === 1) return;
    const fancier = text(row.getCell(a.fancier!).value);
    const ring = text(row.getCell(a.ring!).value);
    const time = cellTime(row.getCell(a.time!).value);
    if (!fancier && !ring && !time) return;
    arrivals.push({ row: n, fancier, ring, date: cellDate(row.getCell(a.date!).value, raceDate), time });
  });

  const b = columns(bas, { fancier: /fancier|member|name/, basketed: /basket/ });
  const basketing: ParsedSheet["basketing"] = [];
  bas.eachRow((row, n) => {
    if (n === 1) return;
    const fancier = text(row.getCell(b.fancier!).value);
    const raw = text(row.getCell(b.basketed!).value);
    if (!fancier || raw === "" || raw === "0") return; // didn't send birds
    basketing.push({ row: n, fancier, basketed: Number(raw) });
  });
  return { arrivals, basketing };
}
