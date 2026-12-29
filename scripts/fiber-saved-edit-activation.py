#!/usr/bin/env python3
"""Exact backend-compatible Fiber saved-edit upgrade using the existing backup, journal and rollback guards."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec = importlib.util.spec_from_file_location('installed_activation', Path(__file__).with_name('fiber-installed-activation.py'))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
SOURCE = 'ada00fd6ebca38e7b0d9a82769d20febee39827d'
PREVIOUS = '49b26e5132d6afbbb501fc0cd9309fb2c8dd95dc7a84dac2fef9831e687f58de'
CANDIDATE = '6e4cc25f604e06274690f4b7d1dda5aa122f836677b5456a8f7e14df620178b4'
CHANGED = frozenset(('module.json','public/visual-connections-ui.mjs','public/connection-entry.mjs','public/connection-replacement.mjs','backend/optical.mjs'))
ADDED = frozenset(('public/connection-replacement.mjs',))


def review(previous, candidate):
    before, after = base.module_inventory(previous), base.module_inventory(candidate)
    base.require(base.module_tree(previous) == PREVIOUS, 'Installed Fiber is not exact 4c999e8; no overwrite')
    base.require(base.module_tree(candidate) == CANDIDATE, 'Candidate is not the reviewed saved-edit backend source')
    base.require(set(after)-set(before) == ADDED and set(before) <= set(after), 'Unexpected added or removed files')
    base.require(all(before[p][:2] == after[p][:2] for p in before), 'Existing type or permissions changed')
    changed = {p for p in after if before.get(p) != after[p]}
    base.require(changed == CHANGED, 'Unreviewed backend, migrations or assets changed')
    old, new = (json.loads((d/'module.json').read_text()) for d in (previous, candidate))
    base.require(old.pop('version') == '0.16.0-lab.1' and new.pop('version') == '0.17.0-lab.1' and old == new, 'Manifest permissions or version changed')
    return sorted(changed)


class SavedEditActivation(base.Activation):
    def __init__(self, preparation):
        super().__init__(preparation, upgrade=True)
        self.source = SOURCE
        self.backend_upgrade = True

    def review_upgrade(self, previous, candidate):
        return review(previous, candidate)

    def browser(self, app, phase):
        # The browser resolves only this exact live app or our owned disposable clone.
        base.command('env', 'FIBER_BROWSER_APP='+app, 'FIBER_BROWSER_PHASE='+phase,
                     'FIBER_SOURCE_SHA='+SOURCE,
                     'node', str(base.CODE/'docker-app/tests/fiber-installed-saved-edit-browser.mjs'), timeout=240)

    def prepare_rehearsal_records(self, app, db):
        self.browser(app, 'rehearsal')
        base.require(self.snapshot(app) != self.state['data'], 'Owned clone fixture was not retained for restart and rollback')
        self.state['checks'].append('restored-VM-Persian-saved-edits-retained-for-restart-and-rollback')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP, 'installed')
        base.require(self.verify_preserved_data(), 'Installed saved-edit fixture changed baseline records')
        return True


def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=SavedEditActivation(args.preparation)
    try:
        result=activation.prepare() if args.action=='prepare' else activation.load().apply()
    except Exception as error:
        result=error.report if isinstance(error,base.TransitionFailure) else {'status':'failed','reason':str(error) if isinstance(error,RuntimeError) else type(error).__name__}
        base.private_json(Path(args.report),result)
        print(json.dumps(result))
        return 1
    if 'changed_ui_files' in result:
        result['changed_module_files'] = result.pop('changed_ui_files')
    base.private_json(Path(args.report),result)
    print(json.dumps(result))
    return 0


if __name__=='__main__':
    sys.exit(main())
