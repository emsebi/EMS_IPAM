#!/usr/bin/env python3
"""Exact map trace backend upgrade, same backend/schema/permissions and rollback."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='5f3e5631e968d24c4821d421c0d2d06d7a7e33f7'
PREVIOUS='d0bc6abf597b72ca28012d0f22e941020cbbcef45d66bfc9c0c0f6d9d21a9867'
CANDIDATE='da5fb4423b55f818f014ae675582d22de7d0c7328ca4e06293d17720f28762e0'
ADDED=frozenset(('public/geo-trace.mjs',))
CHANGED=ADDED | frozenset(('module.json','backend/optical.mjs','public/map-view.mjs','public/geo-frame.mjs','public/geo-frame.html'))

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.23; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not exact map trace source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module change (including migration)')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.23.0-lab.1' and new.pop('version')=='0.24.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class GeoTraceActivation(base.Activation):
    def __init__(self,preparation):
        super().__init__(preparation,upgrade=True)
        self.source=SOURCE
        self.backend_upgrade=True

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-geotrace-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        self.browser(app,'rehearsal')
        base.require(self.snapshot(app)==self.state['data'],'Owned map trace fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-geographic-and-indoor-trace-owned-cleanup-before-rollback')

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP,'installed')
        base.require(self.verify_preserved_data(),'Installed map trace fixture or concurrent change altered baseline')
        return True

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=GeoTraceActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
