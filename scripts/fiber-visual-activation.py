#!/usr/bin/env python3
"""Exact UI-only Fiber upgrade using the existing backup, journal and rollback guards."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('installed_activation', Path(__file__).with_name('fiber-installed-activation.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
SOURCE = '7f3da36e960adc0eba117c543fd00efc63a2b766'
PREVIOUS = '62bf44da27b1fa7d864c8287eb1c3e7638313831a604c7e8cebbf12c062a36d8'
CANDIDATE = '5db7ba8331fb77bc34ccc743d13c5fa9763f9ef6bf3a8b13a0bf97fecabd474e'
CHANGED = frozenset(('module.json','public/geographic-ui.mjs','public/maps-ui.mjs','public/optical-ui.mjs','public/plant-ui.mjs','public/style.css','public/visual-connections-ui.mjs'))
ADDED = frozenset(('public/visual-connections-ui.mjs',))


def review(previous, candidate):
    before, after = base.module_inventory(previous), base.module_inventory(candidate)
    base.require(base.module_tree(previous) == PREVIOUS, 'Installed Fiber is not exact 031ce68; no overwrite')
    base.require(base.module_tree(candidate) == CANDIDATE, 'Candidate is not the reviewed visual UI source')
    base.require(set(after)-set(before) == ADDED and set(before) <= set(after), 'Unexpected added or removed files')
    base.require(all(before[p][:2] == after[p][:2] for p in before), 'Existing type or permissions changed')
    changed = {p for p in after if before.get(p) != after[p]}
    base.require(changed == CHANGED, 'Backend, migrations or unreviewed assets changed')
    old, new = (json.loads((d/'module.json').read_text()) for d in (previous, candidate))
    base.require(old.pop('version') == '0.12.0-lab.26' and new.pop('version') == '0.13.0-lab.1' and old == new, 'Manifest permissions or version changed')
    return sorted(changed)


class VisualActivation(base.Activation):
    def __init__(self, preparation):
        super().__init__(preparation, upgrade=True)
        self.source = SOURCE

    def review_upgrade(self, previous, candidate):
        return review(previous, candidate)

    def browser(self, app, phase):
        # The browser resolves only this exact live app or our owned disposable clone.
        base.command('env', 'FIBER_BROWSER_APP='+app, 'FIBER_BROWSER_PHASE='+phase,
                     'FIBER_SOURCE_SHA='+SOURCE,
                     'node', str(base.CODE/'docker-app/tests/fiber-installed-visual-browser.mjs'), timeout=240)

    def prepare_rehearsal_records(self, app, db):
        self.browser(app, 'rehearsal')
        base.require(self.snapshot(app) == self.state['data'], 'Disposable UI fixture did not restore all records')
        self.state['checks'].append('restored-VM-Persian-visual-save-reopen-trace-gap-and-owned-fixture-cleanup')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP, 'installed')
        base.require(self.verify_preserved_data(), 'Installed visual UI fixture changed baseline records')
        return True


def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=VisualActivation(args.preparation)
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
