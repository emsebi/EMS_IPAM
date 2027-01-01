import importlib.util, json, os, sys, tempfile, shutil, unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec=importlib.util.spec_from_file_location('distance',ROOT/'scripts/fiber-distance-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class DistanceActivationTest(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.old=Path(self.temp.name)/'old';self.new=Path(self.temp.name)/'new'
  for d in ['backend','public','migrations']:(self.old/d).mkdir(parents=True)
  for f in m.CHANGED-{'module.json'}-m.ADDED:(self.old/f).write_text('old '+f)
  (self.old/'migrations/015.sql').write_text('frozen migration')
  (self.old/'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.22.0-lab.1','permissions':['view','edit']}))
  shutil.copytree(self.old,self.new)
  for f in m.CHANGED-{'module.json'}:(self.new/f).write_text('new '+f)
  (self.new/'module.json').write_text((self.new/'module.json').read_text().replace('0.22.0-lab.1','0.23.0-lab.1'))
 def bound(self):return patch.multiple(m,PREVIOUS=m.base.module_tree(self.old),CANDIDATE=m.base.module_tree(self.new))
 def test_exact_allowed_changes(self):
  with self.bound():self.assertEqual(m.review(self.old,self.new),sorted(m.CHANGED))
 def test_existing_migration_never_allowed(self):
  (self.new/'migrations/015.sql').write_text('modified')
  with self.bound(),self.assertRaisesRegex(RuntimeError,'Unreviewed module'):m.review(self.old,self.new)
 def test_actual_candidate(self):
  old,new=os.environ.get('FIBER_VISUAL_PREVIOUS_DIR'),os.environ.get('FIBER_VISUAL_CANDIDATE_DIR')
  if not old or not new:self.skipTest('Exact archives supplied by workflow')
  self.assertEqual(m.review(Path(old),Path(new)),sorted(m.CHANGED))
 def snapshot(self,count=0):
  return {'tables':{**{t:{'count':count} for t in m.base.ADDED_TABLES},'companies':{'count':12,'hash':'frozen'},'radius_users':{'count':9,'hash':'frozen'}},'ledger':[{'module_id':'fiber-planner','version':k,'checksum':v} for k,v in m.base.ADDED_MIGRATIONS.items()]}
 def test_one_new_table_and_ledger_only(self):
  raw=self.snapshot();stable=m.base.stable_snapshot(raw);self.assertEqual(set(stable['tables']),{'companies','radius_users'})
  raw['ledger'][0]['checksum']='unexpected'
  with self.assertRaises(RuntimeError):m.base.stable_snapshot(raw)
 def test_fail_closed_and_retained_records(self):
  a=m.DistanceActivation('123');a.state={'checks':[]}
  with patch.object(a,'browser'),patch.object(a,'added_schema',return_value='known'),patch.object(a,'full_snapshot',side_effect=[self.snapshot(),self.snapshot(1)]):
   a.prepare_rehearsal_records('clone','db')
  with patch.object(a,'added_schema',return_value='known'),patch.object(a,'full_snapshot',return_value=self.snapshot()):
   with self.assertRaisesRegex(RuntimeError,'lost new'):a.verify_rehearsal_extension('clone','db')
 def test_live_cleanup_required(self):
  a=m.DistanceActivation('123');a.state={'added_schema':'known'}
  with patch.object(m.base.Activation,'verify_candidate'),patch.object(a,'full_snapshot',return_value=self.snapshot(1)),patch.object(a,'added_schema',return_value='known'),patch.object(a,'browser'),patch.object(a,'verify_preserved_data',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'cleanup incomplete'):a.verify_candidate()
 def test_protected_adapter_unchanged(self):
  a=m.DistanceActivation('123');self.assertTrue(a.migration_upgrade and a.backend_upgrade)
  self.assertIs(m.DistanceActivation.install_candidate,m.base.Activation.install_candidate)
  self.assertIs(m.DistanceActivation.restore_baseline,m.base.Activation.restore_baseline)
  self.assertIs(m.DistanceActivation.protected_identity,m.base.Activation.protected_identity)
if __name__=='__main__':unittest.main()
