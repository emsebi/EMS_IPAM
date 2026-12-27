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
spec=importlib.util.spec_from_file_location('visual_activation',Path(__file__).resolve().parents[1]/'fiber-visual-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class VisualUpgradeTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.old=Path(self.temp.name)/'old';self.new=Path(self.temp.name)/'new'
  for folder in ['public','backend','migrations']:(self.old/folder).mkdir(parents=True)
  for f in m.CHANGED-{'module.json'}-m.ADDED:(self.old/f).write_text('old '+f)
  (self.old/'backend/index.mjs').write_text('frozen backend');(self.old/'migrations/013.sql').write_text('frozen migration')
  (self.old/'module.json').write_text(json.dumps({'id':'fiber-planner','version':'0.13.0-lab.1','enabled':True,'permissions':['view','edit']}))
  shutil.copytree(self.old,self.new)
  for f in m.CHANGED-{'module.json'}:(self.new/f).write_text('new '+f)
  (self.new/'module.json').write_text((self.new/'module.json').read_text().replace('0.13.0-lab.1','0.13.1-lab.1'))
 def bound(self):
  return patch.multiple(m,PREVIOUS=m.base.module_tree(self.old),CANDIDATE=m.base.module_tree(self.new))
 def test_exact_reviewed_public_upgrade_with_unchanged_backend_and_schema(self):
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
   with self.bound(),self.assertRaisesRegex(RuntimeError,'Backend, migrations'):m.review(self.old,self.new)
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
  a=m.VisualActivation('123')
  with patch.object(m.base,'node',return_value={'sentinel':True}) as node:
   self.assertEqual(a.snapshot('clone'),{'sentinel':True});self.assertTrue(node.call_args.args[1].startswith('const includeFiber=true;'))
  self.assertFalse(a.migration_upgrade);self.assertEqual(a.source,m.SOURCE)
 def test_browser_failure_is_inside_journaled_candidate_verification(self):
  a=m.VisualActivation('123')
  with patch.object(m.base.Activation,'verify_candidate',return_value=True),patch.object(a,'browser',side_effect=RuntimeError('failed')),patch.object(a,'verify_preserved_data') as preserved:
   with self.assertRaises(RuntimeError):a.verify_candidate()
   preserved.assert_not_called()
 def test_rehearsal_requires_fixture_cleanup_to_exact_baseline(self):
  a=m.VisualActivation('123');a.state={'data':{'count':1},'checks':[]}
  with patch.object(a,'browser'),patch.object(a,'snapshot',return_value={'count':2}):
   with self.assertRaisesRegex(RuntimeError,'restore all records'):a.prepare_rehearsal_records('clone','db')
  self.assertEqual(a.state['checks'],[])
 def test_all_live_install_and_rollback_operations_reuse_existing_protected_adapter(self):
  self.assertIs(m.VisualActivation.install_candidate,m.base.Activation.install_candidate)
  self.assertIs(m.VisualActivation.restore_baseline,m.base.Activation.restore_baseline)
  self.assertIs(m.VisualActivation.verify_preconditions,m.base.Activation.verify_preconditions)
  self.assertIs(m.VisualActivation.protected_identity,m.base.Activation.protected_identity)

if __name__=='__main__':unittest.main()
