## Independent cable copy and guarded deletion (0.5.1-lab.8)

Fibers → select a cable → Copy creates a cable in the same company with a required new code and name. An explicit confirmation explains that the immutable tube/core profile, manufacturer markings, fiber type, drawing color and notes are retained, but all cable/core IDs are new. No whole-route association, section assignment or connection is copied. The source revision is checked within the transaction; duplicate codes and stale source edits preserve the form and write nothing.

Delete opens a read-only reference preview with whole-route and partial-section route names. Even stale section assignments protect the cable. Confirmation is disabled when references exist or preview fails; the server checks revision and references again under a row lock at deletion. Foreign keys protect concurrent and future references. No force/cascade delete or automatic unlink is provided. An unused cable can be removed without deleting routes, points or maps; successful operations are audited with source/target identities. Reads require module + active Company scope and mutations remain admin-only. No schema or other module changes.

Targeted tests: `node --test tests/fiber-cable-lifecycle.test.mjs` and `node tests/fiber-cable-lifecycle-browser.mjs` from docker-app. They cover independent core IDs/markings, persistence, duplicate/stale/invalid copies, scope, whole/partial/stale references, a new association after preview, transaction rollback, guarded delete, retry/cancel and bilingual/narrow dialogs. PostgreSQL CI adds a competing reference writer. This advances design row U22 only for existing cable/route storage; stored optical connection endpoints, assignable Edit/physical Space, protected VM installation and full FP01–FP11 acceptance remain open. No installed version is implied by these tests.

## Cable assignments on selected route sections (0.5.0-lab.7)

Routes → select a saved route → Edit cable sections. Choose existing cables and adjacent route visits; multiple cables may occupy the same section. Visit numbers distinguish repeated points. Save/Cancel and search use real API data. Map projection lists cable codes per visible section and uses a unique cable's route color only on its assigned sections. Whole-route associations remain separately visible and cannot be silently replaced by partial ones.

Module-owned migration 005 adds independent section revisions and company-bound cable references. PUT `/api/fiber-planner/routes/:id/cable-sections` checks route/section revisions, adjacent occurrence IDs, scope and whole-route conflicts before an atomic replacement. Editing route order retains old assignment evidence but makes it stale; map projection excludes it until explicit review/save. Used routes cannot be deleted until assignments are removed. No cable/profile/core, map placement, geometry or optical graph is changed by section assignment. No live connectivity is inferred. Read uses explicit Company + module access; writes remain admin-only pending assignable Edit/physical Space implementation.

Targeted database and browser tests cover persistence, repeated visits, shared occupancy, partial failure rollback, stale writes/reorder, permissions, bilingual/dark layouts and delayed responses. PostgreSQL CI adds competing writers. Version is internal development; FP01–FP11, optical spans/splices/panels/trace, full design parity and installed VM acceptance remain open. No RADIUS or installed-service change.

## Independent image-route geometry (0.4.0-lab.6)

Select a saved route on a map, then Edit geometry. Pick an adjacent route section or click its line, add bends by clicking the image, edit percentage coordinates, move bends up/down or remove them, and explicitly Save or Cancel. Endpoints follow canonical point placements; intermediate bends belong only to that route on that map. The same route may have different image-local geometry on another map. Pan/zoom/fullscreen and shared cable/core identities remain independent.

Module-owned migration 004 stores geometry by map/route with company-bound foreign keys. Writes require admin and exact map, route and geometry revisions; concurrent/stale saves cannot overwrite a winner. Sections must reference adjacent route occurrence IDs with both points placed on the current map. At most 500 sections, 64 bends per section and 4000 bends total, each normalized to 0..1. No geographic coordinates or scale are inferred. Geometry failures keep the UI draft and roll back the transaction. Route editing never silently deletes stored bends: a changed route revision marks geometry stale, hides those bends and shows direct point projection with a warning until explicit review/replacement. Removing a placement produces a gap; deleting a map deletes only its geometry. A geometry edit does not write route order, cable association, map placement or optical data.

Reads retain module + explicit active company scope; viewer editing is denied server-side. Geometry UI ownership rejects late responses after company/map changes. The workflow adds targeted PostgreSQL tests and an actual browser flow for drawing/reordering/removing bends, failed/stale save, independent maps, reload, stale-route review, viewer isolation and bilingual/dark layouts. This is not complete route geometry across geographic maps, segment cable allocation, map hierarchy/transitions or optical connections. No VM activation in this increment.

## Remembered map view and fullscreen (0.3.1-lab.5)

Map pan/zoom now survives window resizing, map navigation and browser reload. The preference is the normalized image center and zoom relative to Fit, keyed by signed-in account + company + map in this browser's local storage. It is not shared across browsers or a server-side preference. No asset content, grants or geometry are stored there; the server must authorize and return the map before a preference is applied. New image dimensions reset to Fit. Malformed or unavailable storage falls back with a visible message; map editing still works. Fit resets the remembered view. A separate account cannot overwrite another account's preference through the map UI.

