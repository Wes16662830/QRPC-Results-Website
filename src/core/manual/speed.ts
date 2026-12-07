/**
 * Results for clubs without electronic clocks: distances from loft and liberation coordinates,
 * flying time with night hours taken out, speed and positions. Pure and deterministic.
 *
 * The output has the same shape as an imported Benzing sheet, so every competition scores it unchanged.
 */

export interface Coord {
  lat: number;
  lon: number;
}

/** Distance in metres on the WGS84 ellipsoid (Vincenty's inverse formula), as used by racing federations. */
export function vincentyM(a: Coord, b: Coord): number {
  const A = 6378137.0;
  const F = 1 / 298.257223563;
  const B = A * (1 - F);
  const rad = Math.PI / 180;
  const L = (b.lon - a.lon) * rad;
  const U1 = Math.atan((1 - F) * Math.tan(a.lat * rad));
  const U2 = Math.atan((1 - F) * Math.tan(b.lat * rad));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
  let lambda = L;
  let sinSigma = 0, cosSigma = 0, sigma = 0, cosSqAlpha = 0, cos2SigmaM = 0;
  for (let i = 0; i < 200; i++) {
    const sinLambda = Math.sin(lambda), cosLambda = Math.cos(lambda);
    sinSigma = Math.sqrt((cosU2 * sinLambda) ** 2 + (cosU1 * sinU2 - sinU1 * cosU2 * cosLambda) ** 2);
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinLambda) / sinSigma;
    cosSqAlpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cosSqAlpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cosSqAlpha;
    const C = (F / 16) * cosSqAlpha * (4 + F * (4 - 3 * cosSqAlpha));
    const prev = lambda;
    lambda = L + (1 - C) * F * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - prev) < 1e-12) break;
  }
  const uSq = (cosSqAlpha * (A * A - B * B)) / (B * B);
  const bigA = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const bigB = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
  const deltaSigma =
    bigB * sinSigma * (cos2SigmaM + (bigB / 4) * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) - (bigB / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
  return B * bigA * (sigma - deltaSigma);
}

/**
 * Reads one coordinate: decimal degrees ("-31.870925"), or degrees/minutes/seconds with a hemisphere
 * ("31°52'15.33\"S", "31 52 15.33 S", "S31 52.2555"). South and West are negative. Null if unreadable.
 */
export function parseCoordinate(raw: string, axis: "lat" | "lon"): number | null {
  const s = raw.trim().toUpperCase().replace(/,/g, ".");
  if (!s) return null;
  const hemi = /[NSEW]/.exec(s)?.[0] ?? null;
  if (hemi && (axis === "lat" ? !/[NS]/.test(hemi) : !/[EW]/.test(hemi))) return null;
  const nums = s.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length > 3) return null;
  const [d, m = "0", sec = "0"] = nums;
  const deg = Math.abs(Number(d));
  if (Number(m) >= 60 || Number(sec) >= 60 || Number(m) < 0 || Number(sec) < 0) return null;
  let v = deg + Number(m) / 60 + Number(sec) / 3600;
  if (d!.startsWith("-") || hemi === "S" || hemi === "W") v = -v;
  const max = axis === "lat" ? 90 : 180;
  if (!Number.isFinite(v) || Math.abs(v) > max) return null;
  return Math.round(v * 1e7) / 1e7;
}

