import { describe, expect, it } from "vitest";
import { computeManualRace, flyingSeconds, mergeJoint, normaliseRing, normaliseTime, parseCoordinate, speedMilli, vincentyM } from "../src/core/manual/speed";

describe("distance", () => {
  it("Vincenty matches the published Flinders Peak → Buninyong geodesic (54 972.271 m)", () => {
    expect(vincentyM({ lat: -37.95103342, lon: 144.42486789 }, { lat: -37.65282114, lon: 143.92649554 })).toBeCloseTo(54972.271, 2);
  });
  it("same point is 0", () => {
    expect(vincentyM({ lat: -31.9, lon: 26.9 }, { lat: -31.9, lon: 26.9 })).toBe(0);
  });
});

describe("coordinates", () => {
  it("decimal and DMS forms", () => {
    expect(parseCoordinate("-31.870925", "lat")).toBe(-31.870925);
    expect(parseCoordinate("31°52'15.33\"S", "lat")).toBeCloseTo(-31.8709250, 6);
    expect(parseCoordinate("31 52 15.33 S", "lat")).toBeCloseTo(-31.870925, 6);
    expect(parseCoordinate("S31 52.2555", "lat")).toBeCloseTo(-31.870925, 6);
    expect(parseCoordinate("26 52 30 E", "lon")).toBe(26.875);
    expect(parseCoordinate("26,875", "lon")).toBe(26.875);
  });
  it("rejects nonsense", () => {
    expect(parseCoordinate("", "lat")).toBeNull();
    expect(parseCoordinate("31 52 15 E", "lat")).toBeNull();
    expect(parseCoordinate("95", "lat")).toBeNull();
    expect(parseCoordinate("31 75 00 S", "lat")).toBeNull();
    expect(parseCoordinate("abc", "lon")).toBeNull();
  });
});

describe("times", () => {
  it("normalises", () => {
    expect(normaliseTime("6:05")).toBe("06:05:00");
    expect(normaliseTime("14:28:13")).toBe("14:28:13");
    expect(normaliseTime("24:00")).toBeNull();
    expect(normaliseTime("14.28")).toBeNull();
  });
  it("same day: plain elapsed time", () => {
    expect(flyingSeconds("2026-07-04", "08:00:00", "2026-07-04", "14:00:00", null)).toBe(6 * 3600);
  });
  it("day 2: night hours are taken out", () => {
    // 08:00 → 18:30 (10.5 h) + 06:00 → 07:00 (1 h) = 11.5 h
    expect(flyingSeconds("2026-07-04", "08:00:00", "2026-07-05", "07:00:00", { start: "18:30:00", end: "06:00:00" })).toBe(11.5 * 3600);
  });
  it("day 3: two nights out", () => {
    expect(flyingSeconds("2026-07-04", "08:00:00", "2026-07-06", "07:00:00", { start: "18:30:00", end: "06:00:00" })).toBe((10.5 + 12.5 + 1) * 3600);
  });
  it("refuses impossible arrivals", () => {
    const night = { start: "18:30:00", end: "06:00:00" };
    expect(() => flyingSeconds("2026-07-04", "08:00:00", "2026-07-04", "07:00:00", night)).toThrow(/before liberation/);
    expect(() => flyingSeconds("2026-07-04", "08:00:00", "2026-07-04", "19:00:00", night)).toThrow(/after night hours/);
    expect(() => flyingSeconds("2026-07-04", "08:00:00", "2026-07-05", "05:00:00", night)).toThrow(/during night hours/);
    expect(() => flyingSeconds("2026-07-04", "08:00:00", "2026-07-05", "07:00:00", null)).toThrow(/no night hours/);
    expect(() => flyingSeconds("2026-07-04", "08:00:00", "2026-07-05", "07:00:00", { start: "06:00:00", end: "18:00:00" })).toThrow(/evening/);
  });
  it("speed in m/min × 1000", () => {
    expect(speedMilli(477685, 22293)).toBe(1285655);
  });
});

