#!/usr/bin/env python3
"""Exact cassette/batch Fiber upgrade using the existing backup, journal and rollback guards."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('installed_activation', Path(__file__).with_name('fiber-installed-activation.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
SOURCE = 'b7046de179dba69c1450db207175da4cf8fb489e'
PREVIOUS = 'e8c11f1c5ab58e02aaa3eed95dde3fbf64b4bf75883600d4c254fad692bc48d0'
CANDIDATE = 'e642630e97ee4a85fa8ba6af8b4da30ce7adf483f287f29f925f78fabee2c7c1'
ADDED = frozenset(('backend/cassettes.mjs','public/cassettes-ui.mjs','migrations/014-splice-cassettes.sql'))
CHANGED = ADDED | frozenset(('module.json','public/visual-connections-ui.mjs','public/style.css','backend/optical.mjs','backend/optical-trace.mjs'))
# Only 014's new objects can differ. Keep every old table, module, ledger
# entry and protected identity in the existing strict pre/post fingerprints.
base.ADDED_TABLES = frozenset(('fiber_planner_cassettes','fiber_planner_splice_positions'))
base.ADDED_MIGRATIONS = {'014-splice-cassettes':'e39f1340536d20be02b46ec735b67afd5a5e41ea8efb18f928f80a1c7e236211'}
base.ADDED_FUNCTIONS = frozenset((b'fiber_planner_check_splice_position()',))


def review(previous, candidate):
    before, after = base.module_inventory(previous), base.module_inventory(candidate)
    base.require(base.module_tree(previous) == PREVIOUS, 'Installed Fiber is not exact 1f405e2; no overwrite')
    base.require(base.module_tree(candidate) == CANDIDATE, 'Candidate is not the reviewed batch/backend source')
    base.require(set(after)-set(before) == ADDED and set(before) <= set(after), 'Unexpected added or removed files')
    base.require(all(before[p][:2] == after[p][:2] for p in before), 'Existing type or permissions changed')
    changed = {p for p in after if before.get(p) != after[p]}
    base.require(changed == CHANGED, 'Unreviewed module or existing migration changed')
    old, new = (json.loads((d/'module.json').read_text()) for d in (previous, candidate))
    base.require(old.pop('version') == '0.13.1-lab.1' and new.pop('version') == '0.15.0-lab.1' and old == new, 'Manifest permissions or version changed')
    return sorted(changed)


class BatchActivation(base.AdditiveActivation):
    def __init__(self, preparation):
        super().__init__(preparation)
        self.source = SOURCE

    def review_upgrade(self, previous, candidate):
        return review(previous, candidate)

    def browser(self, app, phase):
        # The browser resolves only this exact live app or our owned disposable clone.
        base.command('env', 'FIBER_BROWSER_APP='+app, 'FIBER_BROWSER_PHASE='+phase,
                     'FIBER_SOURCE_SHA='+SOURCE,
                     'node', str(base.CODE/'docker-app/tests/fiber-installed-batch-browser.mjs'), timeout=240)

    def prepare_rehearsal_records(self, app, db):
        raw = self.full_snapshot(app)
        base.stable_snapshot(raw)
        base.require(all(raw['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'New cassette tables must start empty')
        self.state['added_schema'] = self.added_schema(db)
        # Only the owned restored clone retains its fixture. Exact full snapshots
        # in the base adapter prove both restart and old-module rollback preserve
        # it. The base finally removes that owned clone, never a live service.
        self.browser(app, 'rehearsal')
        base.require(all(self.full_snapshot(app)['tables'][t]['count']>0 for t in base.ADDED_TABLES), 'Rehearsal did not retain new cassette records')
        self.state['checks'].append('restored-VM-Persian-independent-cables-atomic-batch-cassette-reopen-trace-gap')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        raw = self.full_snapshot(base.APP)
        base.stable_snapshot(raw)
        base.require(set(raw['tables']) >= base.ADDED_TABLES, 'Cassette migration did not apply')
        base.require(self.added_schema(base.DB)==self.state['added_schema'], 'Installed cassette schema differs from rehearsal')
        # A browser failure is inside the journaled transition and rolls back.
        self.browser(base.APP, 'installed')
        base.require(self.verify_preserved_data(), 'Installed batch fixture changed baseline records')
        base.require(all(self.full_snapshot(base.APP)['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'Owned cassette fixture cleanup incomplete')
        return True


def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=BatchActivation(args.preparation)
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
