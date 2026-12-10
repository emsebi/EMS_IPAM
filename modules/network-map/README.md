# Smart Network Map — 0.2.0-lab.13

## Selected-port cable and MAC evidence

Selecting a collected port now highlights its exact saved cables and shows each peer/remote port, recorded or observed origin, saved state and timestamp. Open a cable to inspect the existing endpoint and bundle/member details. The port panel also lists only that device/interface's saved MAC rows, retaining VLAN-specific duplicates, and offers the authorized saved MAC path action. Missing data is not presented as an empty physical port; old collection time remains visible. MAC rows on a logical Port-Channel/bond are not attributed to physical members, and member cables are not invented on the logical port. Collection parsers and UI share the unchanged port-name normalization.

The bilingual read-only flow clears prior highlights and MAC paths on port selection, resets the selected port on keyboard device changes, escapes stored labels and fits narrow screens. It uses existing authorized Company topology and trace reads only; Space-only users still have no switch evidence. No schema, permission, live collection or connection change. General View/Edit, Space-filtered physical topology and VM acceptance remain open.

## Space-only inventory lookup

Users with the Network Map module and only explicit Address Space grants can now look up saved IPv4 inventory in those active spaces without an IPAM grant. The module lists only minimal Company/branch labels and assigned Space/CIDR/domain choices. An optional Space filter narrows the lookup; equal IP/MAC records in different authorized spaces remain distinct. The bilingual UI labels this as limited inventory access, hides topology statistics and map controls, and discards results after input/filter changes or late responses.

Every request rechecks module and active Company/Space grants. The Space-only state response contains no saved topology, root, layout/background or job; lookup never reads Company switch evidence. MAC registry, MAC trace, impact, archives, settings and all writes/probes remain denied. An unassigned Space filter returns no records, without confirming whether it exists. Revocation/archiving takes effect on the next request. Full Company readers and administrators retain their existing behavior. No Core/auth/schema/RADIUS changes.

This completes a restricted inventory lookup, not a Space-filtered physical topology or general per-module View/Edit. Device-to-Space ownership must be explicit before sharing switch paths; equal IP or MAC is not proof of that ownership.

## IPv4 results carry their routing scope

Saved IPv4 results include Company/branch name and ID, Space name/ID/CIDR and routing-domain name/ID from the authorized API query. The bilingual map renders that context even for a Network-Map-only user whose IPAM bootstrap is empty. Duplicate names and IPs remain separate records; equal MACs do not collapse two inventory identities or select a VRF. Multiple records are labeled ambiguous while shared MAC forwarding evidence is shown once. Missing legacy metadata is unknown rather than an invented Default domain. Saved Company/Space/domain and endpoint labels are isolated from automatic UI translation, so names such as `Test Company` or `Default` remain verbatim in Persian and English.

This is saved inventory context, not a live ARP binding or a verified VRF-specific forwarding path. Host edit time and switch collection time remain separate. Existing Company/module guards and archived-data exclusions apply; no schema, permission, collector or RADIUS change.


## Read saved maps within assigned Companies / branches

Administrators can grant the Network Map module and explicit Companies/branches through the existing panel user editor. Non-admin roles (`viewer`, `branch`, `helpdesk`, `support`) then see saved topology, manual/discovered device and cable details, saved layout, impact estimates and IP/MAC paths for those Companies only. The module has its own minimal Company selector; an IPAM module grant is not required or implicitly added. Parent-company grants do not include branches. A Space-only grant opens the restricted inventory lookup above and never reveals the whole Company map.

Every API read checks both grants. Settings/credential metadata, archives/downloads, collection/reachability, cancellation and all mutations remain administrator-only. Read-only UI omits these controls, shows a clear notice and prevents local layout dragging; detail, highlight, search, zoom and demo remain usable. Revoked grants are enforced on the next request. No core authorization, schema, RADIUS grant or runtime is changed. This is a scoped viewer increment, not a general per-module editor-role framework or a filtered Space-level map. Those acceptances and VM installation remain open.


## Review saved serial changes

Associating a manual device now records the displayed saved serial on explicit Save/confirmation. A changed, unavailable or unreviewed serial suspends cable comparison while retaining device IDs, both cable records, layouts and archives. The detail/editor show the previous reviewed serial beside the current saved value. For an existing association, an unchecked review checkbox requires explicit selection and confirmation to adopt the current serial; unrelated edits preserve the old review. If discovery changes between preview and Save, the API rejects the stale review with 409 and the editor offers Reload. Clearing the association removes its serial review.

Legacy associations remain stored but require serial review before cable comparison resumes. If no meaningful serial was collected, the association remains documented and comparison stays unavailable. Equal IP/name never substitutes for serial evidence. An unchanged reported serial still cannot prove physical hardware identity (duplicate serials, cached observations or misreporting are possible); this is saved-evidence comparison, not live verification. No collection or device connection is triggered by review. Snapshot fields use the existing topology JSON; no schema migration.

