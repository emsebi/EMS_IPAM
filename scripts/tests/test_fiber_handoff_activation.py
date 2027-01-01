import importlib.util, json, os, sys, tempfile, shutil, unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec=importlib.util.spec_from_file_location('handoff',ROOT/'scripts/fiber-handoff-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class HandoffActivationTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.old=Path(self.temp.name)/'old';self.new=Path(self.temp.name)/'new'
  for d in ['backend','public','migrations']:(self.old/d).mkdir(parents=True)
  for f in m.CHANGED-{'module.json'}-m.ADDED:(self.old/f).write_text('old '+f)
  (self.old/'migrations/016.sql').write_text('frozen migration')
  (self.old/'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.24.0-lab.1','permissions':['view','edit'],'description':m.OLD_DESCRIPTION}))
  shutil.copytree(self.old,self.new)
  for f in m.CHANGED-{'module.json'}:(self.new/f).write_text('new '+f)
  (self.new/'module.json').write_text((self.new/'module.json').read_text().replace('0.24.0-lab.1','0.25.0-lab.1').replace(m.OLD_DESCRIPTION,m.NEW_DESCRIPTION))
 def bound(self):return patch.multiple(m,PREVIOUS=m.base.module_tree(self.old),CANDIDATE=m.base.module_tree(self.new))
 def test_exact_allowed_changes(self):
  with self.bound():self.assertEqual(m.review(self.old,self.new),sorted(m.CHANGED))
 def test_existing_migration_never_allowed(self):
  (self.new/'migrations/016.sql').write_text('modified')
  with self.bound(),self.assertRaisesRegex(RuntimeError,'Unreviewed module'):m.review(self.old,self.new)
 def test_actual_candidate(self):
  old,new=os.environ.get('FIBER_VISUAL_PREVIOUS_DIR'),os.environ.get('FIBER_VISUAL_CANDIDATE_DIR')
  if not old or not new:self.skipTest('Exact archives supplied by workflow')
  self.assertEqual(m.review(Path(old),Path(new)),sorted(m.CHANGED))
 def test_only_exact_trigger_excluded(self):
  before=b'-- preamble\n'
  local=b'-- Name: fiber_planner_panel_sockets fiber_handoff_local_claim; Type: TRIGGER; Schema: public; Owner: ems\nCREATE TRIGGER fiber_handoff_local_claim ...;\n'
  other=b'-- Name: protected other_trigger; Type: TRIGGER; Schema: public; Owner: ems\nCREATE TRIGGER other_trigger ...;\n'
  self.assertEqual(m.split_local_trigger(before+local+other),(before+other,local))
  with self.assertRaises(RuntimeError):m.split_local_trigger(before+local+local)
 def test_existing_install_guards_unchanged(self):
  a=m.HandoffActivation('123');self.assertTrue(a.migration_upgrade and a.backend_upgrade)
  self.assertIs(m.HandoffActivation.install_candidate,m.base.Activation.install_candidate)
  self.assertIs(m.HandoffActivation.restore_baseline,m.base.Activation.restore_baseline)
  self.assertIs(m.HandoffActivation.protected_identity,m.base.Activation.protected_identity)
 def test_mirror_mismatch_refused(self):
  a=m.HandoffActivation('123')
  with patch.object(m.base,'node',return_value={'exact':False,'boundaries':0}),self.assertRaisesRegex(RuntimeError,'mirror'):a.claims('owned')
 def test_live_cleanup_required(self):
  a=m.HandoffActivation('123');a.state={'added_schema':'known'}
  with patch.object(m.base.Activation,'verify_candidate'),patch.object(a,'added_schema',return_value='known'),patch.object(a,'browser'),patch.object(a,'claims',side_effect=[0,1]),patch.object(a,'verify_preserved_data',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'cleanup incomplete'):a.verify_candidate()
if __name__=='__main__':unittest.main()
