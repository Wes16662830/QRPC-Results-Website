# GPS tracking dashboard: investigation and plan

Status: **draft for discussion (4 Dec 2026). Nothing is built yet.**

Goal: show the GPS flight tracks Wes's pigeons record with SkyLeader trackers in a new dashboard, linked to the
Benzing race results the site already has.

## What we know, and what we don't

| Question | Status |
|---|---|
| Where the data lives | On Wes's Windows PC, in the SkyLeader desktop program. Not reachable from the cloud or from this site. |
| SkyLeader's file format (GPX? KML? CSV? a database?) | **Unknown.** The SkyLeader websites could not be reached from the build environment, and a web search found no public manual, export documentation or API. |
| A SkyLeader cloud service or API | **None found.** One retailer listing says the tracker does not send real-time data, so tracks are downloaded from the ring after the bird is home. Treat this as **post-flight only**: no live map. |
| Track contents (sample rate, speed, altitude, ring number) | **Unknown** until we see a real file. |

**The first step is getting one real export file.** Every design choice below depends on its format, and guessing
it would mean writing a parser for data we've never seen.

## Problems to settle before building

1. **Privacy: a track shows where the loft is.** Every track ends at the bird's home loft, which is usually the
   fancier's house, to within a few metres. Members-only (the shared club password) is weak protection, because that
   password is shared widely. Options: trim the last ~500 m of every track, or keep the tracks admin-only.
2. **Is this a club feature or a personal one?** The tracks are only Wes's birds. On a club results site, other
   fanciers may read this as an unfair advantage on display, or ask for the same. If it stays personal, it is simpler
   as an admin-only page (or a separate site), with no member-facing UI at all.
3. **Data size.** 1 point per second over a 6-hour race is ~21 600 points per bird. A raw GPX is 1–3 MB. That is too
   big for a D1 row (and slow to send to a phone), and parsing it in a Pages Function risks the free plan's **10 ms CPU**
   limit.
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
SkyLeader (PC) ──export file──► Admin → GPS → Upload (browser)
                                     │  parse + simplify IN THE BROWSER (no Worker CPU limit)
                                     ▼
                         POST /api/admin/gps  (simplified track JSON, ~20–50 KB)
                                     │
                     D1: gps_flight (metadata + stats)   R2 or D1 blob: simplified track
                                     ▼
                     /gps dashboard: map + charts, linked to the race and the Benzing arrival
```

- **Parse in the browser.** The admin page reads the file, parses it, simplifies the track (Douglas–Peucker to ~1 000
  points, keeping the full-resolution stats), and sends only the result. Worker CPU stays tiny.
- **Keep the raw file.** Store the original upload too (R2, free tier 10 GB) so we can re-parse when the parser improves.
  If we'd rather not add R2, the simplified track fits in D1 as compressed JSON.
- **Parser** in `src/core/gps/`, pure and tested against a real fixture in `fixtures/skyleader/`, the same pattern
  as the Benzing parsers.
- **Link to races by ring number and date.** The Benzing arrival already has the ring, so each track can show its
  official arrival time and speed next to the GPS figures.

### Draft data model (migration `0007_gps.sql`)

| Table | Columns |
|---|---|
| `gps_flight` | id, fancier_id, ring, race_id (nullable: training tosses and free flights too), started_at, ended_at, point_count, distance_flown_m, straight_line_m, max_speed, avg_speed, track_json (simplified, or an R2 key), raw_key, uploaded_at, uploaded_by |

### Dashboard (first version)

- **Map** of one race: every tracked bird's route over the liberation point and the loft (Leaflet + OpenStreetMap tiles).
- **Per bird:** distance flown vs. straight-line distance (route efficiency %), speed over time, stops (speed ≈ 0 for
  more than N minutes), and the official Benzing arrival time and speed.
- **Across races:** a table per bird of efficiency and average speed, to see which birds fly straight lines.

Site changes this needs:

- `public/_headers` CSP: add the tile server to `img-src` (it is `'self' data:` today, so tiles are blocked).
- A new map dependency (Leaflet, ~40 KB gzipped). Load it only on the GPS pages so the rest of the site stays small.
- OpenStreetMap's tile policy is fine for a club's traffic, but needs attribution on the map.

## Order of work

1. **Wes:** export one race's tracks from SkyLeader in each format it offers, and send the files (plus a screenshot of
   the export menu). *Everything else waits for this.*
2. Decide the privacy and club-vs-personal questions above.
3. Parser and tests against the real file.
4. Migration, admin upload page, API.
5. Dashboard: race map first, then per-bird charts, then the across-races table.

## Open questions for Wes

- **G1.** What export options does SkyLeader show (file types)? Does one file hold one bird or a whole flight?
- **G2.** Members-only, or admin-only? Should loft ends be trimmed?
- **G3.** Only your birds, or should other members be able to upload their SkyLeader tracks too?
- **G4.** Training tosses as well as races?