Full screen expands the actual map workspace and retains zoom/pan, marker controls and explicit Save. Enter/exit via the keyboard-accessible button preserves the view; browser denial gives feedback. Resizing/fullscreen never writes placements, map revisions or optical connections. The dedicated map browser scenario verifies persistence, two maps/accounts, resize/fullscreen, invalid/blocked storage, changed image dimensions and unchanged saved map records. Minimap, calibrated scale/north, geographic basemaps and route geometry remain open. No VM activation in this increment.

## Named image maps and shared placements (0.3.0-lab.4)

The Maps section stores a named PNG background and normalized image-local placements referencing canonical point IDs. Create or reuse a point from a map; reuse it on another map without copying its identity. Drag or use arrow keys/percent coordinates, pan/zoom/fit the image, explicitly save or reload positions. Point detail links back to every containing map. Map deletion removes only that image map and its placements, preserving shared points, other maps, routes and cables. Removing a physical point still uses guarded deletion.

PNG upload/preview is local and bounded (2 MiB, 8192 per side, 16 megapixels). The backend verifies the PNG signature, chunk bounds/CRC, header and ending; external URLs and SVG are rejected. Replacing a background with placements requires explicit confirmation, retains normalized positions and increments the map revision. No geographic coordinates, physical scale, optical continuity or geographic provider is inferred. Geographic maps, calibrated scale, route geometry, detail-map hierarchy, minimap/layers and complete visual/VM acceptance remain open. Admin writes and explicit module/company reads retain the current permission contract; assignable Edit/physical Space are still open.

Migration 003 is module-owned. Composite foreign keys enforce same-company map/point ownership. All placement batches lock the map, compare its revision and commit atomically; partial failures roll back. Test files `fiber-maps.test.mjs` and `fiber-maps-browser.mjs` cover independent maps, global rename, guarded background replacement, concurrency, storage failure, scoped access and actual UI persistence. They use synthetic raster fixtures, not a VM screenshot or real site image.

# Fiber Planner — physical documentation 0.2.0-lab.3

