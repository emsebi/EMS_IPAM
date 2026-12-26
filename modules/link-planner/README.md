# Link Planner — MVP 0.1.0-lab.1


## 0.2.5-lab.1 — Reuse terrain from a local calculation report

After fetching terrain, keep the existing **Download calculation report (JSON)** file. In **Use elevation from an offline report**, select that file, review its declared source, original retrieval time, A→B endpoints and missing-sample count, then explicitly apply it. The current endpoints must match to six decimal places and in the same direction. Applying samples does not load the file's radio inputs/name, contact a terrain service, or write a scenario. Clearance and reports are recalculated using current inputs; precomputed file results are ignored.

Only `EMS-IPAM-Link-Planner-Report/2` JSON up to128KiB with valid coordinates,3–100 numeric/null elevation samples, dataset, source and UTC retrieval timestamp is accepted. `null` stays missing and prevents a clearance prediction. Invalid/mismatched files preserve the current plan/profile. Preview can be cancelled; old file reads or online terrain responses cannot override an explicitly applied newer file. Imported provenance is marked as an unverified offline file in the UI and subsequent JSON/HTML/PDF reports. Samples are interpreted in the report's equally spaced A→B order and metres above sea level; provenance/freshness and physical accuracy are not authenticated.

This is local reuse of an already exported calculation report, not a general CSV/DEM parser. Scenario save still stores inputs only; keep the JSON file for reuse after a full browser reload. The underlying map tiles still require internet. No backend/schema or device access changes. Tests use labeled synthetic terrain and the real report download/file-picker flow, not a live terrain provider. Deployment and engineering/user acceptance remain separate in#89.


## 0.2.4-lab.4 — Save the submitted plan without losing newer work

While a scenario POST is pending, Save is disabled and repeated handler calls cannot create a second copy, including after leaving and reopening the planner. Editing, loading another plan or changing selection revokes the old save's right to change the current selection/name. The server-committed snapshot stays available in the list; a bilingual message distinguishes it from later unsaved edits. Draft names also survive module re-entry. Older list responses cannot hide the newly saved record. A failed/unconfirmed write releases the button and asks the user to check stored scenarios before an explicit retry; there is no automatic retry.

This guards one open planner instance, not independent browser tabs or a reload during an uncertain network outcome. Save still creates a new named snapshot; it does not overwrite existing scenarios. Backend, schema, RF calculations and delete semantics are unchanged. Browser tests delay real disposable-server POST/GET responses in both languages and verify exact persisted inputs, one record per save, draft/new-load/re-entry preservation, failure/retry and unchanged pre-existing scenarios. CI/installation/user acceptance are separate in #89. No VM deployment is part of this change; installed Fiber 031ce68 remains untouched awaiting user feedback.

## 0.2.4-lab.3 — Scenario loads preserve newer work

A scenario response belongs to its explicit Load action, selected scenario and rendered planner. A later Load, form/name/model/reference edit, map pick, terrain request, save/delete action or re-entry invalidates it. Selecting away and back does not revive an old request. Obsolete success, error and completion handlers cannot replace the current plan or clear a newer loading state.

The current plan and completed terrain profile remain available while loading and after a failed or malformed response, including JSON/printable reports. Only a validated current success replaces the plan and clears terrain for the newly loaded scenario. A bilingual status explains loading/failure; explicit retry remains available and the successfully loaded scenario stays selected. Saved-list refresh preserves the selection when it still exists. No backend, scenario schema, RF mathematics, permissions or RADIUS change. This does not cancel an already-started server request or change save/delete concurrency semantics.

The bilingual browser regression delays actual isolated-server scenario GET responses, tests both completion orders, edits and coordinate round trips, selection changes, map picks and re-entry, then verifies failure/malformed-response preservation and retry. Stored scenarios are equal before/after and the flow makes no write requests. CI and VM evidence remain separate in #66/#89; VM and engineering acceptance are still open.

## 0.2.4-lab.2 — Terrain responses belong to the current request