Manual device editing now offers an explicit association with one collected device ID in the selected Company. Preview shows the saved name/address/ID, collection time and stale status; only Save plus confirmation writes it. Clearing the selection explicitly removes it. Reopening either device exposes the saved association. Missing collected identities retain their reference and suspend comparison; equal IP/name and uncollected peer placeholders never establish it. One collected ID can have at most one manual association. Older clients that omit the new field preserve it; stale revisions and unauthorized/cross-company targets are rejected.

This association is used only to compare documented cable endpoints with saved discovery (including known differing peer ports). Both device/cable records, positions and provenance remain separate; association does not consolidate the drawing, assert physical identity after device replacement, or add forwarding/MAC evidence. IDs refer to the current company's saved device records, not verified hardware serial identities. Unlinking preserves the manual cables, discovery, settings and archives. No device connection or collection runs from this flow.

## Review differing cable records

When a documented cable shares a device/port with a different recorded peer, **Review differing cable records** opens the retained manual records and their saved comparisons. Exact pairs, missing endpoints and different peer/port records remain distinct. The list includes both endpoint names/ports and discovery source/date; old observations remain labeled old. Highlight these records selects the visible cables without querying devices or writing data. Use the existing Edit/Delete actions only after reviewing the records.

Comparison uses stable device IDs and normalized port names, never an IP/name match or inferred bundle-member pairing. An unknown remote port alone cannot establish a mismatch. Matching saved discovery is not new verification; differing records are not proof of a live wiring fault. No records are auto-merged/deleted and no observation time, cable state, layout or revision is changed. Scoped readers can inspect this evidence; editing remains administrator-only. General per-module View/Edit and filtered Space-map acceptance remain open.

## Manual cable endpoint selection

Opening a new cable from any selected device chooses a different target by default, including when the selected device is the second map node. Changing an endpoint clears only that endpoint's port and refreshes its suggestions; the other endpoint, its port and the label are preserved. Re-selecting the same device does not erase typed input. A temporary self-link is invalid in the form and cannot submit; this still allows swapping the two devices before entering their new ports. Opening an existing cable keeps both saved endpoints and ports. Cancelling a draft does not write or collect.

Manual device details retain the documented port catalogue and location/rack from the preceding increment. Clicking an unconnected documented port opens a cable draft with that device/port selected. Suggestions combine documented, saved discovered and recorded-cable port names; they do not prove a port exists or is live. Browser coverage verifies this path, distinct endpoints, stale-port clearing, saved edit/reload and cancellation against a disposable database. See #93/#89 for exact SHA/CI and separate VM acceptance; no deployment or real-device operation is performed by this change.

MAC observations now explicitly distinguish an unset root, a root absent from the saved map, no saved path from the root, and an observation on the root itself (zero inter-switch links). A missing saved path does not claim a live outage or discard the port/source/time evidence. These labels apply equally to direct MAC searches and MAC candidates selected from IPv4 results. Collection remains manual.

The search form now offers MAC or IPv4 lookup. IPv4 results show every saved inventory candidate, its address space and inventory edit time, and explicitly mark the binding uncertain/unobserved. Selecting a MAC opens its saved switch/port/VLAN evidence with separate observation source/time and stale status. Searching, choosing a candidate and clearing results perform no collection. The original MAC lookup and registration remain available.

## Saved IPv4 trace API

Company-scoped `GET /api/network-map/trace-ip?companyId=…&ip=192.0.2.50` reuses active IPAM host records and saved MAC forwarding tables. Optional API `spaceId` disambiguates overlapping address spaces inside the selected Company; records from other Companies and archived hosts/spaces are excluded. The existing MAC trace API remains compatible.

The result contains bounded inventory `records` (up to 100) and `matches` with a MAC trace for each distinct valid MAC. `recordUpdatedAt` describes an inventory edit, **not** a network observation; inventory `observedAt` is null. Switch observations retain their own source/time/staleness. Resolution is `not-found`, `missing-mac`, `ambiguous` or `inventory-match`; overall confidence remains `uncertain` because no observed ARP binding is available. Missing switch observation times are stale. This endpoint never performs ARP, SSH, ping, discovery or automatic MAC refresh. IPv6 lookup is not included in this increment.

This increment adds an isolated, administrator-only **manual read-only discovery** flow. It does not push configuration and does not poll automatically.

