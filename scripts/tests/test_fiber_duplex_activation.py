import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
spec=importlib.util.spec_from_file_location('duplex_activation',Path(__file__).resolve().parents[1]/'fiber-duplex-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class DuplexUpgradeTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.old=Path(self.temp.name)/'old';self.new=Path(self.temp.name)/'new'
  for folder in ['public','backend','migrations']:(self.old/folder).mkdir(parents=True)
  for f in m.CHANGED-{'module.json'}-m.ADDED:(self.old/f).write_text('old '+f)
  (self.old/'backend/index.mjs').write_text('frozen backend');(self.old/'migrations/013.sql').write_text('frozen migration')
  (self.old/'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.17.0-lab.1','enabled':True,'permissions':['view','edit']}))
  shutil.copytree(self.old,self.new)
  for f in m.CHANGED-{'module.json'}:(self.new/f).write_text('new '+f)
  (self.new/'module.json').write_text((self.new/'module.json').read_text().replace('0.17.0-lab.1','0.18.0-lab.1'))
 def bound(self):
  return patch.multiple(m,PREVIOUS=m.base.module_tree(self.old),CANDIDATE=m.base.module_tree(self.new))
 def test_exact_reviewed_backend_and_additive_migration_upgrade(self):
  with self.bound():self.assertEqual(m.review(self.old,self.new),sorted(m.CHANGED))
 def test_unreviewed_bytes_refuse_even_when_file_is_ui(self):
  with self.bound():
   (self.new/'public/visual-connections-ui.mjs').write_text('unexpected change')
   with self.assertRaisesRegex(RuntimeError,'Candidate'):m.review(self.old,self.new)
 def test_old_baseline_mismatch_stops(self):
  with self.bound():
   (self.old/'backend/index.mjs').write_text('different installation')
   with self.assertRaisesRegex(RuntimeError,'Installed'):m.review(self.old,self.new)
 def test_backend_and_migration_rejected_even_if_digest_constants_were_updated(self):
  for f in ['backend/index.mjs','migrations/013.sql']:
   old=(self.new/f).read_text();(self.new/f).write_text('changed')
   with self.bound(),self.assertRaisesRegex(RuntimeError,'Unreviewed module'):m.review(self.old,self.new)
   (self.new/f).write_text(old)
 def test_unreviewed_new_public_file_rejected(self):
  (self.new/'public/unreviewed.mjs').write_text('extra')
  with self.bound(),self.assertRaisesRegex(RuntimeError,'Unexpected added'):m.review(self.old,self.new)
 def test_manifest_permissions_rejected(self):
  p=self.new/'module.json';data=json.loads(p.read_text());data['permissions']=['admin'];p.write_text(json.dumps(data))
  with self.bound(),self.assertRaisesRegex(RuntimeError,'Manifest'):m.review(self.old,self.new)
 def test_changed_permissions_rejected(self):
  (self.new/'public/visual-connections-ui.mjs').chmod(0o600)
  with self.bound(),self.assertRaisesRegex(RuntimeError,'permissions'):m.review(self.old,self.new)
 def test_actual_candidate_and_installed_baseline(self):
  old,new=os.environ.get('FIBER_VISUAL_PREVIOUS_DIR'),os.environ.get('FIBER_VISUAL_CANDIDATE_DIR')
  if not old or not new:self.skipTest('Exact source directories are supplied in the workflow')
  self.assertEqual(m.review(Path(old),Path(new)),sorted(m.CHANGED))
 def test_full_snapshot_includes_every_fiber_table_and_ledger(self):
  a=m.DuplexActivation('123')
  with patch.object(m.base,'node',return_value={'sentinel':True}) as node:
   self.assertEqual(a.full_snapshot('clone'),{'sentinel':True});self.assertTrue(node.call_args.args[1].startswith('const includeFiber=true;'))
  self.assertTrue(a.migration_upgrade);self.assertEqual(a.source,m.SOURCE)
 def snapshot(self,count=0):
  return {'tables':{**{t:{'count':count} for t in m.base.ADDED_TABLES},'companies':{'count':12,'hash':'frozen'},'radius_users':{'count':9,'hash':'frozen'}},'ledger':[{'module_id':'fiber-planner','version':k,'checksum':v} for k,v in m.base.ADDED_MIGRATIONS.items()]}
 def test_filters_only_exact_new_tables_and_ledger(self):
  raw=self.snapshot();stable=m.base.stable_snapshot(raw);self.assertEqual(set(stable['tables']),{'companies','radius_users'});self.assertEqual(stable['tables']['radius_users'],raw['tables']['radius_users']);self.assertEqual(stable['ledger'],[])
  for table in m.base.ADDED_TABLES:
   bad=self.snapshot();del bad['tables'][table]
   with self.assertRaises(RuntimeError):m.base.stable_snapshot(bad)
  bad=self.snapshot();bad['ledger'][0]['checksum']='unexpected'
  with self.assertRaises(RuntimeError):m.base.stable_snapshot(bad)
 def test_browser_failure_is_inside_journaled_candidate_verification(self):
  a=m.DuplexActivation('123');a.state={'added_schema':'known'}
  with patch.object(m.base.Activation,'verify_candidate',return_value=True),patch.object(a,'full_snapshot',return_value=self.snapshot()),patch.object(a,'added_schema',return_value='known'),patch.object(a,'browser',side_effect=RuntimeError('failed')),patch.object(a,'verify_preserved_data') as preserved:
   with self.assertRaisesRegex(RuntimeError,'failed'):a.verify_candidate()
   preserved.assert_not_called()
 def test_rehearsal_retains_new_records_for_exact_rollback_snapshot(self):
  a=m.DuplexActivation('123');a.state={'checks':[]}
  with patch.object(a,'browser'),patch.object(a,'added_schema',return_value='known'),patch.object(a,'full_snapshot',side_effect=[self.snapshot(),self.snapshot(4),self.snapshot(4)]):
   a.prepare_rehearsal_records('owned-clone','db')
  self.assertEqual(a.state['added_schema'],'known')
  with patch.object(a,'browser') as browser,patch.object(a,'added_schema',return_value='known'),patch.object(a,'full_snapshot',return_value=self.snapshot(4)):
   a.verify_rehearsal_extension('owned-clone','db')
   browser.assert_called_once_with('owned-clone','rollback')
  with patch.object(a,'added_schema',return_value='known'),patch.object(a,'full_snapshot',return_value=self.snapshot()):
   with self.assertRaisesRegex(RuntimeError,'lost new'):a.verify_rehearsal_extension('owned-clone','db')
 def test_installed_fixture_must_clean_its_records(self):
  a=m.DuplexActivation('123');a.state={'added_schema':'known'}
  with patch.object(m.base.Activation,'verify_candidate'),patch.object(a,'full_snapshot',return_value=self.snapshot(4)),patch.object(a,'added_schema',return_value='known'),patch.object(a,'browser'),patch.object(a,'verify_preserved_data',return_value=True):
   with self.assertRaisesRegex(RuntimeError,'cleanup incomplete'):a.verify_candidate()
 def test_only_new_function_is_excluded_from_original_schema(self):
  old=b'-- Name: old_function(); Type: FUNCTION; Schema: public; Owner: ems\nKEEP\n'
  new=b'-- Name: fiber_planner_cleanup_duplex_cord(); Type: FUNCTION; Schema: public; Owner: ems\nNEW\n'
  stable,added,names=m.base.split_added_functions(old+new);self.assertEqual(stable,old);self.assertEqual(added,new);self.assertEqual(names,m.base.ADDED_FUNCTIONS)
 def test_all_live_install_and_rollback_operations_reuse_existing_protected_adapter(self):
  self.assertIs(m.DuplexActivation.install_candidate,m.base.Activation.install_candidate)
  self.assertIs(m.DuplexActivation.restore_baseline,m.base.Activation.restore_baseline)
  self.assertIs(m.DuplexActivation.verify_preconditions,m.base.Activation.verify_preconditions)
  self.assertIs(m.DuplexActivation.protected_identity,m.base.Activation.protected_identity)

if __name__=='__main__':unittest.main()
