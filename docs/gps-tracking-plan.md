# GPS tracking dashboard: investigation and plan

Status: **draft for discussion (4 Dec 2026). Nothing is built yet.** Updated after a real SkyLeader export was checked.

Goal: show the GPS flight tracks Wes's pigeons record with SkyLeader trackers in a new dashboard, linked to the
Benzing race results the site already has.

## What the SkyLeader export looks like (sample from 3 Dec 2026)

One real export was checked: a young-bird house-training flight, one bird.

| Finding | Detail | What it means |
|---|---|---|
| Format | Plain GPX: no XML declaration, no namespace, one `<trk>` and one `<trkseg>` per file. Each point has lat, lon, `<ele>` and `<time>`. | A simple regex parser (like the Benzing ones) is enough. No XML library needed. |
| One bird per file | `<name>Ring-67100409</name>`. The file name repeats the flight name and that number: `House_training_Young_birds_67100409_67100409_1796373471.gpx`. | A race means one upload per bird. The upload page must take several files at once. |
| **The "ring" is not the Benzing ring** | SkyLeader says `67100409`. Benzing rings look like `ZA-2025-BORD-3404`. It is almost certainly the **tracker's** ID. | Tracks can't be matched to results automatically. We need a **tracker → bird** table that the admin keeps up to date, with dates, because trackers move between birds. |
| Flight name | Only in the file name (`House_training_Young_birds`), not inside the file. | Keep the file name at upload. Match to a race by date, and let the admin confirm. |
| Last number in the file name | `1796373471` is a Unix time: 4 Dec 2026 08:37 UTC, i.e. when the file was exported. | Ignore it. |
| `<metadata><time>` | 2019-08-22, a fixed value. | Ignore it. |
| Time zone | Times have **no zone**. The bird left the loft at about 18:53 and was back by 19:07. As SAST that is an evening flight. As UTC it would be 20:53 SAST, after dark. | Almost certainly **local time (SAST)**. Confirm once against a race with a known Benzing arrival time before trusting it. |
| **Sampling is sparse** | 378 points over 5 h 39 min. Points come in pairs about 5 s apart, then a gap of about 72 s (median 72 s, max 228 s). | At 70 km/h a bird covers about 1.4 km between pairs. "Distance flown" will **undercount** twisty routes. Speed is only trustworthy across the 5 s pairs or over long stretches. Stops shorter than about 2 minutes can't be seen. |
| Most of the file is the bird sitting at home | Logging runs from 16:02 to 21:41, but the flight was about 15 minutes (9 points more than 300 m from the loft). | Find the flight window automatically (time away from the loft, or from the liberation point for races). Otherwise every stat is dominated by loft time. |
| **GPS jitter at rest is big** | While sitting at the loft, fixes wander up to about 120 m. Summing every segment gives 16 km for a flight that went at most 590 m out, with a "top speed" of 498 km/h. | Raw sums are useless. Filter jumps that imply impossible speeds, and don't add distance while the bird is stationary. |
| Elevation is noisy | Varies by 165 m while the bird sits still. | Don't chart altitude, or smooth it heavily and label it as rough. |
| Size | 66 KB for 5.6 h, about 175 bytes per point. A 10-hour race is about 120 KB. | Files are small. Parsing on the server fits easily inside the free plan's 10 ms CPU, and everything fits in D1. **No R2 needed.** |
| No cloud or API found | The SkyLeader websites couldn't be reached from the build environment, and no API turned up in a search. The `<link>` in the file points at `skyleader.tw` (MX Corp.). | Manual export and upload stays the plan. |

**Do not commit real exports to this repository: it is public.** Each file shows the loft's position to within metres.
Test fixtures must be made from a real file with the coordinates shifted to somewhere else, and the times kept.

## Problems to settle before building

