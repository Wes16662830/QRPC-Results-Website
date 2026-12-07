/**
 * Race-sheet drop-off for clubs that time birds by hand: the club secretary downloads the template, fills it in
 * and sends it here with the club's upload code. The site admin then checks and imports it.
 */
import { useEffect, useState } from "react";
import { ApiError, post } from "../api";
import { useClub } from "../club";
import { fmtDate, fmtKm, fmtSpeed } from "../format";
import { useApi } from "../hooks";
import type { ParsedSheet } from "../admin/excel";
import { Card, ErrorBox, Loading, Notice, PageTitle, TableWrap } from "../ui";

interface SubmitInfo {
  club: { id: number; name: string; shortName: string };
  uploadCodeSet: boolean;
  races: { id: number; name: string; date: string; kind: string; liberationTime: string | null; ready: boolean; published: boolean }[];
  members: string[];
}
type Preview = {
  errors: string[];
  warnings: string[];
  arrivals: { position: number; fancierName: string; ring: string; arrivalDay: number; arrivalTime: string; speed: number; distanceKm: number }[];
  entries: { fancierName: string; basketed: number; returned: number }[];
};

const CODE_KEY = "qrpc.uploadCode";
const read = (k: string) => {
  try {
    return localStorage.getItem(k) ?? "";
  } catch {
    return "";
  }
};

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function SubmitPage() {
  const { clubs, org, setOrg } = useClub();
  const manual = clubs.filter((c) => c.source === "manual");
  // The page is for spreadsheet clubs: switch to one if another club is selected.
  useEffect(() => {
    if (manual.length && !manual.some((c) => c.id === org)) setOrg(manual[0]!.id);
  }, [manual.length, org]); // eslint-disable-line react-hooks/exhaustive-deps
  const onManual = manual.some((c) => c.id === org);
  const { data, error } = useApi<SubmitInfo>(onManual ? "/api/submit/info" : null);

  const [code, setCode] = useState(() => read(`${CODE_KEY}.${org}`));
  const [remember, setRemember] = useState(true);
  const [raceId, setRaceId] = useState<string>("");
  const [by, setBy] = useState(() => read("qrpc.submittedBy"));
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const race = data?.races.find((r) => String(r.id) === raceId) ?? null;

  // Re-check whenever the file, race or code changes.
  useEffect(() => {
    setPreview(null);
    setProblem(null);
    if (!file || !data) return;
    let stale = false;
    void (async () => {
      try {
        const { readSheet } = await import("../admin/excel");
        const parsed = await readSheet(file, race?.date ?? "");
        if (stale) return;
        setSheet(parsed);
        if (race?.ready && code.trim()) {
          const p = await post<Preview>("/api/submit/preview", { ...parsed, filename: file.name, raceId: race.id, code });
          if (!stale) setPreview(p);
        }
      } catch (e) {
        if (!stale) setProblem((e as Error).message);
      }
    })();
    return () => {
      stale = true;
    };
  }, [file, raceId, code, data]); // eslint-disable-line react-hooks/exhaustive-deps

  async function template() {
    const { buildTemplate } = await import("../admin/excel");
    const blob = await buildTemplate(
      { name: race?.name ?? "Race", date: race?.date ?? "", liberationTime: race?.liberationTime ?? null, liberationPoint: null, clubName: data!.club.name },
      data!.members,
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${data!.club.shortName.toLowerCase()}-${race ? `${race.date}-${race.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : "race"}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function send() {
    if (!file || !sheet) return;
    setBusy(true);
    setProblem(null);
    try {
      await post("/api/submit", {
        ...sheet,
        filename: file.name,
        fileBase64: file.size <= 1_000_000 ? await toBase64(file) : undefined,
        raceId: race?.id ?? null,
        code,
        submittedBy: by,
        note,
      });
      try {
        if (remember) localStorage.setItem(`${CODE_KEY}.${org}`, code);
        else localStorage.removeItem(`${CODE_KEY}.${org}`);
        localStorage.setItem("qrpc.submittedBy", by);
      } catch {
        /* private mode */
      }
      setSent(`${file.name} was sent${race ? ` for ${race.name}` : ""}. The site admin will check it and publish the results.`);
      setFile(null);
      setSheet(null);
      setPreview(null);
      setNote("");
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!manual.length) {
    return (
      <>
        <PageTitle title="Send a race sheet" />
        <Notice tone="info">This page is for clubs that time their birds by hand. There are none on the site yet.</Notice>
      </>
    );
  }
  if (error) return <ErrorBox error={error} />;
  if (!data || !onManual) return <Loading />;

  return (
    <>
      <PageTitle title="Send a race sheet" sub={`${data.club.name}: for the club secretary`} />
      {!data.uploadCodeSet && (
        <div className="mb-4">
          <Notice>The site admin hasn't set an upload code for {data.club.shortName} yet, so sheets can't be sent.</Notice>
        </div>
      )}
      {sent && (
        <div className="mb-4 rounded-lg border border-good/30 bg-good/10 p-3 text-sm text-good">
          <strong>Sent.</strong> {sent}
        </div>
      )}
      <Card className="mb-4">
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <label className="block sm:col-span-2">
            Race
            <select className="input mt-1" value={raceId} onChange={(e) => setRaceId(e.target.value)}>
              <option value="">Choose the race…</option>
              {data.races.map((r) => (
                <option key={r.id} value={r.id}>
                  {fmtDate(r.date)} · {r.name}
                  {r.kind === "training" ? " (training)" : ""}
                  {r.published ? " – results already published" : ""}
                </option>
              ))}
              <option value="none">It's not in the list yet</option>
            </select>
          </label>
          <div className="sm:col-span-2">
            <button type="button" className="btn" onClick={() => void template().catch((e) => setProblem((e as Error).message))}>
              Download the empty template{race ? ` for ${race.name}` : ""}
            </button>
            <p className="mt-1 text-xs text-muted">
              Basketing sheet: birds basketed per member (leave empty if they didn't send). Arrivals sheet: one row per bird home with ring and clock time
              (HH:MM:SS). Leave the date empty for birds home on liberation day.
            </p>
          </div>
          <label className="block sm:col-span-2">
            Filled-in sheet (.xlsx)
            <input
              type="file"
              className="mt-1 block"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => {
                setSent(null);
                setFile(e.target.files?.[0] ?? null);
              }}
            />
          </label>
          <label className="block">
            Your name
            <input className="input mt-1" value={by} onChange={(e) => setBy(e.target.value)} placeholder="e.g. Club secretary" />
          </label>
          <label className="block">
            Upload code
            <input className="input mt-1" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
            <span className="mt-1 flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember on this device
            </span>
          </label>
          <label className="block sm:col-span-2">
            Note for the admin {raceId === "none" ? "(which race is this? date and liberation point)" : "(optional)"}
            <textarea className="input mt-1" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        </div>
      </Card>

      {problem && (
        <div className="mb-4">
          <ErrorBox error={problem} />
        </div>
      )}

      {sheet && (
        <Card title="Check before sending" className="mb-4">
          <p className="mb-2 text-sm">
            {sheet.basketing.length} members basketed {sheet.basketing.reduce((s, b) => s + (Number(b.basketed) || 0), 0)} birds · {sheet.arrivals.length} birds home.
          </p>
          {!race?.ready ? (
            <Notice tone="info">
              {race ? "The admin hasn't set this race's liberation site and time yet, so" : "Without a race,"} speeds can't be checked here. You can still send it.
            </Notice>
          ) : !code.trim() ? (
            <Notice tone="info">Enter the upload code to check the sheet.</Notice>
          ) : !preview ? (
            <Loading />
          ) : preview.errors.length ? (
            <Notice>
              <strong>{preview.errors.length} problem(s).</strong> Fix them in the sheet and choose it again. If it's a missing member or loft, send it anyway and say so in the note.
              <ul className="mt-1 list-disc pl-5">
                {preview.errors.slice(0, 20).map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Notice>
          ) : (
            <>
              <p className="mb-2 text-sm text-good">The sheet checks out. Top of the result (provisional):</p>
              <TableWrap>
                <table className="data">
                  <thead>
                    <tr>
                      <th>Pos</th>
                      <th>Fancier</th>
                      <th>Ring</th>
                      <th>Arrival</th>
                      <th>Distance</th>
                      <th>Speed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.arrivals.slice(0, 10).map((a) => (
                      <tr key={a.ring}>
                        <td>{a.position}</td>
                        <td>{a.fancierName}</td>
                        <td className="font-mono text-xs">{a.ring}</td>
                        <td>
                          {a.arrivalDay > 1 ? `Day ${a.arrivalDay} ` : ""}
                          {a.arrivalTime}
                        </td>
                        <td>{fmtKm(a.distanceKm)}</td>
                        <td>{fmtSpeed(a.speed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </>
          )}
          <button
            className="btn btn-primary mt-3"
            disabled={busy || !data.uploadCodeSet || !code.trim() || !by.trim() || !raceId || (raceId === "none" && !note.trim())}
            onClick={() => void send()}
          >
            {busy ? "Sending…" : "Send to the admin"}
          </button>
          <p className="mt-1 text-xs text-muted">Nothing is published until the admin has checked it.</p>
        </Card>
      )}
    </>
  );
}