Changing endpoint coordinates (typed or map-picked), starting a scenario load, or reopening the planner invalidates pending terrain requests. A late success, failure or completion cannot replace a newer profile, clear its chart/report, change the status, or unlock the newer request's button. Returning to the original coordinates does not revive an invalidated in-flight request. Existing completed profiles remain bound to their exact coordinate key; height/RF edits keep the terrain and use the latest assumptions.

The new path can be loaded explicitly without waiting for an obsolete response; changing coordinates does not automatically request terrain. This is client-side response ownership, not cancellation of an already-started server/provider request, and the existing server rate limits remain in force. A current failure is still visible and an explicit retry can recover. Scenario JSON, mathematics, backend permissions and RADIUS are unchanged. Bilingual browser regression holds real HTTP responses in both completion orders, checks map/chart/JSON/HTML state and verifies no scenario writes; see #99/#89 for exact-SHA CI. VM installation and engineering acceptance remain open.

## 0.2.4-lab.1 — Explicit manufacturer RF reference

For **MikroTik LHG 5 ac (RBLHGG-5acD)** and **LHG XL 5 ac (RBLHGG-5acD-XL)**, preview a common published 6/54 Mbit/s or MCS0/7/9 row, then explicitly copy its TX power and RX sensitivity into both sites. Preview alone leaves all manual RF values unchanged. The selection, source revision and four values survive scenario save/load; matching references appear in JSON and offline printable HTML/PDF. Editing RF values, models, frequency, channel width/streams or protocol removes the applied attribution without overwriting numeric values. Unsupported combinations retain manual inputs.