const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "6:5" style input is refused; "06:05" or "06:05:09" are fine. Returns "HH:MM:SS" or null. */
export function normaliseTime(raw: string): string | null {
  const m = TIME_RE.exec(raw.trim());
  if (!m) return null;
  const [h, mi, s = "00"] = [Number(m[1]), Number(m[2]), m[3]];
  if (h > 23 || mi > 59 || Number(s) > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}:${s.padStart(2, "0")}`;
}

/** Seconds since 1970 for a local wall-clock date + time (no time zone needed: all times share one). */
function wall(date: string, time: string): number {
  return Date.parse(`${date}T${time}Z`) / 1000;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

export interface NightHours {
  /** Clock stops (e.g. "18:30:00"). */
  start: string;
  /** Clock runs again (e.g. "06:00:00"); the next morning when earlier than start. */
  end: string;
}

/**
 * Flying seconds from liberation to arrival, with every night period between them left out.
 * Throws a readable error for arrivals before liberation or during night hours.
 */
export function flyingSeconds(libDate: string, libTime: string, arrDate: string, arrTime: string, night: NightHours | null): number {
  const lib = wall(libDate, libTime);
  const arr = wall(arrDate, arrTime);
  if (arr <= lib) throw new Error("arrives before liberation");
  let seconds = arr - lib;
  if (arrDate === libDate) {
    if (night && night.start > night.end && arrTime >= night.start) throw new Error(`arrives after night hours start (${night.start.slice(0, 5)})`);
    return seconds;
  }
  if (!night) throw new Error("arrives on a later day, but this race has no night hours set");
  if (night.start <= night.end) throw new Error("night hours must start in the evening and end the next morning");
  for (let d = libDate; d < arrDate; d = addDays(d, 1)) {
    const from = wall(d, night.start);
    const to = wall(addDays(d, 1), night.end);
    if (arr > from && arr < to) throw new Error(`arrives during night hours (${night.start.slice(0, 5)}–${night.end.slice(0, 5)})`);
    const overlap = Math.min(arr, to) - Math.max(lib, from);
    if (overlap > 0) seconds -= overlap;
  }
  return seconds;
}

export interface ManualMember extends Coord {
  name: string;
}

export interface ArrivalRow {
  /** Row number in the spreadsheet (for error messages). */
  row: number;
  fancier: string;
  ring: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM or HH:MM:SS */
  time: string;
}

export interface BasketingRow {
  row: number;
  fancier: string;
  basketed: number;
}

export interface ManualRaceInput {
  liberation: Coord & { date: string; time: string };
  night: NightHours | null;
  members: readonly ManualMember[];
  arrivals: readonly ArrivalRow[];
  basketing: readonly BasketingRow[];
}

/** Same fields as a stored Benzing sheet arrival. */
export interface ManualArrival {
  listOrder: number;
  position: number;
  fancierName: string;
  benzingFancierId: null;
  ring: string;
  sex: null;
  nomination: null;
  arrivalDay: number;
  arrivalTime: string;
  speedMilli: number;
  distanceM: number;
  loftOrder: number;
  loftBasketed: number;
}

export interface ManualRaceResult {
  arrivals: ManualArrival[];
  /** Every basketing fancier, including those with no birds home. */
  entries: { fancierName: string; basketed: number; returned: number; distanceM: number }[];
  errors: string[];
  warnings: string[];
  minDistanceM: number | null;
  maxDistanceM: number | null;
}

export const normaliseRing = (ring: string) => ring.trim().toUpperCase().replace(/\s+/g, "-").replace(/-+/g, "-");
const key = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Speed in m/min × 1000, rounded to the nearest whole number. */
export function speedMilli(distanceM: number, seconds: number): number {
  return Math.round((distanceM / (seconds / 60)) * 1000);
}

/**
 * Builds a full race result from spreadsheet rows. Any error leaves `arrivals` empty, so a bad sheet is
 * never half-imported; warnings do not block.
 */
export function computeManualRace(input: ManualRaceInput): ManualRaceResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const members = new Map(input.members.map((m) => [key(m.name), m]));
  const lib = input.liberation;
  if (!DATE_RE.test(lib.date)) errors.push("The race has no valid liberation date.");
  const libTime = normaliseTime(lib.time);
  if (!libTime) errors.push("The race has no valid liberation time.");

  const memberFor = (name: string, where: string) => {
    const m = members.get(key(name));
    if (!m) errors.push(`${where}: "${name}" is not a member of this club. Add them under Members, or fix the spelling.`);
    return m;
  };

  // Basketing: one row per fancier.
  const basketed = new Map<string, number>();
  for (const b of input.basketing) {
    const m = memberFor(b.fancier, `Basketing row ${b.row}`);
    if (!m) continue;
    if (!Number.isInteger(b.basketed) || b.basketed < 1) {
      errors.push(`Basketing row ${b.row}: birds basketed must be a whole number of at least 1.`);
      continue;
    }
    if (basketed.has(m.name)) errors.push(`Basketing row ${b.row}: ${m.name} is listed twice.`);
    basketed.set(m.name, b.basketed);
  }

  type Bird = { row: number; member: ManualMember; ring: string; date: string; time: string; seconds: number; distanceM: number };
  const birds: Bird[] = [];
  const rings = new Map<string, number>();
  const distanceFor = new Map<string, number>();
  const distanceOf = (m: ManualMember) => {
    let d = distanceFor.get(m.name);
    if (d === undefined) {
      d = Math.round(vincentyM(lib, m));
      distanceFor.set(m.name, d);
    }
    return d;
  };
  for (const a of input.arrivals) {
    const where = `Arrivals row ${a.row}`;
    const m = memberFor(a.fancier, where);
    const ring = normaliseRing(a.ring);
    if (!ring) errors.push(`${where}: ring number is empty.`);
    else if (rings.has(ring)) errors.push(`${where}: ring ${ring} is already on row ${rings.get(ring)}.`);
    else rings.set(ring, a.row);
    const time = normaliseTime(a.time);
    if (!time) errors.push(`${where}: "${a.time}" is not a time (use HH:MM:SS).`);
    if (!DATE_RE.test(a.date)) errors.push(`${where}: "${a.date}" is not a date (use YYYY-MM-DD).`);
    if (!m || !time || !ring || !DATE_RE.test(a.date) || !libTime) continue;
    if (!basketed.has(m.name)) {
      errors.push(`${where}: ${m.name} has birds home but no birds basketed on the Basketing sheet.`);
      basketed.set(m.name, 0);
    }
    let seconds: number;
    try {
      seconds = flyingSeconds(lib.date, libTime, a.date, time, input.night);
    } catch (e) {
      errors.push(`${where} (${ring}): ${(e as Error).message}.`);
      continue;
    }
    birds.push({ row: a.row, member: m, ring, date: a.date, time, seconds, distanceM: distanceOf(m) });
  }

  for (const [name, n] of basketed) {
    const home = birds.filter((b) => b.member.name === name).length;
    if (n > 0 && home > n) errors.push(`${name} has ${home} birds home but only ${n} basketed.`);
  }
  for (const name of basketed.keys()) if (members.get(key(name))) distanceOf(members.get(key(name))!);
  for (const d of distanceFor.values()) if (d < 1000) warnings.push("A loft is less than 1 km from the liberation point. Check the coordinates.");

  // Fastest first; equal speeds: earlier clock time, then sheet order.
  const scored = birds
    .map((b) => ({ ...b, speed: speedMilli(b.distanceM, b.seconds) }))
    .sort((x, y) => y.speed - x.speed || x.date.localeCompare(y.date) || x.time.localeCompare(y.time) || x.row - y.row);
  const loftCount = new Map<string, number>();
  const arrivals: ManualArrival[] = scored.map((b, i) => {
    const loftOrder = (loftCount.get(b.member.name) ?? 0) + 1;
    loftCount.set(b.member.name, loftOrder);
    return {
      listOrder: i + 1,
      position: i + 1,
      fancierName: b.member.name,
      benzingFancierId: null,
      ring: b.ring,
      sex: null,
      nomination: null,
      arrivalDay: Math.round((Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${lib.date}T00:00:00Z`)) / 86400000) + 1,
      arrivalTime: b.time,
      speedMilli: b.speed,
      distanceM: b.distanceM,
      loftOrder,
      loftBasketed: basketed.get(b.member.name) ?? 0,
    };
  });
  // Equal speeds share a position, like Benzing (25, 25, 27).
  for (let i = 1; i < arrivals.length; i++) if (arrivals[i]!.speedMilli === arrivals[i - 1]!.speedMilli) arrivals[i]!.position = arrivals[i - 1]!.position;

  const entries = [...basketed].map(([name, n]) => ({ fancierName: name, basketed: n, returned: loftCount.get(name) ?? 0, distanceM: distanceFor.get(name) ?? 0 }));
  const dists = [...distanceFor.values()];
  const ok = errors.length === 0;
  return {
    arrivals: ok ? arrivals : [],
    entries: ok ? entries : [],
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    minDistanceM: dists.length ? Math.min(...dists) : null,
    maxDistanceM: dists.length ? Math.max(...dists) : null,
  };
}

/** Arrivals of several clubs' sheets for the same race, merged into one result by speed. */
export function mergeJoint<T extends { speedMilli: number; listOrder: number; position: number; arrivalDay: number; arrivalTime: string }>(sheets: readonly (readonly T[])[]): T[] {
  const all = sheets.flatMap((s, sheet) => s.map((a) => ({ a, sheet })));
  all.sort(
    (x, y) =>
      y.a.speedMilli - x.a.speedMilli || x.a.arrivalDay - y.a.arrivalDay || x.a.arrivalTime.localeCompare(y.a.arrivalTime) || x.sheet - y.sheet || x.a.listOrder - y.a.listOrder,
  );
  const out = all.map(({ a }, i) => ({ ...a, listOrder: i + 1, position: i + 1 }));
  for (let i = 1; i < out.length; i++) if (out[i]!.speedMilli === out[i - 1]!.speedMilli) out[i]!.position = out[i - 1]!.position;
  return out;
}
