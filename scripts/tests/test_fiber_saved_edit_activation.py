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
spec=importlib.util.spec_from_file_location('saved_edit_activation',Path(__file__).resolve().parents[1]/'fiber-saved-edit-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class SavedEditUpgradeTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.old=Path(self.temp.name)/'old';self.new=Path(self.temp.name)/'new'
  for folder in ['public','backend','migrations']:(self.old/folder).mkdir(parents=True)
  for f in m.CHANGED-{'module.json'}-m.ADDED:(self.old/f).write_text('old '+f)
  (self.old/'backend/index.mjs').write_text('frozen backend');(self.old/'migrations/014.sql').write_text('frozen migration')
  (self.old/'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.16.0-lab.1','enabled':True,'permissions':['view','edit']}))
  shutil.copytree(self.old,self.new)
  for f in m.CHANGED-{'module.json'}:(self.new/f).write_text('new '+f)
  (self.new/'module.json').write_text((self.new/'module.json').read_text().replace('0.16.0-lab.1','0.17.0-lab.1'))
 def bound(self):
  return patch.multiple(m,PREVIOUS=m.base.module_tree(self.old),CANDIDATE=m.base.module_tree(self.new))
 def test_exact_reviewed_backend_upgrade_with_unchanged_schema(self):
  with self.bound():self.assertEqual(m.review(self.old,self.new),sorted(m.CHANGED))
 def test_unreviewed_bytes_refuse_even_when_file_is_ui(self):
  with self.bound():
   (self.new/'public/visual-connections-ui.mjs').write_text('unexpected change')
   with self.assertRaisesRegex(RuntimeError,'Candidate'):m.review(self.old,self.new)
 def test_old_baseline_mismatch_stops(self):
  with self.bound():
   (self.old/'backend/index.mjs').write_text('different installation')
   with self.assertRaisesRegex(RuntimeError,'Installed'):m.review(self.old,self.new)
 def test_other_backend_and_migration_rejected_even_if_digest_constants_were_updated(self):
  for f in ['backend/index.mjs','migrations/014.sql']:
   old=(self.new/f).read_text();(self.new/f).write_text('changed')
   with self.bound(),self.assertRaisesRegex(RuntimeError,'Unreviewed backend, migrations'):m.review(self.old,self.new)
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
  a=m.SavedEditActivation('123')
  with patch.object(m.base,'node',return_value={'sentinel':True}) as node:
   self.assertEqual(a.snapshot('clone'),{'sentinel':True});self.assertTrue(node.call_args.args[1].startswith('const includeFiber=true;'))
  self.assertFalse(a.migration_upgrade);self.assertTrue(a.backend_upgrade);self.assertEqual(a.source,m.SOURCE)
  self.assertEqual(a.upgrade_flags(),{'ui_only_upgrade':False,'additive_migration_upgrade':False,'backend_module_upgrade':True})
  self.assertTrue(m.base.Activation('124',upgrade=True).upgrade_flags()['ui_only_upgrade'])
 def test_browser_failure_is_inside_journaled_candidate_verification(self):
  a=m.SavedEditActivation('123')
  with patch.object(m.base.Activation,'verify_candidate',return_value=True),patch.object(a,'browser',side_effect=RuntimeError('failed')),patch.object(a,'verify_preserved_data') as preserved:
   with self.assertRaises(RuntimeError):a.verify_candidate()
   preserved.assert_not_called()
 def test_rehearsal_requires_owned_records_for_real_restart_and_rollback(self):
  a=m.SavedEditActivation('123');a.state={'data':{'count':1},'checks':[]}
  with patch.object(a,'browser'),patch.object(a,'snapshot',return_value={'count':1}):
   with self.assertRaisesRegex(RuntimeError,'not retained'):a.prepare_rehearsal_records('clone','db')
  self.assertEqual(a.state['checks'],[])
 def test_all_live_install_and_rollback_operations_reuse_existing_protected_adapter(self):
  self.assertIs(m.SavedEditActivation.install_candidate,m.base.Activation.install_candidate)
  self.assertIs(m.SavedEditActivation.restore_baseline,m.base.Activation.restore_baseline)
  self.assertIs(m.SavedEditActivation.verify_preconditions,m.base.Activation.verify_preconditions)
  self.assertIs(m.SavedEditActivation.protected_identity,m.base.Activation.protected_identity)
 def test_owned_clone_cleanup_must_be_confirmed_and_cannot_use_broad_label(self):
  with patch.object(m.base,'command',return_value=b'') as command:
   m.base.assert_owned_clone_removed('ems-fiber-check-0123456789ab')
   self.assertEqual(command.call_count,2)
   with self.assertRaises(RuntimeError):m.base.assert_owned_clone_removed('ems-ipam')
   self.assertEqual(command.call_count,2)
  for responses in ([b'leftover-container'],[b'',b'leftover-network']):
   with patch.object(m.base,'command',side_effect=responses),self.assertRaisesRegex(RuntimeError,'cleanup not confirmed'):
    m.base.assert_owned_clone_removed('ems-fiber-check-0123456789ab')

if __name__=='__main__':unittest.main()