Sources checked **2026-12-02**: [LHG 5 ac Wireless Specification](https://mikrotik.com/product/lhg_5_ac) and [LHG XL 5 ac Wireless Specification](https://mikrotik.com/product/lhg_xl_5_ac). Both tables publish TX/RX pairs of 25/−96 (6 Mbit/s, MCS0), 21/−80 (54 Mbit/s), 20/−75 (MCS7) and 18/−70 dBm (MCS9). **Their channel width, spatial-stream and BER conditions are unspecified.** These are conditional manual assumptions, not a validated sensitivity curve, predicted adaptive MCS or payload throughput. The reference selector requires a common IEEE protocol and the international family range 5.15–5.875 GHz; this does not authorize country-specific channels/EIRP. Verify the exact regional variant and firmware. Preview/apply makes no external or equipment request. Broader model curves, rain availability, VM installation and user acceptance remain open in #66/#89.

## 0.2.3-lab.1 — Independent RF budgets in both directions

Enter **Site A TX power / Site B RX sensitivity** for A→B, and the optional **Site B TX power / Site A RX sensitivity** for B→A. The result shows EIRP, received power and margin separately, plus the lower margin and its direction. A positive forward margin no longer hides a negative return margin. The calculation assumes the same frequency and reciprocal path losses; each site's gain and cable loss apply in both transmit and receive roles.

Existing scenario fields keep their A→B meaning. Missing reverse values remain unknown; they are never copied from A→B or a manufacturer family. Entering only B TX power enables reverse received power but not its margin. Saving and loading preserves both new inputs in the existing scenario JSON without a schema migration. JSON and offline printable HTML/PDF reports carry both directions and the missing-data limitation. These mathematical margins are not measured throughput, MCS selection, regulatory approval or rain availability. VM/user acceptance remains open; RADIUS and Radio are unchanged and no live equipment is contacted.

**Status:** isolated implementation under `modules/link-planner/`, not merged to main and not an RF field certification. Tracked by [Issue #66](https://github.com/emsebi/EMS_IPAM/issues/66).

## Purpose

Point-to-point radio *planning* and transparent first-order geometry, with no SSH, SNMP, scripts, periodic monitoring, RADIUS interaction, or configuration push to equipment.

This module is separate from **Radio Management** (documentation of existing AP/Station relationships). The SDK v1 panel appears at `#/module/link-planner` for administrators once its module folder is installed and application restarted.

## Available in this milestone

- Select Site A and Site B by clicking an OpenStreetMap map, or enter WGS84 latitude/longitude manually.
- Specify independently for each site: **building height, tower height and antenna mount offset** above the SRTM ground elevation. The sum represents antenna height above ground, so enter zero for any component that is not physically stacked.
- Fetch **81 path elevation samples** manually (never in background) from Open Topo Data's public SRTM90m provider, through a fixed-URL, authenticated and rate-limited backend. Cache successful results for 10 minutes to reduce public API use.
- Plot sampled terrain, geometric LOS and first-Fresnel clearance requirement (default 60%), including effective Earth curvature with adjustable **k-factor** (default 4/3). Show worst sampled clearance and **uniform increase in both antenna heights** needed to resolve the sampled deficit.
- Compute free-space path loss, theoretical EIRP, received power, and margin against the **user-entered** receiver sensitivity. Frequency, gains, cable and other losses can be set manually.
- Store up to 100 named scenarios as input configuration in a dedicated `link_planner_scenarios` PostgreSQL table. Loading a scenario does not silently reuse old terrain: the elevation service must be queried again.
- Download a JSON calculation/report snapshot including parameters, formulas' outputs and the terrain samples/source **if loaded**.
- Persian/English labels, narrow-screen layout, no extra frontend dependency.

## Scientific and operational limitations

- **Terrain:** SRTM90m approximately 90 m raster, approximate vertical accuracy; public coverage approximately **60° S to 60° N**. The 81 samples are a sampling of this raster and do not resolve every obstacle, roof, tree, or localized ridge. Public API availability and rate limits are outside this project's control. Missing or null elevation produces **UNKNOWN**, never a positive clearance result.
- **Fresnel:** first zone radius is `sqrt(lambda * d1 * d2 / (d1 + d2))`. Earth bulge is `d1*d2/(2*k*R)` with mean Earth radius 6,371,008.8 m. The sampled clearance is LOS height minus sampled terrain, bulge and selected zone percentage. This is **an estimate, not a field survey or a path diversity model**.
- **RF:** FSPL `32.44 + 20log10(distance_km) + 20log10(freq_MHz)`; EIRP `TX_power + TX_gain - TX_cable_loss`; received power subtracts free-space, RX cable and optional other losses. No regulatory EIRP approval is implied.
- **Not yet delivered:** Manufacturer/model-dependent modulation, MCS, QAM, Throughput, and climate-based rain-fade Availability. Entering “MikroTik” or “Mimosa” alone cannot produce valid modulation/availability figures. These require model datasheets, channel width, path weather statistics and further verification, tracked on Issue #66.
- No third-party map provider receives your inventory, usernames or passwords, but requests for OpenStreetMap tiles expose the viewed map area to the tile host. The server sends coordinates (not credentials) to the public Open Topo Data elevation provider only **after clicking Load terrain**.

Official upstream terrain information: [Open Topo Data API](https://www.opentopodata.org/api/) and [SRTM dataset notes](https://www.opentopodata.org/datasets/srtm/).

## Deployment safely

Operational VM installation remains blocked on the guarded app-only adapter and proof of compatibility with the actual retained modules/mounts. Require exact green candidate CI, a verified backup, protected identity capture and successful isolated installation/rollback before any permitted rollout. Do not run `lab-deploy` or a generic app restart: the absolute RADIUS freeze includes its code, data, configuration and runtime lifecycle. This is a lab preview until actual VM acceptance.

CI: `cd docker-app && npm ci && node --test tests/link-planner.test.mjs`; browser test uses local synthetic fixtures with mocked SRTM response, not a live terrain service.

## Next validation checkpoints

1. Test map A/B selection and manual coordinates.
2. Test source fetch in the deployment network. Where internet is blocked, show explicit error and keep purely mathematical RF budget available.
3. Test correct SRTM path / buildings / clearance on a known benchmark and compare with survey data before relying on mounting heights.
4. Test save/reload and report download in the isolated candidate. Keep Radio and all RADIUS resources frozen; no new real RADIUS test is required or permitted by this plan.

## 0.1.1-lab.1 — Stable location navigation
The map no longer automatically fits/refocuses after a geographic click or manual edit. The current center/zoom stays fixed while positioning A and B, and **Fit A+B** is the explicit overview action. Mouse wheel zoom is anchored at the cursor; double-click zoom is supported. A separate **Go to site A/B** button in the endpoint panel jumps to typed GPS coordinates intentionally. The public OSM provider is used only for imagery; users can look up a site in their preferred geocoding/map tool and paste the coordinates. No unmanaged public reverse-geocoder or automatic requests are added.

## 0.2.0-lab.1 — Inverse tower solver and equipment reference catalogue
- **Opposite tower requirements:** Fix A building + tower + antenna mount, calculate the minimum B tower with 60% (configurable) sampled Fresnel clearance and Earth k-factor. The same works with B fixed and A solved. Buttons copy the **rounded-up** minimum to the other tower input. The formula subtracts the target building/mount heights from the total required antenna elevation. Results show `—` until valid SRTM terrain data is loaded; no fictitious terrain heights are used. A sampled DEM cannot capture trees/roofs and the indicated heights are preliminary, not construction clearance.
- **Reference models:** MikroTik LHG 5 ac / LHG XL 5 ac / LHG 5, Mimosa C5c / B5x, Ericsson MINI-LINK 6200 / 6600, Huawei RTN 320, RACOM RAy3-17 / RAy3-24. Each has a manufacturer source URL and description, but no guessed model-specific SNR sensitivity or fabricated current modulation.
- Two-end model selection and PHY/protocol overlap: 802.11a/n/ac, legacy RouterOS NV2/Nstreme where applicable, Mimosa proprietary PTP and digital microwave ACM. **a/n/ac are wireless PHY standards, not spectrum bands**; channel width in MHz and carrier GHz remain separate.
- **Modulation/PHY reference:** Wi-Fi shows peak standard short-GI PHY ceiling (per confirmed chains/width) with a maximum modulation label. Microwave can show a selected QAM's ideal uncoded symbol-rate upper bound. Supported proprietary families show only *both-model documented brochure ceilings* if present. These numbers are **not predicted end-to-end TCP throughput**, actual adaptive MCS, interoperability guarantees or rain Availability. Firmware, regulatory EIRP, noise/interference, FEC, antennas, licences and real device sensitivity curves must be checked. Mixed proprietary models are marked unverified instead of implying they interoperate.
- All manually entered TX power, receive sensitivity, gains and loss figures remain explicit and editable. Verified integrated MikroTik antenna gains can prefill the matching site when selected; connectorized/microwave antennas require manual gain.
- Data remains in the existing module-owned scenario JSON column, no migration changes. Test fixtures cover the two-direction tower inversion, realistic model selection and non-invention of actual throughput.

## 0.2.2-lab.1 — Terrain elevation profile
- After selecting valid A/B coordinates and clicking **Load SRTM90 terrain**, the existing chart explicitly shows ground elevation along the sampled path in meters above sea level, as well as LOS and Fresnel requirement.
- Summary cards show ground elevation at A and B, signed B−A ground difference, sampled minimum/maximum, terrain relief and distance to the highest sample. Hovering or focusing the chart allows inspection of sampled ground elevation, LOS and clearance at a distance.
- Uses the same 81 SRTM90 values already fetched; no automatic external calls, new database fields or changes to Radio Management/RADIUS.
- All elevations are estimates from a ~90 m DEM; obstacles (trees/buildings) and ridges between samples are not represented. Invalid/missing samples never silently become zero or a claim of a clear link.
- Preserves the current dark and light themes; no global CSS changes.

## 0.2.2-lab.2 — Elevation ribbon beside the route on the map
Once terrain is loaded, the map draws a green sampled terrain ribbon adjacent to the A–B route. This is a schematic, vertically exaggerated two-dimensional offset of SRTM90 elevations, **not** a perspective/3D survey or an exact vertical scale. The full metric graph remains below. Moving a site removes a stale ribbon until terrain is loaded again. The profile uses the same sampled terrain response and makes no extra map or terrain requests.
