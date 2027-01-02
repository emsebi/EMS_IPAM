#!/usr/bin/env python3
"""Exact additive optical splitters. Never roll back past live splitter records."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import select
import subprocess
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='eec260cb548093891363507c25a2b24c7fda328e'
PREVIOUS='8dcead52dbb70fa099387b6f429142a7c825ac9bc26df9c5eabae0c575790dba'
CANDIDATE='1edb1a237e1ebca41375f50ea2c2513ed7d518657c11ac7691f674dba7ded40a'
TABLE='fiber_planner_splitters'
ATTACHMENTS='fiber_planner_splitter_attachments'
ADDED=frozenset(('migrations/024-optical-splitters.sql','backend/splitters.mjs','public/splitters-ui.mjs'))
CHANGED=ADDED|frozenset(('module.json','backend/core-reservations.mjs','backend/optical-trace.mjs','backend/optical.mjs','public/distance-ui.mjs','public/map-view.mjs','public/optical-ui.mjs','public/style.css','public/visual-connections-ui.mjs'))
base.ADDED_TABLES=frozenset((TABLE,ATTACHMENTS,'fiber_planner_all_core_end_claims'))
base.ADDED_MIGRATIONS={'024-optical-splitters':'e0d6414b602ab2c6ddd153526ec600ce46877cd3113f450ccdaee06bb8f8d6fd'}
base.ADDED_FUNCTIONS=frozenset((b'fiber_planner_legacy_end_claim()',b'fiber_planner_splitter_end_claim()'))
LOCAL_TRIGGER=b'fiber_planner_core_end_claims fiber_legacy_end_claim'
def split_local_trigger(raw):
    existing,added=[],[]
    for block in re.split(rb'(?m)(?=^-- Name: )',raw):
        header=re.match(rb'-- Name: ([^;]+); Type: TRIGGER; Schema: public; Owner: [^\n]*\n',block)
        if header and header[1]==LOCAL_TRIGGER:
            base.require(not added,'Duplicate legacy core end trigger')
            added.append(block)
        else:
            existing.append(block)
    return b''.join(existing),b''.join(added)

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.36; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not reviewed optical splitter source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module or existing migration changed')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.36.0-lab.1' and new.pop('version')=='0.37.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

def empty_for_rollback(count):
    base.require(count==0,'Active or uncertain splitter records: refusing to roll back to a version that ignores them')

class SplitterActivation(base.AdditiveActivation):
    def __init__(self,preparation):
        super().__init__(preparation)
        self.source=SOURCE
        self.backend_upgrade=True

    def review_upgrade(self,previous,candidate):
        return review(previous,candidate)

    def schema_dump(self,db):
        return split_local_trigger(super().schema_dump(db))[0]

    def added_schema(self,db):
        schema=super().added_schema(db)
        _,trigger=split_local_trigger(base.schema_dump(db,include_fiber=True))
        base.require(bool(trigger),'Missing ordinary core end claim trigger')
        return base.digest({'new_objects':schema,'trigger':base.schema_fingerprint(trigger,True)})

    def prepare(self):
        if not self.evidence.exists():
            base.require(not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1],'Partial core end claim trigger already exists; inspect before proceeding')
        return super().prepare()

    def current_unchanged(self):
        return super().current_unchanged() and not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1]

    def splitter_count(self,app):
        raw=self.full_snapshot(app)
        base.stable_snapshot(raw)
        detail=base.node(app, """const {Pool}=require('pg');const pool=new Pool();
(async()=>{try{const r=(await pool.query(`
WITH expected AS (
 SELECT cable_id,end_side,core,true AS legacy,NULL::uuid AS splitter_attachment_id FROM fiber_planner_core_end_claims
 UNION ALL SELECT cable_id,end_side,core,false,id FROM fiber_planner_splitter_attachments),
 diff AS ((SELECT * FROM expected EXCEPT SELECT cable_id,end_side,core,legacy,splitter_attachment_id FROM fiber_planner_all_core_end_claims)
 UNION ALL (SELECT cable_id,end_side,core,legacy,splitter_attachment_id FROM fiber_planner_all_core_end_claims EXCEPT SELECT * FROM expected))
 SELECT NOT EXISTS(SELECT 1 FROM diff) AS exact,
 (SELECT count(*)::int FROM fiber_planner_splitters) AS splitters,
 (SELECT count(*)::int FROM fiber_planner_splitter_attachments) AS attachments`)).rows[0];console.log(JSON.stringify(r));}finally{await pool.end();}})().catch(()=>process.exit(1));""")
        base.require(detail.get('exact') is True,'Core-end claim mirror differs from recorded attachments')
        base.require(detail['splitters']==raw['tables'][TABLE]['count'] and detail['attachments']==raw['tables'][ATTACHMENTS]['count'],'Splitter record count changed during protected readback')
        return detail['splitters']+detail['attachments']

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-splitter-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        empty_for_rollback(self.splitter_count(app))
        self.state['added_schema']=self.added_schema(db)
        self.browser(app,'rehearsal')
        empty_for_rollback(self.splitter_count(app))
        base.require(self.snapshot(app)==self.state['data'],'Owned optical splitter fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-splitter-owned-cleanup-and-no-active-splitters-before-rollback')

    def verify_rehearsal_extension(self,app,db):
        base.require(self.added_schema(db)==self.state['added_schema'],'Rollback changed optical splitter schema')
        empty_for_rollback(self.splitter_count(app))
        self.state['checks'].append('old-Fiber-rollback-retains-empty-splitter-tables-and-exact-end-claims')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        base.require(self.added_schema(base.DB)==self.state['added_schema'],'Installed optical splitter schema differs from rehearsal')
        empty_for_rollback(self.splitter_count(base.APP))
        self.browser(base.APP,'installed')
        empty_for_rollback(self.splitter_count(base.APP))
        base.require(self.verify_preserved_data(),'Installed optical splitter fixture changed baseline records')
        return True

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        raw=self.full_snapshot(base.APP)
        return TABLE not in raw['tables'] or self.splitter_count(base.APP)==0

    def restore_baseline(self,baseline):
        # If migrated, hold an exclusive lock on ONLY the new Fiber table
        # through source swap and old-app process restart. A simultaneous new
        # splitter record cannot commit between the count and rollback. Never drop rows.
        raw=self.full_snapshot(base.APP)
        if TABLE not in raw['tables']:
            return super().restore_baseline(baseline)
        base.stable_snapshot(raw)
        proc=subprocess.Popen(['docker','exec','-i',base.DB,'sh','-c','exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        try:
            proc.stdin.write('BEGIN; SET LOCAL lock_timeout=\'10s\'; LOCK TABLE public.'+TABLE+', public.'+ATTACHMENTS+' IN ACCESS EXCLUSIVE MODE; SELECT (SELECT count(*) FROM public.'+TABLE+')+(SELECT count(*) FROM public.'+ATTACHMENTS+');\n')
            proc.stdin.flush()
            base.require(bool(select.select([proc.stdout],[],[],20)[0]),'Cannot inspect active optical splitter splitters under exclusive lock; refusing rollback')
            answer=proc.stdout.readline().strip()
            base.require(answer.isdigit() and proc.poll() is None,'Unable to prove rollback lock and splitter record count')
            empty_for_rollback(int(answer))
            result=super().restore_baseline(baseline)
            base.require(proc.poll() is None,'Rollback splitter record-table lock session ended unexpectedly')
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
    a=SplitterActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