Tracked by [#101](https://github.com/emsebi/EMS_IPAM/issues/101) and master acceptance [#89](https://github.com/emsebi/EMS_IPAM/issues/89).

The original pure JavaScript primitives are preserved (the legacy engine import re-exports public/engine.mjs): explicit tube layout, 12-color identification with explicit repeat-group manufacturer markings, duplex example port numbering, point-to-point graph validation, atomic splice preview and bounded bidirectional trace. No third-party source copied. The accompanying test is `cd docker-app && node --test tests/fiber-planner.test.mjs`.

The optical prototype is intentionally not a database schema or a production authorization boundary. The caller must authorize/filter all graph vertices and edges; scope equality is a validation guard, not RBAC. Model endpoints use stable IDs, one internal and one external edge maximum; splitters, full type compatibility, front/rear connector metadata, cross-map placements, optical graph persistence/transactions, mapped route geometry, map editor and import/export remain unimplemented. A splice preview is pure and is not a transactional database commit. Planned connections are excluded from normal trace; graph connectivity is recorded data, not live optical testing. Layout must be immutable once referenced or migrated explicitly. Optical loss calculation and OTDR are not included. No RADIUS or existing module changes, no VM deployment.

## Usable cable-library increment

The SDK panel `#/module/fiber-planner` now lists authorized companies and their cables. Create a code/name, SM/MM, route drawing color, notes and explicit cores-per-tube profile; expand Cable > Tube > Core or jump to a global core number. 96F 8×12 and 4×24 are distinct choices, never inferred from total alone. Repeated groups require manufacturer markings, with a separate contrasting mark for black. Labels accompany physical colors. Metadata can be edited with a revision check; a stale form returns 409 instead of overwriting newer work. Company and profile are immutable in this increment, preserving deterministic core IDs across edits/reload. Connection status is explicitly **not recorded**, not assumed free/live. No optical-budget fields or fake map placeholders.

Before creating a cable, Preview profile shows the total, each tube's physical color/marking, exact global core range and count. A core-number lookup identifies its tube, local index, color and repeat marking before any database write. Confirm the displayed profile to enable Save. Changing counts, presets or either manufacturer marking clears that review immediately, even when the new profile has the same total. Creation rechecks the reviewed profile; metadata-only edits do not change the immutable profile. Preview and Cancel do not create cable records. The browser test covers equal-total 96F alternatives, 288F black contrast, invalid/custom layouts and Persian preview.

The `fiber_planner_cables` table is owned by the module's 001 migration; the 002 migration below adds point/route storage. Cable storage references the existing company ID and rejects duplicate codes within that company; different companies can reuse a code. Reading requires the module grant plus an explicit active Company/Branch/Site company grant (no inherited parent or Space-only grant). No IPAM module grant is required. All writes currently require administrator role; independently assignable module Edit and physical Space ownership remain open. Permission metadata alone does not grant writes. No shared identity is merged across companies.

The panel supports Persian/English, existing theme variables, narrow layouts, literal text rendering and response ownership when changing company. API list search returns at most 200 matches and explicitly reports truncation; refine the code/name search for larger libraries. The form supports up to 24 repeat groups; the validated API allows an explicit layout up to 10000 cores. Creation has no default manufacturer profile. Guarded cable deletion is described above. Profile migration, optical splices and patch panels remain open.

## Shared points and reusable routes

Points and Routes are working sections in the same Fiber panel. Create physical points with a company-scoped code, name, type, documented location, planned/as-built/unknown status and notes. Search by literal code/name or point type. A point has a canonical UUID: routes reference that ID, and a rename appears in every referring route. This is not yet a shared cross-module Inventory association or a map placement.

A route has its own code/name, ordered point occurrences and notes; it is not a cable. Insert a point at the start, end or after a chosen occurrence; drag rows or use keyboard-accessible up/down controls; remove an occurrence or restore the saved order/selection before saving. Deliberately repeated visits require explicit confirmation and have distinct occurrence IDs. Choose several existing cables to document their association with the whole route without copying them or changing their core profiles. Partial-route cable assignments, map selection/geometry and optical continuity remain open.

The module-owned 002 migration adds canonical points, routes, occurrence rows and cable associations. Composite foreign keys enforce company consistency even beyond API checks. Route writes are transactions; retained occurrence IDs survive reorder; stale revisions and unknown/reassigned occurrence IDs are rejected. A referenced point cannot be deleted; a route with cable associations must be explicitly unlinked first. Removing an unused route does not delete the points or cables. Successful changes use the existing audit callback. Physical Space ownership and assignable per-module Edit still remain open; reads require module + explicit active company grant and all writes require administrator role. There is no inherited company access, implicit splice at a shared point or contact with equipment.

Targeted validation is `cd docker-app && node --test --test-concurrency=1 tests/fiber-routes.test.mjs tests/fiber-cables.test.mjs tests/fiber-planner.test.mjs`. The dedicated workflow also runs `node tests/fiber-routes-browser.mjs` against its isolated embedded server. Database cases cover shared rename, stable IDs on reorder, cross-company references, stale writes, a storage interruption after a partial rewrite, deletion guards and concurrent PostgreSQL writers. Browser cases cover actual creation/filtering, insert/drag/keyboard order, two cable references, undo, conflict feedback, Persian/English, narrow/dark layout and delayed-response scope isolation. Screenshots remain CI evidence until the same version is safely installed.

Validation: `cd docker-app && node --test tests/fiber-cables.test.mjs tests/fiber-planner.test.mjs`. The dedicated Fiber workflow repeats persistence/authorization/conflicts on a disposable PostgreSQL 16 service and runs real Chromium against the isolated embedded PostgreSQL server. It does not access the VM or equipment. Exact candidate CI and browser artifacts are recorded in #102/#101/#89, separately from VM/user acceptance. Local Chromium has no usable binary in this environment.

No deployment of this candidate. Runner `ems-ipam-lab` access and HTTP 200 on the existing app at `10.1.1.5:8888` are confirmed by read-only run [48662459554](https://github.com/emsebi/EMS_IPAM/actions/runs/48662459554). The observed image tag is not proof of a uniform deployed source SHA. Activation in that same app still requires a guarded module rollout, installed startup compatibility with frozen modules, backup/identity, rollback and health evidence. No old preview/lab-deploy/updater or new real RADIUS test. The [37-row design matrix](https://github.com/emsebi/EMS_IPAM/issues/101#issuecomment-7608326413) links all three references and records remaining controls and tests; current screenshots come from CI, not the VM. Next: image maps/placements using these canonical points and route geometry, optical connections/trace, module Edit/Space scope, then protected VM installation and practical acceptance. FP01–FP11 remain partial/open; this is internal development, not the completed Fiber Planner.

### Direct-core drop profiles (0.19 lab candidate)

Select **Direct cores (no tube)** explicitly in the cable editor; 2, 4 and 8-core
profiles allow the installer to select the actual color per numbered core.
Selecting a small tubed preset still creates a true tube profile. The API stores
`construction: "direct"`, an empty `tubes` array, `total` and an explicit
`coreColors` array (up to 12 individually distinguishable cores in this slice).
No tube identifier or color is assigned. The same cable ID and absolute core
number drive graphical, text, paste and trace records. Color order is not polarity.

Acceptance: Persian form creation of a four-core drop with a non-default color
order, route between ODC and building, simplex panel at one end and duplex panel
at the other, four independently numbered rear terminations at each location
with one atomic Save per location, reopen, independent traces in both directions,
remove a single termination and prove only that path stops, then restore it
explicitly. Existing tubed and patch-cord profiles retain their representation.

Deployment note: no SQL migration is required. 0.18 does not understand direct
profiles. An installer must verify rollback on a restored clone and must not
silently downgrade or transform a real direct-core record created after activation.
A later rollback must preserve the newer records and use a compatible recovery
build; do not remove or invent tubes to make an older build accept them.
