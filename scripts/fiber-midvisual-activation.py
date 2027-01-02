#!/usr/bin/env python3
"""Exact graphical intermediate splice workspace UI upgrade; unchanged backend, schema and permissions."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='8babdb191fffac6b6471343dca1cce7b25a73123'
PREVIOUS='d30f63b8f8e97b291edb0793692df94a9da8f7292422b392bf0e62432d13aa47'
CANDIDATE='97a5a18a4637893e991d9aeaf7e26ad59b542af9a774ff4e3aa792e3520ac5e9'
ADDED=frozenset()
CHANGED=ADDED | frozenset(('module.json','public/visual-connections-ui.mjs','public/style.css'))

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.31; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not exact graphical intermediate splice source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module change (including migration)')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.31.0-lab.1' and new.pop('version')=='0.32.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class MidvisualActivation(base.Activation):
    def __init__(self,preparation):
        super().__init__(preparation,upgrade=True)
        self.source=SOURCE
        self.backend_upgrade=False

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-midvisual-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        self.browser(app,'rehearsal')
        base.require(self.snapshot(app)==self.state['data'],'Owned graphical intermediate splice fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-midvisual-owned-cleanup-before-rollback')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP,'installed')
        base.require(self.verify_preserved_data(),'Installed graphical intermediate splice fixture or concurrent change altered baseline')
        return True

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=MidvisualActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
