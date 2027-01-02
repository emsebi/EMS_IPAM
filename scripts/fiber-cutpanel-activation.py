#!/usr/bin/env python3
"""Exact additive midspan splice release. Never roll back past a live midspan splice."""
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
SOURCE='61920b702ff62a4345088089a48b8fa5e2acb523'
PREVIOUS='b8525b786a045422e46b2516f3f67382005249456093bc049d0d8282dd3a606a'
CANDIDATE='8033823d8296bb5695cfa1bb0615d7801906f6dbf9f84cfe0a192fa53340f497'
TABLE='fiber_planner_midspan_panel_links'
ADDED=frozenset(('migrations/022-midspan-panel-links.sql',))
CHANGED=ADDED|frozenset(('module.json','backend/core-reservations.mjs','backend/midspan.mjs','backend/midspan-splices.mjs','backend/optical-trace.mjs','public/visual-connections-ui.mjs','public/optical-ui.mjs','backend/optical.mjs','public/style.css'))
base.ADDED_TABLES=frozenset((TABLE,'fiber_planner_cut_attachment_claims'))
base.ADDED_MIGRATIONS={'022-midspan-panel-links':'1e12a30a06630f2fa4830d3525851636ab9a65bb883801eeb17d9446c5dc8bff'}
base.ADDED_FUNCTIONS=frozenset((b'fiber_planner_cut_attachment_legacy_claim()',b'fiber_planner_midspan_panel_claim()'))
LOCAL_TRIGGER=b'fiber_planner_cut_side_claims fiber_cut_attachment_legacy_claim'
def split_local_trigger(raw):
    existing,added=[],[]
    for block in re.split(rb'(?m)(?=^-- Name: )',raw):
        header=re.match(rb'-- Name: ([^;]+); Type: TRIGGER; Schema: public; Owner: [^\n]*\n',block)
        if header and header[1]==LOCAL_TRIGGER:
            base.require(not added,'Duplicate cut side claim trigger')
            added.append(block)
        else:
            existing.append(block)
    return b''.join(existing),b''.join(added)

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.34; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not reviewed midspan splice source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module or existing migration changed')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('version')=='0.34.0-lab.1' and new.pop('version')=='0.35.0-lab.1' and new.pop('description')==old.pop('description').replace('Explicit mid-span cut side to separate cable-end splices.','Explicit mid-span cut side to separate cable ends, other cuts and physical panel sockets.') and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

def empty_for_rollback(count):
    base.require(count==0,'Active or uncertain panel terminations: refusing to roll back to a version that ignores them')

