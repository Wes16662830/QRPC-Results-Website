/** Admin screens for other clubs: clubs, members (lofts), liberation sites, spreadsheet races and joint races. */
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { get, post } from "../api";
import { useClub, type ClubInfo } from "../club";
import { fmtDate, fmtDateTime, fmtKm, fmtSpeed } from "../format";
import { useApi } from "../hooks";
import type { RaceSummary } from "../types";
import { Card, ErrorBox, Loading, Notice, PageTitle, TableWrap } from "../ui";
import { useAction } from "./Admin";
import type { ParsedSheet } from "./excel";
import { basketingComplete, PidexxBasketing } from "./PidexxBasketing";

export interface Member {
  id: number;
  name: string;
  lat: number | null;
  lon: number | null;
  active: boolean;
}
export interface Location {
  id: number;
  name: string;
  lat: number;
  lon: number;
}

export interface Submission {
  id: number;
  clubId: number;
  raceId: number | null;
  raceName: string | null;
  raceDate: string | null;
  submittedBy: string;
  note: string;
  filename: string;
  createdAt: string;
  status: "pending" | "imported" | "dismissed";
  handledAt: string | null;
  handledBy: string | null;
  hasFile: boolean;
  arrivals: number;
  fanciers: number;
}
interface SubmissionDetail extends Submission {
  arrivalRows: ParsedSheet["arrivals"];
  basketingRows: ParsedSheet["basketing"];
  fileBase64: string | null;
}

