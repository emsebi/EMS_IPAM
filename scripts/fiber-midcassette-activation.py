#!/usr/bin/env python3
"""Exact additive cassette positions. Never roll back past a live midspan placement."""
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
SOURCE='eb1c068419ed4be85cf981a8b43b4a5570e2101b'
PREVIOUS='8033823d8296bb5695cfa1bb0615d7801906f6dbf9f84cfe0a192fa53340f497'
CANDIDATE='8dcead52dbb70fa099387b6f429142a7c825ac9bc26df9c5eabae0c575790dba'
TABLE='fiber_planner_midspan_splice_positions'
ADDED=frozenset(('migrations/023-midspan-cassette-positions.sql',))
CHANGED=ADDED|frozenset(('module.json','backend/cassettes.mjs','backend/midspan-splices.mjs','backend/optical-trace.mjs','backend/optical.mjs','public/cassettes-ui.mjs','public/visual-connections-ui.mjs'))
base.ADDED_TABLES=frozenset((TABLE,'fiber_planner_cassette_slot_claims'))
base.ADDED_MIGRATIONS={'023-midspan-cassette-positions':'776c28fbcc7ef496da73e869650b5b5aaa709209ee9aa7943f6d6fdfa51c19d2'}
base.ADDED_FUNCTIONS=frozenset((b'fiber_planner_check_midspan_position()',b'fiber_planner_legacy_slot_claim()',b'fiber_planner_midspan_slot_claim()'))
LOCAL_TRIGGER=b'fiber_planner_splice_positions fiber_legacy_slot_claim'
def split_local_trigger(raw):
    existing,added=[],[]
    for block in re.split(rb'(?m)(?=^-- Name: )',raw):
        header=re.match(rb'-- Name: ([^;]+); Type: TRIGGER; Schema: public; Owner: [^\n]*\n',block)
        if header and header[1]==LOCAL_TRIGGER:
            base.require(not added,'Duplicate legacy cassette slot trigger')
            added.append(block)
        else:
            existing.append(block)
    return b''.join(existing),b''.join(added)

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.35; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not reviewed midspan cassette source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module or existing migration changed')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.35.0-lab.1' and new.pop('version')=='0.36.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

def empty_for_rollback(count):
    base.require(count==0,'Active or uncertain midspan cassette placements: refusing to roll back to a version that ignores their physical placement')

class MidcassetteActivation(base.AdditiveActivation):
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
        base.require(bool(trigger),'Missing ordinary cassette slot claim trigger')
        return base.digest({'new_objects':schema,'trigger':base.schema_fingerprint(trigger,True)})

    def prepare(self):
        if not self.evidence.exists():
            base.require(not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1],'Partial cassette slot claim trigger already exists; inspect before proceeding')
        return super().prepare()

    def current_unchanged(self):
        return super().current_unchanged() and not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1]

    def splice_count(self,app):
        raw=self.full_snapshot(app)
        base.stable_snapshot(raw)
        detail=base.node(app, """const {Pool}=require('pg');const pool=new Pool();
(async()=>{try{const r=(await pool.query(`
WITH expected AS (
 SELECT cassette_id,position,link_id AS legacy_link_id,NULL::uuid AS midspan_link_id FROM fiber_planner_splice_positions WHERE cassette_id IS NOT NULL
 UNION ALL SELECT cassette_id,position,NULL::uuid,link_id FROM fiber_planner_midspan_splice_positions WHERE cassette_id IS NOT NULL),
 diff AS ((SELECT * FROM expected EXCEPT SELECT cassette_id,position,legacy_link_id,midspan_link_id FROM fiber_planner_cassette_slot_claims)
 UNION ALL (SELECT cassette_id,position,legacy_link_id,midspan_link_id FROM fiber_planner_cassette_slot_claims EXCEPT SELECT * FROM expected))
 SELECT NOT EXISTS(SELECT 1 FROM diff) AS exact,
 (SELECT count(*)::int FROM fiber_planner_midspan_splice_positions) AS splices`)).rows[0];console.log(JSON.stringify(r));}finally{await pool.end();}})().catch(()=>process.exit(1));""")
        base.require(detail.get('exact') is True,'Cassette slot claim mirror differs from recorded placements')
        base.require(detail['splices']==raw['tables'][TABLE]['count'],'Midspan placement count changed during protected readback')
        return detail['splices']

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-midcassette-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        empty_for_rollback(self.splice_count(app))
        self.state['added_schema']=self.added_schema(db)
        self.browser(app,'rehearsal')
        empty_for_rollback(self.splice_count(app))
        base.require(self.snapshot(app)==self.state['data'],'Owned midspan cassette fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-midcassette-owned-cleanup-and-no-active-placements-before-rollback')

    def verify_rehearsal_extension(self,app,db):
        base.require(self.added_schema(db)==self.state['added_schema'],'Rollback changed midspan cassette schema')
        empty_for_rollback(self.splice_count(app))
        self.state['checks'].append('old-Fiber-rollback-retains-empty-midcassette-table-and-exact-slot-claims')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        base.require(self.added_schema(base.DB)==self.state['added_schema'],'Installed midspan cassette schema differs from rehearsal')
        empty_for_rollback(self.splice_count(base.APP))
        self.browser(base.APP,'installed')
        empty_for_rollback(self.splice_count(base.APP))
        base.require(self.verify_preserved_data(),'Installed midspan cassette fixture changed baseline records')
        return True

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        raw=self.full_snapshot(base.APP)
        return TABLE not in raw['tables'] or self.splice_count(base.APP)==0

    def restore_baseline(self,baseline):
        # If migrated, hold an exclusive lock on ONLY the new Fiber table
        # through source swap and old-app process restart. A simultaneous new
        # midspan placement cannot commit between the count and rollback. Never drop rows.
        raw=self.full_snapshot(base.APP)
        if TABLE not in raw['tables']:
            return super().restore_baseline(baseline)
        base.stable_snapshot(raw)
        proc=subprocess.Popen(['docker','exec','-i',base.DB,'sh','-c','exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        try:
            proc.stdin.write('BEGIN; SET LOCAL lock_timeout=\'10s\'; LOCK TABLE public.'+TABLE+' IN ACCESS EXCLUSIVE MODE; SELECT count(*) FROM public.'+TABLE+';\n')
            proc.stdin.flush()
            base.require(bool(select.select([proc.stdout],[],[],20)[0]),'Cannot inspect active midspan cassette placements under exclusive lock; refusing rollback')
            answer=proc.stdout.readline().strip()
            base.require(answer.isdigit() and proc.poll() is None,'Unable to prove rollback lock and midspan placement count')
            empty_for_rollback(int(answer))
            result=super().restore_baseline(baseline)
            base.require(proc.poll() is None,'Rollback midspan placement-table lock session ended unexpectedly')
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
    a=MidcassetteActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
