#!/usr/bin/env python3
"""Exact profile-colored splitter workspace UI upgrade; unchanged backend, schema and permissions."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='0a01e076027e051ca710aa2789c879811bf34b6d'
PREVIOUS='1edb1a237e1ebca41375f50ea2c2513ed7d518657c11ac7691f674dba7ded40a'
CANDIDATE='5d7e44b6b43f22971e9c8f9d85b788adb8f56f9f4d71511829b3d06f029388e4'
ADDED=frozenset()
CHANGED=ADDED | frozenset(('module.json','public/splitters-ui.mjs','public/style.css'))

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.37; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not exact profile-colored splitter source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module change (including migration)')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.37.0-lab.1' and new.pop('version')=='0.38.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class SplitterWireActivation(base.Activation):
    def __init__(self,preparation):
        super().__init__(preparation,upgrade=True)
        self.source=SOURCE
        self.backend_upgrade=False

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-splitter-wires-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        self.browser(app,'rehearsal')
        base.require(self.snapshot(app)==self.state['data'],'Owned profile-colored splitter fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-splitter-wires-owned-cleanup-before-rollback')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP,'installed')
        base.require(self.verify_preserved_data(),'Installed profile-colored splitter fixture or concurrent change altered baseline')
        return True

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=SplitterWireActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