function downloadBase64(b64: string, filename: string) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/** Overview card: race sheets the spreadsheet clubs sent in, across all clubs. */
export function SubmissionsCard() {
  const { clubs, setOrg } = useClub();
  const navigate = useNavigate();
  const { data, reload } = useApi<Submission[]>("/api/admin/submissions?all=1");
  const act = useAction();
  if (!clubs.some((c) => c.source === "manual")) return null;
  const pending = (data ?? []).filter((x) => x.status === "pending");
  const done = (data ?? []).filter((x) => x.status !== "pending").slice(0, 5);
  const clubName = (id: number) => clubs.find((c) => c.id === id)?.shortName ?? "";
  return (
    <Card title={`Race sheets sent in${pending.length ? ` (${pending.length} waiting)` : ""}`}>
      <p className="mb-2 text-sm text-muted">
        Club secretaries send sheets from <Link className="underline" to="/submit">/submit</Link> with their club's upload code (set it in Settings → Clubs). Nothing is
        imported until you check it on the race page.
      </p>
      {!data ? (
        <Loading />
      ) : pending.length === 0 ? (
        <p className="text-sm">Nothing waiting.</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {pending.map((x) => (
            <li key={x.id} className="py-2">
              <div>
                <strong>{clubName(x.clubId)}</strong> · {x.raceName ? `${x.raceName} (${fmtDate(x.raceDate!)})` : "race not picked"} · {x.fanciers} fanciers, {x.arrivals} birds home
              </div>
              <div className="text-xs text-muted">
                {x.filename} from {x.submittedBy}, {fmtDateTime(x.createdAt)}
              </div>
              {x.note && <div className="text-xs">“{x.note}”</div>}
              <div className="mt-1 flex flex-wrap gap-2">
                {x.raceId !== null ? (
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      setOrg(x.clubId);
                      navigate(`/admin/races/${x.raceId}`);
                    }}
                  >
                    Open race to check
                  </button>
                ) : (
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      setOrg(x.clubId);
                      navigate("/admin/races");
                    }}
                  >
                    Create or open the race
                  </button>
                )}
                {x.hasFile && (
                  <button
                    className="btn"
                    onClick={() =>
                      void act.run(async () => {
                        const d = await get<SubmissionDetail>(`/api/admin/submissions/${x.id}`);
                        if (d.fileBase64) downloadBase64(d.fileBase64, d.filename);
                      }, "Downloaded.")
                    }
                  >
                    Original file
                  </button>
                )}
                <button
                  className="btn"
                  disabled={act.busy}
                  onClick={() => {
                    if (confirm(`Dismiss ${x.filename}? It won't be imported.`))
                      void act.run(async () => {
                        await post(`/api/admin/submissions/${x.id}/dismiss`, {});
                        reload();
                      }, "Dismissed.");
                  }}
                >
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer">Recently handled</summary>
          <ul>
            {done.map((x) => (
              <li key={x.id}>
                {clubName(x.clubId)} · {x.filename} · {x.status} by {x.handledBy} {fmtDateTime(x.handledAt)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {act.view}
    </Card>
  );
}

const fmtCoord = (v: number | null) => (v === null ? "" : String(v));

// ---------- clubs (Settings) ----------

export function ClubsCard() {
  const { clubs, reloadClubs, setOrg } = useClub();
  const [name, setName] = useState("");
  const [short, setShort] = useState("");
  const add = useAction();
  return (
    <Card title="Clubs" className="mb-4">
      <p className="mb-3 text-sm text-muted">
        Every club has its own races, competitions and standings. A club without Benzing enters results from a spreadsheet. The joint club merges one race of
        each club (same liberation) into a combined result. Members of all clubs use the same site password.
      </p>
      <ul className="mb-3 divide-y divide-line">
        {clubs.map((c) => (
          <ClubRow key={`${c.id}-${c.name}-${c.shortName}`} club={c} onSaved={reloadClubs} />
        ))}
      </ul>
      {clubs.some((c) => c.source === "manual") && <UploadCodes />}
      <form
        className="flex flex-wrap items-end gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void add.run(async () => {
            const r = await post<{ id: number }>("/api/admin/clubs", { name, shortName: short });
            await reloadClubs();
            setName("");
            setShort("");
            setOrg(r.id);
            return r;
          }, "Club added with a copy of QRPC's competitions, and the joint club is ready. The club picker at the top now shows it: add its members next.");
        }}
      >
        <label className="block min-w-56 flex-1">
          New club (spreadsheet results)
          <input className="input mt-1" placeholder="Full name, e.g. Komani Pigeon Club" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="block w-32">
          Short name
          <input className="input mt-1" placeholder="e.g. KPC" maxLength={12} value={short} onChange={(e) => setShort(e.target.value)} />
        </label>
        <button className="btn btn-primary" disabled={add.busy || !name.trim() || !short.trim()}>
          Add club
        </button>
      </form>
      {add.view}
    </Card>
  );
}

/** Upload codes let a club's secretary send race sheets from /submit without admin access. */
function UploadCodes() {
  const { data, reload } = useApi<(ClubInfo & { uploadCodeSet: boolean })[]>("/api/admin/clubs");
  const manual = (data ?? []).filter((c) => c.source === "manual");
  return (
    <div className="mb-4 rounded-lg border border-line p-3 text-sm">
      <strong>Upload codes</strong>
      <p className="mb-2 text-xs text-muted">
        Give the club secretary the link {location.origin}/submit and this code. They also need the site password. Changing the code stops the old one
        working.
      </p>
      {manual.map((c) => (
        <UploadCodeRow key={c.id} club={c} set={c.uploadCodeSet} onSaved={reload} />
      ))}
    </div>
  );
}

function UploadCodeRow({ club, set, onSaved }: { club: ClubInfo; set: boolean; onSaved: () => void }) {
  const [code, setCode] = useState("");
  const save = useAction();
  return (
    <form
      className="mb-1 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(async () => {
          await post(`/api/admin/clubs/${club.id}/upload-code`, { code });
          setCode("");
          onSaved();
        }, "Upload code saved. Send it to the club secretary.");
      }}
    >
      <span className="w-28">{club.shortName}</span>
      <span className={`w-20 text-xs ${set ? "text-good" : "text-bad"}`}>{set ? "Set" : "Not set"}</span>
      <input className="input max-w-56 flex-1" autoComplete="off" placeholder={set ? "New code" : "At least 6 characters"} value={code} onChange={(e) => setCode(e.target.value)} />
      <button className="btn" disabled={save.busy || code.trim().length < 6}>
        {set ? "Change" : "Set"}
      </button>
      {save.view}
    </form>
  );
}

function ClubRow({ club, onSaved }: { club: ClubInfo; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(club.name);
  const [short, setShort] = useState(club.shortName);
  const save = useAction();
  const changed = name !== club.name || short !== club.shortName;
  const kind = club.source === "benzing" ? "Benzing Live" : club.source === "manual" ? "Spreadsheet" : "Joint results";
  return (
    <li className="py-2">
      <form
        className="flex flex-wrap items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void save.run(async () => {
            await post(`/api/admin/clubs/${club.id}`, { name, shortName: short });
            await onSaved();
          }, "Saved.");
        }}
      >
        <input className="input min-w-48 flex-1" aria-label="Club name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input w-28" aria-label="Short name" maxLength={12} value={short} onChange={(e) => setShort(e.target.value)} />
        <span className="w-28 text-xs text-muted">{kind}</span>
        <button className="btn" disabled={!changed || save.busy}>
          Save
        </button>
      </form>
      {save.view}
    </li>
  );
}

