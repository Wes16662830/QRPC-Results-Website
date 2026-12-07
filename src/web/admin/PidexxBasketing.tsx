/** Birds basketed per fancier for a Pidexx export, which lists only the birds clocked. */
import { useState } from "react";
import type { ParsedSheet } from "./excel";

const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** Fanciers in the export (in order), each with the number of birds clocked. */
export function clockedPerFancier(sheet: ParsedSheet): [string, number][] {
  const out = new Map<string, [string, number]>();
  for (const a of sheet.arrivals) {
    const k = key(a.fancier);
    const cur = out.get(k);
    out.set(k, [cur?.[0] ?? a.fancier.trim(), (cur?.[1] ?? 0) + 1]);
  }
  return [...out.values()];
}

/** True when every fancier with birds clocked has a number basketed. */
export function basketingComplete(sheet: ParsedSheet): boolean {
  const done = new Set(sheet.basketing.filter((b) => b.basketed > 0).map((b) => key(b.fancier)));
  return clockedPerFancier(sheet).every(([n]) => done.has(key(n)));
}

export function PidexxBasketing({ sheet, members, onChange }: { sheet: ParsedSheet; members: string[]; onChange: (basketing: ParsedSheet["basketing"]) => void }) {
  const clocked = clockedPerFancier(sheet);
  const listed = new Set(clocked.map(([n]) => key(n)));
  const extra = sheet.basketing.filter((b) => !listed.has(key(b.fancier))).map((b) => b.fancier);
  const [adding, setAdding] = useState("");
  const value = (name: string) => sheet.basketing.find((b) => key(b.fancier) === key(name))?.basketed;
  const set = (name: string, n: number | null) => {
    const rest = sheet.basketing.filter((b) => key(b.fancier) !== key(name));
    onChange(n === null ? rest : [...rest, { row: 0, fancier: name, basketed: n }].map((b, i) => ({ ...b, row: i + 1 })));
  };
  const rows: [string, number][] = [...clocked, ...extra.map((n): [string, number] => [n, 0])];
  const others = members.filter((m) => !rows.some(([n]) => key(n) === key(m)));
  return (
    <div className="text-sm">
      <p className="mb-2">
        <strong>Pidexx export.</strong> It lists the birds clocked but not the birds basketed, which the points need. Enter them per fancier:
      </p>
      <table className="data mb-2 max-w-md">
        <thead>
          <tr>
            <th>Fancier</th>
            <th>Clocked</th>
            <th>Basketed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, n]) => {
            const v = value(name);
            const low = v !== undefined && v < n;
            return (
              <tr key={name}>
                <td>{name}</td>
                <td>{n}</td>
                <td>
                  <input
                    className={`input ${low ? "border-bad" : ""}`}
                    style={{ width: "6rem" }}
                    type="number"
                    min={Math.max(1, n)}
                    inputMode="numeric"
                    aria-label={`Birds basketed by ${name}`}
                    value={v ?? ""}
                    onChange={(e) => set(name, e.target.value === "" ? null : Math.max(0, Math.floor(Number(e.target.value))))}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {others.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select className="input max-w-60" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Member with no birds clocked">
            <option value="">Member who sent birds but clocked none…</option>
            {others.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            disabled={!adding}
            onClick={() => {
              set(adding, 1);
              setAdding("");
            }}
          >
            Add
          </button>
        </div>
      )}
    </div>
  );
}