describe("computeManualRace", () => {
  const lib = { lat: -29.15, lon: 29.98, date: "2026-07-04", time: "08:00" };
  const members = [
    { name: "Anna Smith", lat: -31.9, lon: 26.88 },
    { name: "Ben Jones", lat: -31.91, lon: 26.87 },
  ];
  it("ranks by speed, keeps loft order and basketed counts", () => {
    const r = computeManualRace({
      liberation: lib,
      night: null,
      members,
      arrivals: [
        { row: 2, fancier: "anna  smith", ring: "za 2025 qrpc 1", date: "2026-07-04", time: "13:10:00" },
        { row: 3, fancier: "Ben Jones", ring: "ZA-2025-X-2", date: "2026-07-04", time: "13:00:00" },
        { row: 4, fancier: "Anna Smith", ring: "ZA-2025-QRPC-3", date: "2026-07-04", time: "13:20:00" },
      ],
      basketing: [
        { row: 2, fancier: "Anna Smith", basketed: 4 },
        { row: 3, fancier: "Ben Jones", basketed: 2 },
      ],
    });
    expect(r.errors).toEqual([]);
    expect(r.arrivals.map((a) => [a.position, a.fancierName, a.ring, a.loftOrder, a.loftBasketed])).toEqual([
      [1, "Ben Jones", "ZA-2025-X-2", 1, 2],
      [2, "Anna Smith", "ZA-2025-QRPC-1", 1, 4],
      [3, "Anna Smith", "ZA-2025-QRPC-3", 2, 4],
    ]);
    expect(r.entries).toEqual([
      expect.objectContaining({ fancierName: "Anna Smith", basketed: 4, returned: 2 }),
      expect.objectContaining({ fancierName: "Ben Jones", basketed: 2, returned: 1 }),
    ]);
    expect(r.minDistanceM).toBeLessThan(r.maxDistanceM!);
    expect(r.arrivals[0]!.arrivalDay).toBe(1);
  });

  it("collects every problem and imports nothing", () => {
    const r = computeManualRace({
      liberation: lib,
      night: null,
      members,
      arrivals: [
        { row: 2, fancier: "Nobody", ring: "R1", date: "2026-07-04", time: "13:00" },
        { row: 3, fancier: "Ben Jones", ring: "R2", date: "2026-07-04", time: "1pm" },
        { row: 4, fancier: "Ben Jones", ring: "R3", date: "04/07/2026", time: "13:00" },
        { row: 5, fancier: "Ben Jones", ring: "R4", date: "2026-07-04", time: "13:00" },
        { row: 6, fancier: "Ben Jones", ring: "r4", date: "2026-07-04", time: "13:01" },
        { row: 7, fancier: "Anna Smith", ring: "R5", date: "2026-07-05", time: "07:00" },
        { row: 8, fancier: "Ben Jones", ring: "", date: "2026-07-04", time: "13:02" },
      ],
      basketing: [
        { row: 2, fancier: "Ben Jones", basketed: 1 },
        { row: 3, fancier: "Ben Jones", basketed: 1 },
        { row: 4, fancier: "Anna Smith", basketed: 0 },
      ],
    });
    expect(r.arrivals).toEqual([]);
    expect(r.errors.join("\n")).toMatch(/"Nobody" is not a member/);
    expect(r.errors.join("\n")).toMatch(/"1pm" is not a time/);
    expect(r.errors.join("\n")).toMatch(/"04\/07\/2026" is not a date/);
    expect(r.errors.join("\n")).toMatch(/ring R4 is already on row 5/);
    expect(r.errors.join("\n")).toMatch(/Ben Jones is listed twice/);
    expect(r.errors.join("\n")).toMatch(/at least 1/);
    expect(r.errors.join("\n")).toMatch(/no night hours/);
    expect(r.errors.join("\n")).toMatch(/ring number is empty/);
    expect(r.errors.join("\n")).toMatch(/Ben Jones has 2 birds home but only 1 basketed/);
  });

  it("requires basketing for fanciers with birds home", () => {
    const r = computeManualRace({
      liberation: lib, night: null, members,
      arrivals: [{ row: 2, fancier: "Ben Jones", ring: "R1", date: "2026-07-04", time: "13:00" }],
      basketing: [],
    });
    expect(r.errors[0]).toMatch(/no birds basketed/);
  });

  it("equal speeds share a position", () => {
    const r = computeManualRace({
      liberation: lib, night: null, members: [{ name: "A", lat: -31.9, lon: 26.88 }],
      arrivals: [
        { row: 2, fancier: "A", ring: "R1", date: "2026-07-04", time: "13:00" },
        { row: 3, fancier: "A", ring: "R2", date: "2026-07-04", time: "13:00" },
        { row: 4, fancier: "A", ring: "R3", date: "2026-07-04", time: "13:05" },
      ],
      basketing: [{ row: 2, fancier: "A", basketed: 3 }],
    });
    expect(r.arrivals.map((a) => [a.position, a.ring])).toEqual([[1, "R1"], [1, "R2"], [3, "R3"]]);
  });
});

describe("joint merge", () => {
  it("merges by speed and renumbers", () => {
    const a = (speedMilli: number, listOrder: number, ring: string) => ({ speedMilli, listOrder, position: listOrder, arrivalDay: 1, arrivalTime: "13:00:00", ring });
    const out = mergeJoint([[a(1300, 1, "A1"), a(1200, 2, "A2")], [a(1250, 1, "B1"), a(1200, 2, "B2")]]);
    expect(out.map((x) => [x.position, x.listOrder, x.ring])).toEqual([[1, 1, "A1"], [2, 2, "B1"], [3, 3, "A2"], [3, 4, "B2"]]);
  });
  it("ring normalising", () => {
    expect(normaliseRing(" za 2025  bord - 1 ")).toBe("ZA-2025-BORD-1");
  });
});