// ---------- members ----------

export function MembersPage() {
  const { club } = useClub();
  const { data, error, reload } = useApi<Member[]>("/api/admin/members");
  if (club && club.source !== "manual") {
    return (
      <>
        <PageTitle title="Members" />
        <Notice tone="info">
          {club.source === "benzing" ? `${club.name}'s members and lofts come from Benzing.` : "The joint club's fanciers come from the clubs it joins."} Pick a spreadsheet club at the
          top to manage its members.
        </Notice>
      </>
    );
  }
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const missing = data.filter((m) => m.active && (m.lat === null || m.lon === null)).length;
  return (
    <>
      <PageTitle title={`${club?.shortName ?? ""} members`} sub="Loft coordinates set each member's distance to the liberation site." />
      <Notice tone="info">
        Use GPS coordinates taken at the loft, to at least 5 decimal places (about 1 m). A loft 1 km out at 400 km changes the speed by about 3 m/min, which can
        decide a race. Decimal degrees (-31.870925, 26.875) or degrees-minutes-seconds (31°52'15.33"S, 26°52'30"E) both work.
      </Notice>
      {missing > 0 && (
        <div className="mt-3">
          <Notice>{missing} member(s) have no loft coordinates: their birds can't be timed until they do.</Notice>
        </div>
      )}
      <Card className="mt-4">
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Latitude</th>
                <th>Longitude</th>
                <th>Active</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((m) => (
                <MemberRow key={`${m.id}-${m.name}-${m.lat}-${m.lon}-${m.active}`} m={m} onSaved={reload} />
              ))}
              <MemberRow m={null} onSaved={reload} />
            </tbody>
          </table>
        </TableWrap>
      </Card>
    </>
  );
}

function MemberRow({ m, onSaved }: { m: Member | null; onSaved: () => Promise<void> | void }) {
  const [v, setV] = useState({ name: m?.name ?? "", lat: fmtCoord(m?.lat ?? null), lon: fmtCoord(m?.lon ?? null), active: m?.active ?? true });
  const save = useAction();
  const changed = !m || v.name !== m.name || v.lat !== fmtCoord(m.lat) || v.lon !== fmtCoord(m.lon) || v.active !== m.active;
  const submit = () =>
    save.run(async () => {
      await post("/api/admin/members", { id: m?.id, ...v });
      if (!m) setV({ name: "", lat: "", lon: "", active: true });
      await onSaved();
    }, m ? "Saved." : "Member added.");
  return (
    <tr>
      <td>
        <input className="input min-w-40" aria-label="Name" placeholder={m ? "" : "New member"} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        {save.view}
      </td>
      <td>
        <input className="input min-w-32" aria-label="Latitude" placeholder="-31.870925" value={v.lat} onChange={(e) => setV({ ...v, lat: e.target.value })} />
      </td>
      <td>
        <input className="input min-w-32" aria-label="Longitude" placeholder="26.875" value={v.lon} onChange={(e) => setV({ ...v, lon: e.target.value })} />
      </td>
      <td>
        <input type="checkbox" aria-label="Active" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
      </td>
      <td>
        <button className={`btn ${m ? "" : "btn-primary"}`} disabled={save.busy || !changed || !v.name.trim()} onClick={() => void submit()}>
          {m ? "Save" : "Add"}
        </button>
      </td>
    </tr>
  );
}

// ---------- liberation sites ----------

export function LocationsPage() {
  const { data, error, reload } = useApi<Location[]>("/api/admin/locations");
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <PageTitle title="Liberation sites" sub="Shared by all clubs. Used to calculate distances for spreadsheet clubs." />
      <Card>
        <TableWrap>
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Latitude</th>
                <th>Longitude</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((l) => (
                <LocationRow key={`${l.id}-${l.name}-${l.lat}-${l.lon}`} l={l} onSaved={reload} />
              ))}
              <LocationRow l={null} onSaved={reload} />
            </tbody>
          </table>
        </TableWrap>
      </Card>
    </>
  );
}

