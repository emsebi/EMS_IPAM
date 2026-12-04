# Fiber Planner — isolated core prototype

Tracked by [#101](https://github.com/emsebi/EMS_IPAM/issues/101) and master acceptance [#89](https://github.com/emsebi/EMS_IPAM/issues/89).

This folder is not registered as an SDK module yet. It contains pure JavaScript primitives only: explicit tube layout, 12-color identification with explicit repeat-group manufacturer markings, duplex example port numbering, point-to-point graph validation, atomic splice preview and bounded bidirectional trace. No third-party source copied. The accompanying test is `cd docker-app && node --test tests/fiber-planner.test.mjs`.

The prototype is intentionally not a database schema or a production authorization boundary. The caller must authorize/filter all vertices and edges; scope equality is a validation guard, not RBAC. Model endpoints use stable IDs, one internal and one external edge maximum; splitters, full type compatibility, front/rear connector metadata, cross-map asset references, lifecycle/audit, database transactions/concurrency, actual route segments, graphical editor, maps, and import/export remain unimplemented. A splice preview is pure and is not a transactional database commit. Planned connections are excluded from normal trace; graph connectivity is recorded data, not live optical testing. Layout must be immutable once referenced or migrated explicitly. Optical loss calculation and OTDR are not included. No RADIUS or existing module changes, no VM deployment.

Acceptance contract and research links are in #101. Continue with SDK integration, scoped persistence, maps/route editor, detailed endpoint/closure/ODF model, splitters and full trace UI, then test and protected VM acceptance according to #89. Status PARTIAL (isolated core only), not ready-for-test on VM.
