#!/usr/bin/env python3
"""Protected Fiber handoff migration, including exact local socket mirror and trigger."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import sys

spec=importlib.util.spec_from_file_location('installed_activation',Path(__file__).with_name('fiber-installed-activation.py'))
base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
SOURCE='368181d704d2f598e58af2acffac9ca4569df941'
PREVIOUS='da5fb4423b55f818f014ae675582d22de7d0c7328ca4e06293d17720f28762e0'
CANDIDATE='c8160c4e0c721278a33b5599573412caeb9202752e0662bc7ddf78562fb088e1'
ADDED=frozenset(('backend/handoffs.mjs','public/handoff-ui.mjs','migrations/017-company-handoffs.sql'))
CHANGED=ADDED|frozenset(('module.json','backend/index.mjs','backend/optical.mjs','backend/optical-trace.mjs','public/optical-ui.mjs','public/page-refresh.mjs','public/trace-distance.mjs','public/visual-connections-ui.mjs'))
base.ADDED_TABLES=frozenset(('fiber_planner_handoffs','fiber_planner_handoff_socket_claims'))
base.ADDED_MIGRATIONS={'017-company-handoffs':'62c1e0c05e67d8c0f91a750ccbe5366bcaf70572171b3f3a6db59ebfe4ccff07'}
base.ADDED_FUNCTIONS=frozenset((b'fiber_planner_handoff_local_claim()',b'fiber_planner_handoff_boundary_claim()'))
LOCAL_TRIGGER=b'fiber_planner_panel_sockets fiber_handoff_local_claim'
OLD_DESCRIPTION='Scoped cables, shared points, ordered routes, geographic and indoor maps, saved map geometry and explicit entry/exit map links. Explicit whole-route cable-end splices, numbered panels and optical trace; mid-span connections remain under development.'
NEW_DESCRIPTION='Scoped cables, shared points, ordered routes, geographic and indoor maps, saved map geometry and explicit entry/exit map links. Explicit whole-route cable-end splices, numbered panels and optical trace; explicit two-company handoff sockets with separate approvals. Mid-span connections remain under development.'

def split_local_trigger(raw):
    existing,added=[],[]
    for block in re.split(rb'(?m)(?=^-- Name: )',raw):
        header=re.match(rb'-- Name: ([^;]+); Type: TRIGGER; Schema: public; Owner: [^\n]*\n',block)
        if header and header[1]==LOCAL_TRIGGER:
            base.require(not added,'Duplicate handoff trigger')
            added.append(block)
        else:
            existing.append(block)
    return b''.join(existing),b''.join(added)

def review(previous,candidate):
    before,after=base.module_inventory(previous),base.module_inventory(candidate)
    base.require(base.module_tree(previous)==PREVIOUS,'Installed Fiber is not exact 0.24; no overwrite')
    base.require(base.module_tree(candidate)==CANDIDATE,'Candidate is not reviewed handoff source')
    base.require(set(after)-set(before)==ADDED and set(before)<=set(after),'Unexpected file additions/removals')
    base.require(all(before[p][:2]==after[p][:2] for p in before),'Module type or permissions changed')
    changed={p for p in after if before.get(p)!=after[p]}
    base.require(changed==CHANGED,'Unreviewed module or existing migration changed')
    old,new=(json.loads((d/'module.json').read_text()) for d in (previous,candidate))
    base.require(old.pop('description')==OLD_DESCRIPTION and new.pop('description')==NEW_DESCRIPTION,'Unexpected module description change')
    base.require(old.pop('version')=='0.24.0-lab.1' and new.pop('version')=='0.25.0-lab.1' and old==new,'Manifest permissions/version mismatch')
    return sorted(changed)

class HandoffActivation(base.AdditiveActivation):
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
        base.require(bool(trigger),'Missing local-socket claim trigger')
        return base.digest({'new_objects':schema,'trigger':base.schema_fingerprint(trigger,True)})

    def prepare(self):
        if not self.evidence.exists():
            base.require(not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1],'Partial handoff trigger already exists; inspect before proceeding')
        return super().prepare()

    def current_unchanged(self):
        return super().current_unchanged() and not split_local_trigger(base.schema_dump(base.DB,include_fiber=True))[1]

    def claims(self,app):
        # Only counts and boolean comparisons are returned, never endpoint data.
        detail=base.node(app, """const {Pool}=require('pg');const pool=new Pool();