function LocationRow({ l, onSaved }: { l: Location | null; onSaved: () => Promise<void> | void }) {
  const [v, setV] = useState({ name: l?.name ?? "", lat: fmtCoord(l?.lat ?? null), lon: fmtCoord(l?.lon ?? null) });
  const save = useAction();
  const changed = !l || v.name !== l.name || v.lat !== fmtCoord(l.lat) || v.lon !== fmtCoord(l.lon);
  return (
    <tr>
      <td>
        <input className="input min-w-40" aria-label="Name" placeholder={l ? "" : "New liberation site"} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        {save.view}
      </td>
      <td>
        <input className="input min-w-32" aria-label="Latitude" value={v.lat} onChange={(e) => setV({ ...v, lat: e.target.value })} />
      </td>
      <td>
        <input className="input min-w-32" aria-label="Longitude" value={v.lon} onChange={(e) => setV({ ...v, lon: e.target.value })} />
      </td>
      <td>
        <button
          className={`btn ${l ? "" : "btn-primary"}`}
          disabled={save.busy || !changed || !v.name.trim()}
          onClick={() =>
            void save.run(async () => {
              await post("/api/admin/locations", { id: l?.id, ...v });
              if (!l) setV({ name: "", lat: "", lon: "" });
              await onSaved();
            }, l ? "Saved. Re-import or press Recompute on races from this site to update their speeds." : "Added.")
          }
        >
          {l ? "Save" : "Add"}
        </button>
      </td>
    </tr>
  );
}

// ---------- spreadsheet races ----------

type RaceForm = { name: string; date: string; kind: "race" | "training"; locationId: string; liberationTime: string; nightStart: string; nightEnd: string };

const formFrom = (r: RaceSummary | null): RaceForm => ({
  name: r?.name ?? "",
  date: r?.date ?? "",
  kind: r?.kind ?? "race",
  locationId: r?.locationId ? String(r.locationId) : "",
  liberationTime: r?.liberationTime?.slice(0, 5) ?? "",
  nightStart: r?.nightStart?.slice(0, 5) ?? "18:30",
  nightEnd: r?.nightEnd?.slice(0, 5) ?? "06:00",
});

/** Create (race = null) or edit a spreadsheet club's race. */
export function RaceSetupForm({ race, onSaved }: { race: RaceSummary | null; onSaved: (r: unknown) => Promise<void> | void }) {
  const locations = useApi<Location[]>("/api/admin/locations");
  const [v, setV] = useState<RaceForm>(() => formFrom(race));
  const save = useAction();
  /** Copies of QRPC races take name, date, type and liberation time from Benzing. */
  const fixed = Boolean(race?.mirrorOf);
  const body = {
    name: v.name,
    date: v.date,
    kind: v.kind,
    locationId: v.locationId ? Number(v.locationId) : null,
    liberationTime: v.liberationTime,
    nightStart: v.nightStart || null,
    nightEnd: v.nightEnd || null,
  };
  return (
    <form
      className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save.run(async () => {
          const r = race ? await post(`/api/admin/races/${race.id}/edit`, body) : await post("/api/admin/races", body);
          await onSaved(r);
          return r;
        }, race ? "Saved. If a sheet was imported, speeds were recalculated and new drafts made where results changed." : "Race created.");
      }}
    >
      <label className="block sm:col-span-2">
        Race name
        <input className="input mt-1" disabled={fixed} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="e.g. Mooi River" />
        {fixed && <span className="mt-0.5 block text-xs text-muted">Copied from QRPC's Benzing race: name, date, type and liberation time follow Benzing.</span>}
      </label>
      <label className="block">
        Date
        <input className="input mt-1" type="date" disabled={fixed} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
      </label>
      <label className="block">
        Type
        <select className="input mt-1" disabled={fixed} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as RaceForm["kind"] })}>
          <option value="race">Race</option>
          <option value="training">Training/Toss</option>
        </select>
      </label>
      <label className="block sm:col-span-2">
        Liberation site
        <select className="input mt-1" value={v.locationId} onChange={(e) => setV({ ...v, locationId: e.target.value })}>
          <option value="">Choose…</option>
          {(locations.data ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <Link to="/admin/sites" className="mt-0.5 block text-xs text-muted underline">
          Add or edit liberation sites
        </Link>
        <span className="block text-xs text-muted">Needed for the template sheet, not for a Pidexx export.</span>
      </label>
      <label className="block">
        Liberation time
        <input className="input mt-1" type="time" step={1} disabled={fixed} value={v.liberationTime} onChange={(e) => setV({ ...v, liberationTime: e.target.value })} />
      </label>
      <div className="block">
        Night hours (clock stops)
        <div className="mt-1 flex items-center gap-1">
          <input className="input" type="time" aria-label="Clock stops" value={v.nightStart} onChange={(e) => setV({ ...v, nightStart: e.target.value })} />
          <span>–</span>
          <input className="input" type="time" aria-label="Clock starts" value={v.nightEnd} onChange={(e) => setV({ ...v, nightEnd: e.target.value })} />
        </div>
        <span className="mt-0.5 block text-xs text-muted">Left out of day-2 birds' flying time. Clear both for a day-1-only race.</span>
      </div>
      <div className="sm:col-span-2 lg:col-span-4">
        <button className="btn btn-primary" disabled={save.busy || !v.name.trim() || !v.date}>
          {race ? "Save race" : "Create race"}
        </button>
        {save.view}
      </div>
    </form>
  );
}