- The administrator saves an SSH read account, explicit device list and/or bounded IPv4 ranges. The password is AES-256-GCM encrypted with a file key outside PostgreSQL and is never returned by the API.
- **Create Map** is the only full discovery trigger. It runs allowlisted Cisco or MikroTik read commands, including bounded, validated one-shot bond monitors; no arbitrary CLI endpoint exists.
- The first SSH host key is remembered per company/address/port. A changed key blocks collection.
- LLDP/CDP/MikroTik neighbors produce port-to-port links. Device status distinguishes unreachable, login failure, changed host key and incomplete reads.
- Saved node data includes ports, VLAN/trunk evidence, selected capabilities and MAC forwarding observations. MAC trace includes source and collection time and marks uncertainty/staleness.
- Map positions and an optional background image are stored independently of topology data. Impact analysis is a physical-topology estimate and explicitly does not claim STP/LAG/routing certainty.
- Each successful manual run stores one readable JSON snapshot; only the latest 20 are retained. Configuration text is optional and credential-bearing lines are removed before it reaches the archive.
- Module tables and files are separate from IPAM and RADIUS. Registering a MAC here never enables MAB and never changes access policy.

Validation includes offline parser fixtures and a PGlite-backed API scan with an injected collector. Version 0.2.0-lab.3 passed full CI and was deployed to the dedicated lab VM; see the [release evidence](../../docs/releases/network-map-0.2.0-lab.3.md). Live Cisco/MikroTik compatibility remains unverified and requires an explicit device scope.

CI also runs the module migration, encrypted settings, explicit manual scan, snapshot archive and restart persistence against an isolated PostgreSQL 16 service. This validates the production database driver and SQL types without contacting network equipment. These checks and the full Docker Compose gate passed for the released SHA; the deployment separately verified installed module readiness and data preservation.

The full Compose gate adds isolated synthetic Cisco-like and RouterOS-like SSH services on the temporary project network. It verifies that the production app image loads the module, stores a read-only account without starting discovery, runs only after the explicit Create Map request, records port/VLAN/MAC and LLDP/CDP evidence, removes configuration secrets from the readable snapshot and preserves settings, topology and files after an app-container restart. The fixtures have no host port and never contact a real device.

## RouterOS bonding evidence

An explicitly requested collection reads `/interface bonding print detail without-paging`, then at most 32 `/interface bonding monitor [find where name="..."] once` commands on the same SSH session. Selectors accept only bounded literal ASCII names; CLI metacharacters, unsupported commands, incomplete monitors and excess bonds stay unverified. No automatic polling, additional session, configuration write or new scan trigger is added. RouterOS 6 keeps the existing `export hide-sensitive` behavior; RouterOS 7 keeps `export` with the existing archive redaction.

Each bond retains its own mode and active/inactive member list. An inactive port can be down **or a backup**, so the panel does not invent its cause. Carrier alone never certifies aggregate forwarding; a known aggregate without bonding read access remains unknown and is not a MAC Finder access-port candidate. Saved evidence still expires, and link reads do not renew timestamps or change stored data. The labels follow [MikroTik's Bonding documentation](https://help.mikrotik.com/docs/spaces/ROS/pages/8323193/Bonding); synthetic 6/7 session, browser, database and Docker checks do not constitute real hardware or PNETLab acceptance. Require an explicitly authorized scope before any real collection.

## Manual cable records

The map toolbar provides administrator-only create, edit and delete for a cable between **existing map devices**. Choose both devices and ports, optionally add a label. A manual record has a stable UUID, source `manual`, state `unknown` and no observation time. It does not contact devices, change discovery settings or update collection time. It is drawn as unverified and excluded from MAC forwarding paths, access-port classification and redundancy estimates until separate discovery evidence exists.

Records belong to the selected Company, are limited to 1,000 per map, and use the existing topology JSON storage without a schema change. Endpoint/field validation and normalized, direction-independent port-pair duplicate checks apply. Every create/update/delete submits the current manual revision; concurrent stale edits receive HTTP 409. The dialog preserves the failed edit and offers Reload saved links before retrying. Mutation authorization remains administrator-only; scoped readers can view saved data. General per-module View/Edit and filtered Space-map acceptance are still open.

Refresh preserves manual IDs and labels. When an endpoint is absent, its record stays in the list and reappears on the canvas when the endpoint returns. When discovery independently reports the same normalized cable, one discovered cable is displayed with a separate manual-record association; editing/deleting the manual record does not overwrite that discovery evidence. Deleting the current map clears its active manual records and advances the revision, while settings, host keys, MAC registry and archived snapshots remain unchanged. Saved snapshots retain the manual records present at collection time. Manual devices can be created without an IP or credentials; explicit saved-device association is available for comparison; graph consolidation and actual physical identity verification remain pending; saved serial replacement now suspends comparison until explicit review.

Validation covers embedded and native PostgreSQL CRUD, company isolation, authorization, conflicting revisions, reconciliation, retained data, synthetic refresh/snapshot behavior, and browser create/edit/reload/delete with escaped labels and narrow-screen layout. It is synthetic CI evidence, not installed VM or real-network acceptance. See PR #93 and Issue #89 for exact source, CI, deployment and acceptance evidence.
