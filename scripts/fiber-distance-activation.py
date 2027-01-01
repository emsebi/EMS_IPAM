#!/usr/bin/env python3
"""Exact cable distance Fiber upgrade using the existing backup, journal and rollback guards."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('installed_activation', Path(__file__).with_name('fiber-installed-activation.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
SOURCE = 'd8038cd8e99afdf5d26d4e3cc57bea6896fbb9e4'
PREVIOUS = '804d3a643edc6723122472f532718941e7c76a773b110eb19b2608a8447ae76a'
CANDIDATE = 'd0bc6abf597b72ca28012d0f22e941020cbbcef45d66bfc9c0c0f6d9d21a9867'
ADDED = frozenset(('migrations/016-cable-span-distances.sql','backend/distances.mjs','public/trace-distance.mjs','public/distance-ui.mjs'))
CHANGED = ADDED | frozenset(('module.json','backend/index.mjs','backend/optical.mjs','backend/plant.mjs','public/plant-ui.mjs','public/optical-ui.mjs','public/visual-connections-ui.mjs'))
base.ADDED_TABLES = frozenset(('fiber_planner_cable_span_distances',))
base.ADDED_MIGRATIONS = {'016-cable-span-distances':'d08f3e170b7cb5acbfa5a960a451dcf080dd3988139c7b8e65c0c52eed252624'}
base.ADDED_FUNCTIONS = frozenset()



def review(previous, candidate):
    before, after = base.module_inventory(previous), base.module_inventory(candidate)
    base.require(base.module_tree(previous) == PREVIOUS, 'Installed Fiber is not exact 0.22.0-lab.1; no overwrite')
    base.require(base.module_tree(candidate) == CANDIDATE, 'Candidate is not the reviewed span distance source')
    base.require(set(after)-set(before) == ADDED and set(before) <= set(after), 'Unexpected added or removed files')
    base.require(all(before[p][:2] == after[p][:2] for p in before), 'Existing type or permissions changed')
    changed = {p for p in after if before.get(p) != after[p]}
    base.require(changed == CHANGED, 'Unreviewed module or existing migration changed')
    old, new = (json.loads((d/'module.json').read_text()) for d in (previous, candidate))
    base.require(old.pop('version') == '0.22.0-lab.1' and new.pop('version') == '0.23.0-lab.1' and old == new, 'Manifest permissions or version changed')
    return sorted(changed)


class DistanceActivation(base.AdditiveActivation):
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
                     'node', str(base.CODE/'docker-app/tests/fiber-installed-distance-browser.mjs'), timeout=240)

    def prepare_rehearsal_records(self, app, db):
        raw = self.full_snapshot(app)
        base.stable_snapshot(raw)
        base.require(all(raw['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'New distance table must start empty')
        self.state['added_schema'] = self.added_schema(db)
        # Only the owned restored clone retains its fixture. Exact full snapshots
        # in the base adapter prove both restart and old-module rollback preserve
        # it. The base finally removes that owned clone, never a live service.
        self.browser(app, 'rehearsal')
        base.require(all(self.full_snapshot(app)['tables'][t]['count']>0 for t in base.ADDED_TABLES), 'Rehearsal did not retain new distance records')
        self.state['checks'].append('restored-VM-Persian-span-slack-OTDR-missing-length-retained')

    def verify_rehearsal_extension(self, app, db):
        super().verify_rehearsal_extension(app, db)
        # Existing module bytes, old rows, and retained new records are checked by the base.


    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        raw = self.full_snapshot(base.APP)
        base.stable_snapshot(raw)
        base.require(set(raw['tables']) >= base.ADDED_TABLES, 'Distance migration did not apply')
        base.require(self.added_schema(base.DB)==self.state['added_schema'], 'Installed distance schema differs from rehearsal')
        # A browser failure is inside the journaled transition and rolls back.
        self.browser(base.APP, 'installed')
        base.require(self.verify_preserved_data(), 'Installed distance fixture changed baseline records')
        base.require(all(self.full_snapshot(base.APP)['tables'][t]['count']==0 for t in base.ADDED_TABLES), 'Owned distance fixture cleanup incomplete')
        return True


def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=DistanceActivation(args.preparation)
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
