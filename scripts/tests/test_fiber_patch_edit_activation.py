import importlib.util,os,sys,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec=importlib.util.spec_from_file_location('direct',ROOT/'scripts/fiber-patch-edit-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class PatchEditActivationTest(unittest.TestCase):
    def test_exact_source_allowlist(self):
        self.assertEqual(m.review(Path(os.environ['FIBER_VISUAL_PREVIOUS_DIR']),Path(os.environ['FIBER_VISUAL_CANDIDATE_DIR'])),sorted(m.CHANGED))
    def test_cleanup_required_on_restore_clone(self):
        a=m.PatchEditActivation('123');a.state={'data':{'count':1},'checks':[]}
        with patch.object(a,'browser'),patch.object(a,'snapshot',return_value={'count':2}):
            with self.assertRaisesRegex(RuntimeError,'cleanup'):
                a.prepare_rehearsal_records('clone','db')
        self.assertEqual(a.state['checks'],[])
    def test_backend_only_guard(self):
        a=m.PatchEditActivation('123')
        self.assertTrue(a.backend_upgrade);self.assertFalse(a.migration_upgrade)
        self.assertIs(m.PatchEditActivation.install_candidate,m.base.Activation.install_candidate)
        self.assertIs(m.PatchEditActivation.protected_identity,m.base.Activation.protected_identity)

if __name__=='__main__':unittest.main()