1. **Privacy: a track shows where the loft is.** Every track starts and ends at the loft (usually the fancier's house),
   to within metres, and most of a file is the bird sitting there. Members-only (the shared club password) is weak
   protection, because that password is shared widely. Options: cut every track to the flight and trim the last
   ~500 m, or keep the tracks admin-only.
2. **Is this a club feature or a personal one?** The tracks are only Wes's birds. On a club results site, other
   fanciers may read this as an unfair advantage on display, or ask for the same. If it stays personal, it is simpler
   as an admin-only page (or a separate site), with no member-facing UI at all.
3. **Data quality, not size, is the hard part.** Files are small, but the fixes are sparse and noisy (see above), so
   every statistic needs filtering. A naive "distance flown" or "top speed" would be badly wrong.
4. **Getting data from the PC to Cloudflare.** Something has to move it. See below.

## How the data gets in (recommended: manual upload)

| Option | Effort | Fragility | Verdict |
|---|---|---|---|
| **A. Export in SkyLeader → upload on an admin page** | Low | Low: depends only on the export format | **Do this first.** A few uploads per race day is fine for one fancier. |
| B. Small script on the PC that watches the export folder and uploads | Medium | Medium: needs a token on the PC, breaks if paths change | Only if A becomes a chore. |
| C. Read SkyLeader's own database directly | High | High: undocumented, can change with any SkyLeader update | No. |
| D. SkyLeader cloud API | n/a | n/a | None found. |

## Proposed design

```
SkyLeader (PC) ──export .gpx files──► Admin → GPS → Upload (several files at once)
                                              ▼
                          POST /api/admin/gps  → parse, filter jitter, find flight window
                                              ▼
                     D1: gps_flight (stats + cleaned track + raw gz) · tracker_assignment
                                              ▼
                     /gps dashboard: map + charts, linked to the race and the Benzing arrival
```

- **Parse on the server.** Files are about 100 KB, so parsing fits the free plan's CPU limit and keeps one code path.
- **Clean before storing:** drop fixes that imply more than 150 km/h, collapse stationary clusters, and cut the
  track to the flight window. Store the cleaned track (a few KB) in D1. Keep the raw file too, as compressed text
  in D1 (about 15 KB gzipped), so the cleaning can be redone when it improves.
- **Parser** in `src/core/gps/`, pure and tested against a shifted-coordinate fixture in `fixtures/skyleader/`, the
  same pattern as the Benzing parsers.
- **Link to races through a tracker table.** SkyLeader's number is the tracker, not the ring (see above). An admin
  table says which tracker was on which bird from which date. Upload date + tracker → bird → Benzing arrival.

### Draft data model (migration `0007_gps.sql`)

| Table | Columns |
|---|---|
| `tracker_assignment` | tracker_id (SkyLeader number), ring (Benzing format), fancier_id, from_date, to_date |
| `gps_flight` | id, tracker_id, ring (resolved at upload), race_id (nullable: training and house flights too), flight_name (from the file name), logged_from, logged_to, flight_start, flight_end, point_count, distance_flown_m, max_out_m, straight_line_m, avg_speed, track_json (cleaned), raw_gz, uploaded_at, uploaded_by |

### Dashboard (first version)

- **Map** of one flight: every tracked bird's route, with the liberation point (Leaflet + OpenStreetMap tiles).
- **Per bird:** distance flown vs. straight-line distance (route efficiency %, an *under*-estimate given ~72 s fixes),
  speed over time, stops longer than ~3 minutes, and the official Benzing arrival time and speed.
- **Training and house flights:** how far out, how long, and the route on the map. This works today with the sample file.
- **Across races:** a table per bird of efficiency and average speed, to see which birds fly straight lines.

Site changes this needs:

- `public/_headers` CSP: add the tile server to `img-src` (it is `'self' data:` today, so tiles are blocked).
- A new map dependency (Leaflet, ~40 KB gzipped). Load it only on the GPS pages so the rest of the site stays small.
- OpenStreetMap's tile policy is fine for a club's traffic, but needs attribution on the map.

## Order of work

1. ~~Get a real export.~~ Done (house flight, 3 Dec 2026).
2. **Wes:** export one **race** for a bird that has a Benzing arrival time, to confirm the time zone and see a long track.
3. Decide the privacy and club-vs-personal questions above.
4. Parser, jitter filter and flight-window detection, tested against a shifted-coordinate fixture.
5. Migration, tracker table, admin upload page (several files at once), API.
6. Dashboard: flight map first, then per-bird charts, then the across-races table.

## Open questions for Wes

- **G1.** ~~Export format~~ answered: GPX, one bird per file. Can SkyLeader export a whole flight (all birds) in one go?
- **G2.** Members-only, or admin-only? Should the loft ends be trimmed?
- **G3.** Only your birds, or should other members be able to upload their SkyLeader tracks too?
- **G4.** Training tosses and house flights as well as races?
- **G5.** Is `67100409` the tracker's number? Which tracker is on which bird right now?
- **G6.** Can the tracker log more often than every ~72 s? A finer rate would make the distance and speed figures much better.
