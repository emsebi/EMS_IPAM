#!/usr/bin/env python3
"""Exact saved patch edit backend upgrade, same backend/schema/permissions and rollback."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='9b3e22aa684df94744dbca0487557cdd4b3d9867'
PREVIOUS='01969704c1a490c94f18aa75335816119eca9fa0545a82150c9cc68abb9e9b47'
CANDIDATE='4e76d3667128ad273f9a7d6a3354023dcf0a738a51b24b90639e2dd169ee121e'
CHANGED=frozenset(('module.json','backend/optical.mjs','public/connection-entry.mjs','public/connection-replacement.mjs','public/patch-cord.mjs','public/visual-connections-ui.mjs'))

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.20; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not exact saved patch edit source')
    base.require(before.keys()==after.keys(),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before[p]!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module change (including migration)')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.20.0-lab.2' and new.pop('version')=='0.21.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class PatchEditActivation(base.Activation):
    def __init__(self,preparation):
        super().__init__(preparation,upgrade=True)
        self.source=SOURCE
        self.backend_upgrade=True

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-patch-edit-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        self.browser(app,'rehearsal')
        base.require(self.snapshot(app)==self.state['data'],'Owned patch edit fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-saved-patch-edit-and-atomic-conflict-owned-cleanup-before-rollback')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP,'installed')
        base.require(self.verify_preserved_data(),'Installed patch edit fixture or concurrent change altered baseline')
        return True

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=PatchEditActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