class CutpanelActivation(base.AdditiveActivation):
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
        base.require(bool(trigger),'Missing ordinary cut-side claim trigger')
        return base.digest({'new_objects':schema,'trigger':base.schema_fingerprint(trigger,True)})

    def prepare(self):
        if not self.evidence.exists():
            base.require(not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1],'Partial cut side claim trigger already exists; inspect before proceeding')
        return super().prepare()

    def current_unchanged(self):
        return super().current_unchanged() and not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1]

    def splice_count(self,app):
        raw=self.full_snapshot(app)
        base.stable_snapshot(raw)
        detail=base.node(app, """const {Pool}=require('pg');const pool=new Pool();
(async()=>{try{const r=(await pool.query(`
WITH expected AS (
 SELECT cut_id,side,cut_id AS legacy_cut_id,side AS legacy_side,NULL::uuid AS panel_link_id FROM fiber_planner_cut_side_claims
 UNION ALL SELECT cut_id,cut_side,NULL::uuid,NULL::text,id FROM fiber_planner_midspan_panel_links),
 diff AS ((SELECT * FROM expected EXCEPT SELECT cut_id,side,legacy_cut_id,legacy_side,panel_link_id FROM fiber_planner_cut_attachment_claims)
 UNION ALL (SELECT cut_id,side,legacy_cut_id,legacy_side,panel_link_id FROM fiber_planner_cut_attachment_claims EXCEPT SELECT * FROM expected)),
 expected_sockets AS (
 SELECT panel_id,port,face,link_id AS local_link,NULL::uuid AS handoff_id FROM fiber_planner_panel_sockets
 UNION ALL SELECT a_panel,a_port,a_face,NULL::uuid,id FROM fiber_planner_handoffs
 UNION ALL SELECT b_panel,b_port,b_face,NULL::uuid,id FROM fiber_planner_handoffs
 UNION ALL SELECT panel_id,port,face,id,NULL::uuid FROM fiber_planner_midspan_panel_links),
 socket_diff AS ((SELECT * FROM expected_sockets EXCEPT SELECT panel_id,port,face,local_link,handoff_id FROM fiber_planner_handoff_socket_claims)
 UNION ALL (SELECT panel_id,port,face,local_link,handoff_id FROM fiber_planner_handoff_socket_claims EXCEPT SELECT * FROM expected_sockets))
 SELECT NOT EXISTS(SELECT 1 FROM diff) AND NOT EXISTS(SELECT 1 FROM socket_diff) AS exact,
 (SELECT count(*)::int FROM fiber_planner_midspan_panel_links) AS splices`)).rows[0];console.log(JSON.stringify(r));}finally{await pool.end();}})().catch(()=>process.exit(1));""")
        base.require(detail.get('exact') is True,'Cut-side claim mirror differs from recorded attachments')
        base.require(detail['splices']==raw['tables'][TABLE]['count'],'Splice count changed during protected readback')
        return detail['splices']

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-cutpanel-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        empty_for_rollback(self.splice_count(app))
        self.state['added_schema']=self.added_schema(db)
        self.browser(app,'rehearsal')
        empty_for_rollback(self.splice_count(app))
        base.require(self.snapshot(app)==self.state['data'],'Owned midspan splice fixture cleanup did not restore original rows')
        self.state['checks'].append('restored-VM-cutpanel-owned-cleanup-and-no-active-pairs-before-rollback')

    def verify_rehearsal_extension(self,app,db):
        base.require(self.added_schema(db)==self.state['added_schema'],'Rollback changed midspan splice schema')
        empty_for_rollback(self.splice_count(app))
        self.state['checks'].append('old-Fiber-rollback-retains-empty-cutpanel-table-and-exact-cut-claims')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        base.require(self.added_schema(base.DB)==self.state['added_schema'],'Installed midspan splice schema differs from rehearsal')
        empty_for_rollback(self.splice_count(base.APP))
        self.browser(base.APP,'installed')
        empty_for_rollback(self.splice_count(base.APP))
        base.require(self.verify_preserved_data(),'Installed midspan splice fixture changed baseline records')
        return True

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        raw=self.full_snapshot(base.APP)
        return TABLE not in raw['tables'] or self.splice_count(base.APP)==0

    def restore_baseline(self,baseline):
        # If migrated, hold an exclusive lock on ONLY the new Fiber table
        # through source swap and old-app process restart. A simultaneous new
        # midspan splice cannot commit between the count and rollback. Never drop rows.
        raw=self.full_snapshot(base.APP)
        if TABLE not in raw['tables']:
            return super().restore_baseline(baseline)
        base.stable_snapshot(raw)
        proc=subprocess.Popen(['docker','exec','-i',base.DB,'sh','-c','exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        try:
            proc.stdin.write('BEGIN; SET LOCAL lock_timeout=\'10s\'; LOCK TABLE public.'+TABLE+' IN ACCESS EXCLUSIVE MODE; SELECT count(*) FROM public.'+TABLE+';\n')
            proc.stdin.flush()
            base.require(bool(select.select([proc.stdout],[],[],20)[0]),'Cannot inspect active midspan splices under exclusive lock; refusing rollback')
            answer=proc.stdout.readline().strip()
            base.require(answer.isdigit() and proc.poll() is None,'Unable to prove rollback lock and midspan splice count')
            empty_for_rollback(int(answer))
            result=super().restore_baseline(baseline)
            base.require(proc.poll() is None,'Rollback midspan splice-table lock session ended unexpectedly')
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
    a=CutpanelActivation(args.preparation)
    try:
        r=a.prepare() if args.action=='prepare' else a.load().apply()
    except Exception as e:
        r=e.report if isinstance(e,base.TransitionFailure) else {'status':'failed','reason':str(e) if isinstance(e,RuntimeError) else type(e).__name__}
        base.private_json(Path(args.report),r);print(json.dumps(r));return 1
    if 'changed_ui_files' in r:r['changed_module_files']=r.pop('changed_ui_files')
    base.private_json(Path(args.report),r);print(json.dumps(r));return 0

if __name__=='__main__':sys.exit(main())