(async()=>{try{const r=(await pool.query(`
WITH expected AS (SELECT panel_id,port,face,link_id AS local_link,NULL::uuid AS handoff_id FROM fiber_planner_panel_sockets
UNION ALL SELECT a_panel,a_port,a_face,NULL::uuid,id FROM fiber_planner_handoffs
UNION ALL SELECT b_panel,b_port,b_face,NULL::uuid,id FROM fiber_planner_handoffs),
diff AS ((SELECT * FROM expected EXCEPT SELECT panel_id,port,face,local_link,handoff_id FROM fiber_planner_handoff_socket_claims)
UNION ALL (SELECT panel_id,port,face,local_link,handoff_id FROM fiber_planner_handoff_socket_claims EXCEPT SELECT * FROM expected))
SELECT NOT EXISTS(SELECT 1 FROM diff) AS exact,(SELECT count(*)::int FROM fiber_planner_handoffs) AS boundaries`)).rows[0];console.log(JSON.stringify(r));}finally{await pool.end();}})().catch(()=>process.exit(1));""")
        base.require(detail.get('exact') is True,'Handoff socket mirror does not match local and boundary claims')
        return detail['boundaries']

    def browser(self,app,phase):
        base.command('env','FIBER_BROWSER_APP='+app,'FIBER_BROWSER_PHASE='+phase,'FIBER_SOURCE_SHA='+SOURCE,
                     'node',str(base.CODE/'docker-app/tests/fiber-installed-handoff-browser.mjs'),timeout=240)

    def prepare_rehearsal_records(self,app,db):
        base.stable_snapshot(self.full_snapshot(app))
        base.require(self.claims(app)==0,'New handoff table must start empty and local claims must mirror prior sockets')
        self.state['added_schema']=self.added_schema(db)
        self.browser(app,'rehearsal')
        base.require(self.claims(app)==1,'Isolated rehearsal must retain one reviewed boundary')
        self.state['checks'].append('restored-VM-Persian-handoff-two-owned-companies-retained')

    def verify_rehearsal_extension(self,app,db):
        base.require(self.added_schema(db)==self.state['added_schema'],'Rollback changed handoff schema')
        base.require(self.claims(app)==1,'Rollback lost retained boundary or socket claims')
        self.state['checks'].append('old-Fiber-rollback-retains-handoff-and-exact-local-claims')

    def verify_candidate(self):
        base.Activation.verify_candidate(self)
        base.require(self.added_schema(base.DB)==self.state['added_schema'],'Installed handoff schema differs from rehearsal')
        base.require(self.claims(base.APP)==0,'New boundary table/claim mirror differs from baseline')
        self.browser(base.APP,'installed')
        base.require(self.claims(base.APP)==0,'Owned boundary fixture cleanup incomplete or concurrent new boundary detected')
        base.require(self.verify_preserved_data(),'Installed handoff fixture changed baseline records')
        return True

    def verify_preserved_data(self):
        if not super().verify_preserved_data():
            return False
        return not(set(self.full_snapshot(base.APP)['tables'])&base.ADDED_TABLES) or self.claims(base.APP)==0

def main():
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['prepare','apply'])
    p.add_argument('--preparation',required=True)
    p.add_argument('--report',required=True)
    args=p.parse_args()
    activation=HandoffActivation(args.preparation)
    try: result=activation.prepare() if args.action=='prepare' else activation.load().apply()
    except Exception as error:
        result=error.report if isinstance(error,base.TransitionFailure) else {'status':'failed','reason':str(error) if isinstance(error,RuntimeError) else type(error).__name__}
        base.private_json(Path(args.report),result);print(json.dumps(result));return 1
    base.private_json(Path(args.report),result);print(json.dumps(result));return 0

if __name__=='__main__':sys.exit(main())
