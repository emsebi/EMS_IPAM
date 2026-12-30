#!/usr/bin/env python3
"""Exact duplex Fiber upgrade using the existing backup, journal and rollback guards."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('installed_activation', Path(__file__).with_name('fiber-installed-activation.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
SOURCE = 'eca95661a6772cd6908302d8cbbd1ef0ed5e23c5'
PREVIOUS = '6e4cc25f604e06274690f4b7d1dda5aa122f836677b5456a8f7e14df620178b4'
CANDIDATE = 'c6b0e6f0d6abf0c20b48531f778042de71a8921fd9c3522c4e1624561ddc0698'
ADDED = frozenset(('migrations/015-duplex-patch-cords.sql',))
CHANGED = ADDED | frozenset(('module.json','public/visual-connections-ui.mjs','public/style.css','public/connection-entry.mjs','public/patch-cord.mjs','backend/optical.mjs','backend/optical-trace.mjs'))
# Only 015's new objects can differ. Every old table, module, ledger
# entry and protected identity remains in the strict pre/post fingerprints.
base.ADDED_TABLES = frozenset(('fiber_planner_duplex_cords','fiber_planner_duplex_lanes'))
base.ADDED_MIGRATIONS = {'015-duplex-patch-cords':'74e2966ccdfcca77a0c226a94f08baeaae047d4f30cf8d8e06c8ecd80ee45ac7'}
base.ADDED_FUNCTIONS = frozenset((b'fiber_planner_cleanup_duplex_cord()',))


def review(previous, candidate):
    before, after = base.module_inventory(previous), base.module_inventory(candidate)
    base.require(base.module_tree(previous) == PREVIOUS, 'Installed Fiber is not exact ada00fd6; no overwrite')
    base.require(base.module_tree(candidate) == CANDIDATE, 'Candidate is not the reviewed duplex/backend source')
    base.require(set(after)-set(before) == ADDED and set(before) <= set(after), 'Unexpected added or removed files')
    base.require(all(before[p][:2] == after[p][:2] for p in before), 'Existing type or permissions changed')
    changed = {p for p in after if before.get(p) != after[p]}
    base.require(changed == CHANGED, 'Unreviewed module or existing migration changed')
    old, new = (json.loads((d/'module.json').read_text()) for d in (previous, candidate))
    base.require(old.pop('version') == '0.17.0-lab.1' and new.pop('version') == '0.18.0-lab.1' and old == new, 'Manifest permissions or version changed')
    return sorted(changed)


class DuplexActivation(base.AdditiveActivation):
    def __init__(self, preparation):
        super().__init__(preparation)
        self.source = SOURCE
        self.backend_upgrade = True

    def review_upgrade(self, previous, candidate):
        return review(previous, candidate)

    def browser(self, app, phase):
        # The browser resolves only this exact live app or our owned disposable clone.
        base.command('env', 'FIBER_BROWSER_APP='+app, 'FIBER_BROWSER_PHASE='+phase,
                     'FIBER_SOURCE_SHA='+SOURCE,
                     'node', str(base.CODE/'docker-app/tests/fiber-installed-duplex-browser.mjs'), timeout=240)

    def prepare_rehearsal_records(self, app, db):
        raw = self.full_snapshot(app)
        base.stable_snapshot(raw)
        base.require(all(raw['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'New duplex tables must start empty')
        self.state['added_schema'] = self.added_schema(db)
        # Only the owned restored clone retains its fixture. Exact full snapshots
        # in the base adapter prove both restart and old-module rollback preserve
        # it. The base finally removes that owned clone, never a live service.
        self.browser(app, 'rehearsal')
        base.require(all(self.full_snapshot(app)['tables'][t]['count']>0 for t in base.ADDED_TABLES), 'Rehearsal did not retain new duplex records')
        self.state['checks'].append('restored-VM-Persian-duplex-crossed-conflict-reopen-reverse-lanes-simplex-preserved')

    def verify_rehearsal_extension(self, app, db):
        super().verify_rehearsal_extension(app, db)
        # The old backend must still read and trace each ordinary lane link.
        # This phase is read-only and allowed only on our owned restored clone.
        self.browser(app, 'rollback')
        self.state['checks'].append('old-0.17-backend-readback-and-crossed-lane-trace-compatible')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        raw = self.full_snapshot(base.APP)
        base.stable_snapshot(raw)
        base.require(set(raw['tables']) >= base.ADDED_TABLES, 'Duplex migration did not apply')
        base.require(self.added_schema(base.DB)==self.state['added_schema'], 'Installed duplex schema differs from rehearsal')
        # A browser failure is inside the journaled transition and rolls back.
        self.browser(base.APP, 'installed')
        base.require(self.verify_preserved_data(), 'Installed duplex fixture changed baseline records')
        base.require(all(self.full_snapshot(base.APP)['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'Owned duplex fixture cleanup incomplete')
        return True


def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=DuplexActivation(args.preparation)
    try:
        result=activation.prepare() if args.action=='prepare' else activation.load().apply()
    except Exception as error:
        result=error.report if isinstance(error,base.TransitionFailure) else {'status':'failed','reason':str(error) if isinstance(error,RuntimeError) else type(error).__name__}
        base.private_json(Path(args.report),result)
        print(json.dumps(result))
        return 1
    base.private_json(Path(args.report),result)
    print(json.dumps(result))
    return 0


if __name__=='__main__':
    sys.exit(main())
