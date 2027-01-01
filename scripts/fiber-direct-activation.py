#!/usr/bin/env python3
"""Exact direct-core module upgrade; no migration or protected service change.

The direct profile is not understood by 0.18. The owned acceptance fixture
must be removed before the rehearsal rollback. Never erase real new profiles
to roll back; a post-activation downgrade would need a compatible reader.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='765d7f48da53e64decf60a1eef56092a1d9e6db3'
PREVIOUS='c6b0e6f0d6abf0c20b48531f778042de71a8921fd9c3522c4e1624561ddc0698'
CANDIDATE='0a16887fa6557669993a67838170afac09854ff72df29a466ab975fbc59fce65'
CHANGED=frozenset(('README.md','module.json','public/cable-lifecycle-ui.mjs','public/cable.mjs','public/connection-entry.mjs','public/engine.mjs','public/index.mjs','public/optical-ui.mjs','public/visual-connections-ui.mjs','public/geographic-ui.mjs','public/maps-ui.mjs','public/page-refresh.mjs','public/plant-ui.mjs'))
DIRECT_COUNT_JS=r"""
const {Pool}=require('pg');const pool=new Pool();
(async()=>{try{const r=await pool.query("SELECT count(*)::int AS count FROM fiber_planner_cables WHERE profile->>'construction'='direct'");console.log(JSON.stringify({count:r.rows[0].count}));}finally{await pool.end();}})().catch(()=>process.exit(1));
"""

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.18; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not exact direct-profile source')
    base.require(before.keys()==after.keys(),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before[p]!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module change (including migration)')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.18.0-lab.1' and new.pop('version')=='0.19.0-lab.2' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class DirectActivation(base.Activation):
    def __init__(self,preparation):
        super().__init__(preparation,upgrade=True)
        self.source=SOURCE
        # The helpers under public/ are imported by backend too; this is NOT UI-only.
        self.backend_upgrade=True

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def no_direct_records(self,app):
        count=base.node(app,DIRECT_COUNT_JS).get('count')
        base.require(type(count) is int and count==0,'Direct records exist or count unavailable; refuse incompatible 0.18 rollback')
        return True

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-direct-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        self.no_direct_records(app)
        self.browser(app,'rehearsal')
        self.no_direct_records(app)
        base.require(self.snapshot(app)==self.state['data'],'Owned direct fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-direct-Persian-save-reopen-trace-gap-owned-cleanup-before-rollback')

    def verify_preconditions(self,baseline):
        super().verify_preconditions(baseline)
        return self.no_direct_records(base.APP)

    def verify_candidate(self):
        super().verify_candidate()
        self.browser(base.APP,'installed')
        base.require(self.verify_preserved_data(),'Installed direct fixture or concurrent change altered baseline')
        return self.no_direct_records(base.APP)

    def restore_baseline(self,baseline):
        # A failed owned fixture cleanup or a real new profile must never be
        # destroyed or silently represented as a fictitious tube by downgrade.
        self.no_direct_records(base.APP)
        return super().restore_baseline(baseline)

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=DirectActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