export function NewManualRace({ onCreated }: { onCreated: () => void }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button className="btn btn-primary" onClick={() => setOpen(true)}>
        New race
      </button>
    );
  }
  return (
    <Card title="New race" className="mb-4 w-full">
      <RaceSetupForm
        race={null}
        onSaved={(r) => {
          onCreated();
          navigate(`/admin/races/${(r as { id: number }).id}`);
        }}
      />
    </Card>
  );
}

type Preview = {
  errors: string[];
  warnings: string[];
  arrivals: { position: number; fancierName: string; ring: string; arrivalDay: number; arrivalTime: string; speed: number; distanceKm: number; loftOrder: number; loftBasketed: number }[];
  entries: { fancierName: string; basketed: number; returned: number; distanceKm: number }[];
  newMembers: string[];
};

type Sheet = ParsedSheet & { filename: string };
const sheetFormat = (arrivals: ParsedSheet["arrivals"]): ParsedSheet["format"] => (arrivals.some((a) => a.distanceM !== undefined) ? "pidexx" : "template");

/**
 * Checks a sheet against a race whenever it changes (a Pidexx export once every fancier has birds basketed).
 * Shared by the admin import card and the secretary's submit page.
 */
export function useSheetPreview(sheet: ParsedSheet | null, check: (s: ParsedSheet) => Promise<Preview>, enabled = true) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const waiting = Boolean(sheet && enabled && (sheet.format !== "pidexx" || basketingComplete(sheet)));
  useEffect(() => {
    setPreview(null);
    setFailed(null);
    if (!sheet || !waiting) return;
    let stale = false;
    const t = setTimeout(() => {
      check(sheet)
        .then((p) => !stale && setPreview(p))
        .catch((e) => !stale && setFailed((e as Error).message));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [sheet, waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  return { preview, failed, waiting };
}

export function PreviewTable({ preview, rows = 15 }: { preview: Preview; rows?: number }) {
  return (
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
          {preview.arrivals.slice(0, rows).map((a) => (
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
  );
}

/** Template download, file upload (template or Pidexx export), check (preview) and import for one race. */
export function ImportCard({ race, onImported }: { race: RaceSummary; onImported: () => Promise<void> | void }) {
  const { club } = useClub();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  /** The sheet came from the drop-off page (importing it also marks it handled). */
  const [fromSubmission, setFromSubmission] = useState<number | null>(null);
  const act = useAction();
  const ready = Boolean(race.liberationTime);
  const subs = useApi<Submission[]>("/api/admin/submissions");
  const members = useApi<Member[]>("/api/admin/members");
  const waiting = (subs.data ?? []).filter((x) => x.status === "pending" && (x.raceId === race.id || x.raceId === null));
  const { preview, failed } = useSheetPreview(sheet, (s) => post<Preview>(`/api/admin/races/${race.id}/preview`, s));

  async function checkSubmission(id: number) {
    setSheet(null);
    setReadError(null);
    try {
      const s = await get<SubmissionDetail>(`/api/admin/submissions/${id}`);
      setSheet({ arrivals: s.arrivalRows, basketing: s.basketingRows, filename: s.filename, format: sheetFormat(s.arrivalRows) });
      setFromSubmission(id);
    } catch (e) {
      setReadError((e as Error).message);
    }
  }

  async function template() {
    const [{ buildTemplate }, list, locations] = await Promise.all([import("./excel"), get<Member[]>("/api/admin/members"), get<Location[]>("/api/admin/locations")]);
    const blob = await buildTemplate(
      { name: race.name, date: race.date, liberationTime: race.liberationTime, liberationPoint: locations.find((l) => l.id === race.locationId)?.name ?? null, clubName: club?.name ?? "" },
      list.filter((m) => m.active).map((m) => m.name),
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(club?.shortName ?? "club").toLowerCase()}-${race.date}-${race.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  async function choose(file: File | undefined) {
    setFromSubmission(null);
    setSheet(null);
    setReadError(null);
    if (!file) return;
    try {
      const { readSheet } = await import("./excel");
      setSheet({ ...(await readSheet(file, race.date)), filename: file.name });
    } catch (e) {
      setReadError((e as Error).message);
    }
  }

  return (
    <Card title="Results spreadsheet" className="mb-4">
      {!ready && (
        <div className="mb-3">
          <Notice>{race.mirrorOf ? "The liberation time comes from Benzing once QRPC's race is liberated." : "Set the liberation time above before importing."}</Notice>
        </div>
      )}
      <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm">
        <li>
          Either a <strong>Pidexx result export</strong> (.xlsx) as it comes out of Pidexx, or{" "}
          <button className="underline" onClick={() => void template().catch((e) => setReadError((e as Error).message))}>
            the template for this race
          </button>{" "}
          filled in (members are listed; it needs the liberation site and members' lofts).
        </li>
        <li>Upload it here. The site checks every row and shows the result before anything is saved.</li>
      </ol>
      {waiting.length > 0 && (
        <div className="mb-3 rounded-lg border border-line p-3 text-sm">
          <strong>Sent in by the club</strong>
          <ul className="mt-1 space-y-1">
            {waiting.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  {x.filename} · {x.submittedBy} · {fmtDateTime(x.createdAt)}
                  {x.raceId === null ? " · no race picked" : ""}
                  {x.note ? <span className="block text-xs text-muted">“{x.note}”</span> : null}
                </span>
                <button className="btn" disabled={!ready} onClick={() => void checkSubmission(x.id)}>
                  {fromSubmission === x.id ? "Checked below" : "Check"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <input
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="block text-sm"
        disabled={!ready}
        onChange={(e) => void choose(e.target.files?.[0])}
      />
      {race.hasImport && !sheet && <p className="mt-2 text-xs text-muted">A sheet has been imported. Uploading a new one replaces it (the old one stays in the audit log).</p>}
      {(readError || failed) && (
        <div className="mt-3">
          <ErrorBox error={(readError || failed)!} />
        </div>
      )}
      {sheet?.format === "pidexx" && (
        <div className="mt-4">
          <PidexxBasketing
            sheet={sheet}
            members={(members.data ?? []).filter((m) => m.active).map((m) => m.name)}
            onChange={(basketing) => setSheet({ ...sheet, basketing })}
          />
        </div>
      )}
      {preview && sheet && (
        <div className="mt-4">
          {preview.errors.length > 0 ? (
            <Notice>
              <strong>{preview.errors.length} problem(s){sheet.format === "pidexx" ? "" : " – fix the sheet and upload it again"}:</strong>
              <ul className="mt-1 list-disc pl-5">
                {preview.errors.slice(0, 30).map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Notice>
          ) : (
            <>
              {preview.warnings.length > 0 && (
                <div className="mb-3">
                  <Notice>
                    {preview.warnings.map((w) => (
                      <div key={w}>{w}</div>
                    ))}
                  </Notice>
                </div>
              )}
              {preview.newMembers.length > 0 && (
                <p className="mb-2 text-sm">
                  New members, added on import{sheet.format === "pidexx" ? " with the loft position from the file" : ""}: {preview.newMembers.join(", ")}.
                </p>
              )}
              <p className="mb-2 text-sm">
                <strong>{sheet.filename}</strong>: {preview.entries.length} fanciers, {preview.entries.reduce((s, e) => s + e.basketed, 0)} birds basketed,{" "}
                {preview.arrivals.length} home. Check the top of the result:
              </p>
              <PreviewTable preview={preview} />
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-muted">Distances and birds per fancier</summary>
                <ul className="mt-1">
                  {preview.entries.map((e) => (
                    <li key={e.fancierName}>
                      {e.fancierName}: {e.distanceKm ? fmtKm(e.distanceKm) : "no bird home"} · {e.returned}/{e.basketed} home
                    </li>
                  ))}
                </ul>
              </details>
              <button
                className="btn btn-primary mt-3"
                disabled={act.busy}
                onClick={() =>
                  void act.run(async () => {
                    const r = await post<{ changed: boolean; warnings: string[] }>(
                      fromSubmission ? `/api/admin/submissions/${fromSubmission}/import` : `/api/admin/races/${race.id}/import`,
                      fromSubmission ? { raceId: race.id, sheet } : sheet,
                    );
                    setSheet(null);
                    setFromSubmission(null);
                    subs.reload();
                    members.reload();
                    await onImported();
                    return r;
                  }, (r) => {
                    const x = r as { changed: boolean; warnings: string[] };
                    return `Imported. ${x.changed ? "Drafts created: review them above and publish." : "Nothing changed since the last import."}${x.warnings.length ? ` ${x.warnings.join(" ")}` : ""}`;
                  })
                }
              >
                Import and calculate
              </button>
            </>
          )}
        </div>
      )}
      {act.view}
    </Card>
  );
}

// ---------- joint races ----------

type AnyRace = { id: number; name: string; date: string; liberationTime: string | null; kind: string; clubId: number; club: string; calculated: boolean };

export function NewJointRace({ season, onCreated }: { season: number; onCreated: () => void }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [races, setRaces] = useState<AnyRace[] | null>(null);
  const [picked, setPicked] = useState<Record<number, number>>({});
  const [name, setName] = useState("");
  const act = useAction();
  useEffect(() => {
    if (open) void get<AnyRace[]>(`/api/admin/all-races?season=${season}`).then(setRaces);
  }, [open, season]);
  if (!open) {
    return (
      <button className="btn btn-primary" onClick={() => setOpen(true)}>
        New joint race
      </button>
    );
  }
  const clubs = [...new Map((races ?? []).map((r) => [r.clubId, r.club])).entries()];
  const ids = Object.values(picked).filter(Boolean);
  return (
    <Card title={`New joint race (${season})`} className="mb-4 w-full">
      {!races ? (
        <Loading />
      ) : (
        <form
          className="grid gap-3 text-sm sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              const r = await post<{ id: number; warnings: string[] }>("/api/admin/joint-races", { sourceRaceIds: ids, name });
              onCreated();
              navigate(`/admin/races/${r.id}`);
              return r;
            }, "Created.");
          }}
        >
          {clubs.map(([clubId, short]) => (
            <label key={clubId} className="block">
              {short} race
              <select className="input mt-1" value={picked[clubId] ?? ""} onChange={(e) => setPicked({ ...picked, [clubId]: Number(e.target.value) })}>
                <option value="">Not in this joint race</option>
                {races
                  .filter((r) => r.clubId === clubId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {fmtDate(r.date)} · {r.name}
                      {r.kind === "training" ? " (training)" : ""}
                      {r.calculated ? "" : " – no results yet"}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          <label className="block sm:col-span-2">
            Name (optional)
            <input className="input mt-1" placeholder="Defaults to the first club's race name" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="sm:col-span-2">
            <button className="btn btn-primary" disabled={act.busy || ids.length < 2}>
              Create joint race
            </button>
            <p className="mt-1 text-xs text-muted">Pick the same liberation from each club. Results are merged by speed when you press Calculate results on the joint race.</p>
            {act.view}
          </div>
        </form>
      )}
    </Card>
  );
}

export function JointSources({ race }: { race: RaceSummary }) {
  const [races, setRaces] = useState<AnyRace[] | null>(null);
  useEffect(() => {
    void get<AnyRace[]>(`/api/admin/all-races?season=${race.season}`).then(setRaces);
  }, [race.season]);
  const linked = (races ?? []).filter((r) => race.linkedRaceIds?.includes(r.id));
  return (
    <Card title="Club races in this joint race" className="mb-4">
      {!races ? (
        <Loading />
      ) : (
        <ul className="space-y-1 text-sm">
          {linked.map((r) => (
            <li key={r.id}>
              <strong>{r.club}</strong>: {r.name} ({fmtDate(r.date)}
              {r.liberationTime ? `, ${r.liberationTime.slice(0, 5)}` : ""}) · {r.calculated ? "has results" : <span className="text-warn">no results yet</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">
        After a club race changes (re-import, recalculation, disqualification), press Calculate results here to rebuild the joint result. Disqualifications are
        per race: one made in a club race also needs making here.
      </p>
    </Card>
  );
}
