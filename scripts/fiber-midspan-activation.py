#!/usr/bin/env python3
"""Exact additive open-core release. Never roll back past a live open record."""
import argparse
import importlib.util
import json
from pathlib import Path
import select
import subprocess
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='0d7cbfb55c16f74af8e70efa676bf35543640257'
PREVIOUS='fa56529c57f7663078e9df0f10f5d844f05e630614a4dba9e972bf314eb01bf2'
CANDIDATE='e430e6afca92ff601572ab376a524fc8e98ea207f27f02f9416b3773fa896881'
TABLE='fiber_planner_midspan_cuts'
ADDED=frozenset(('backend/midspan.mjs','migrations/018-midspan-cuts.sql'))
CHANGED=ADDED|frozenset(('module.json','backend/optical.mjs','backend/optical-trace.mjs','public/visual-connections-ui.mjs','public/optical-ui.mjs','public/map-view.mjs'))
base.ADDED_TABLES=frozenset((TABLE,))
base.ADDED_MIGRATIONS={'018-midspan-cuts':'e4c7638805fb3fedbe96cbbafcba5064fe58ae21dab72a5364a38b9929614850'}
base.ADDED_FUNCTIONS=frozenset()

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.28; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not reviewed midspan source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module or existing migration changed')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('description').endswith('Mid-span connections remain under development.') and new.pop('description').endswith('Mid-span splices remain under development.'),'Unexpected description')
    base.require(old.pop('version')=='0.28.0-lab.1' and new.pop('version')=='0.29.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

def empty_for_rollback(count):
    base.require(count==0,'Active or uncertain intermediate cuts: refusing to roll back to a version that ignores them')

class MidspanActivation(base.AdditiveActivation):
    def __init__(self,preparation):
        super().__init__(preparation)
        self.source=SOURCE
        self.backend_upgrade=True

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def cut_count(self,app):
        raw=self.full_snapshot(app)
        base.stable_snapshot(raw)
        return raw['tables'][TABLE]['count']

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-midspan-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        empty_for_rollback(self.cut_count(app))
        self.state['added_schema']=self.added_schema(db)
        self.browser(app,'rehearsal')
        empty_for_rollback(self.cut_count(app))
        base.require(self.snapshot(app)==self.state['data'],'Owned cut fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-midspan-owned-cleanup-and-no-active-cuts-before-rollback')

    def verify_rehearsal_extension(self,app,db):
        base.require(self.added_schema(db)==self.state['added_schema'],'Rollback changed open-core schema')
        empty_for_rollback(self.cut_count(app))
        self.state['checks'].append('old-Fiber-rollback-retains-empty-cut-table-and-ledger')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        base.require(self.added_schema(base.DB)==self.state['added_schema'],'Installed cut schema differs from rehearsal')
        empty_for_rollback(self.cut_count(base.APP))
        self.browser(base.APP,'installed')
        empty_for_rollback(self.cut_count(base.APP))
        base.require(self.verify_preserved_data(),'Installed cut fixture changed baseline records')
        return True

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        raw=self.full_snapshot(base.APP)
        return TABLE not in raw['tables'] or raw['tables'][TABLE]['count']==0

    def restore_baseline(self,baseline):
        # If migrated, hold an exclusive lock on ONLY the new Fiber table
        # through source swap and old-app process restart. A simultaneous new
        # cut cannot commit between the count and rollback. Never drop rows.
        raw=self.full_snapshot(base.APP)
        if TABLE not in raw['tables']:
            return super().restore_baseline(baseline)
        base.stable_snapshot(raw)
        proc=subprocess.Popen(['docker','exec','-i',base.DB,'sh','-c','exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        try:
            proc.stdin.write('BEGIN; SET LOCAL lock_timeout=\'10s\'; LOCK TABLE public.'+TABLE+' IN ACCESS EXCLUSIVE MODE; SELECT count(*) FROM public.'+TABLE+';\n')
            proc.stdin.flush()
            base.require(bool(select.select([proc.stdout],[],[],20)[0]),'Cannot inspect active cuts under exclusive lock; refusing rollback')
            answer=proc.stdout.readline().strip()
            base.require(answer.isdigit() and proc.poll() is None,'Unable to prove rollback lock and cut count')
            empty_for_rollback(int(answer))
            result=super().restore_baseline(baseline)
            base.require(proc.poll() is None,'Rollback cut-table lock session ended unexpectedly')
            return result
        finally:
            # Closing the connection releases the lock, not the table or rows.
            if proc.poll() is None:
                try:
                    proc.stdin.write('ROLLBACK;\\q\n');proc.stdin.flush()
                except (BrokenPipeError,OSError):
                    pass
            try: proc.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill();proc.communicate()

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','apply']);p.add_argument('--preparation',required=True);p.add_argument('--report',required=True);args=p.parse_args()
    a=MidspanActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
