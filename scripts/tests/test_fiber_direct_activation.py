import importlib.util,os,sys,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec=importlib.util.spec_from_file_location('direct',ROOT/'scripts/fiber-direct-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class DirectActivationTest(unittest.TestCase):
    def test_exact_source_allowlist(self):
        self.assertEqual(m.review(Path(os.environ['FIBER_VISUAL_PREVIOUS_DIR']),Path(os.environ['FIBER_VISUAL_CANDIDATE_DIR'])),sorted(m.CHANGED))
    def test_nonempty_or_unknown_cannot_downgrade(self):
        a=m.DirectActivation('123')
        for result in ({'count':1},{'count':None},{}, {'count':False}):
            with patch.object(m.base,'node',return_value=result),patch.object(m.base.Activation,'restore_baseline') as restore:
                with self.assertRaisesRegex(RuntimeError,'refuse incompatible'):
                    a.restore_baseline(None)
                restore.assert_not_called()
        with patch.object(m.base,'node',return_value={'count':0}),patch.object(m.base.Activation,'restore_baseline',return_value=True) as restore:
            self.assertTrue(a.restore_baseline(None));restore.assert_called_once()
    def test_cleanup_required_on_restore_clone(self):
        a=m.DirectActivation('123');a.state={'data':{'count':1},'checks':[]}
        with patch.object(a,'no_direct_records',return_value=True),patch.object(a,'browser'),patch.object(a,'snapshot',return_value={'count':2}):
            with self.assertRaisesRegex(RuntimeError,'cleanup'):
                a.prepare_rehearsal_records('clone','db')
        self.assertEqual(a.state['checks'],[])
    def test_backend_change_guard(self):
        a=m.DirectActivation('123')
        self.assertTrue(a.backend_upgrade);self.assertFalse(a.migration_upgrade)
        self.assertIs(m.DirectActivation.install_candidate,m.base.Activation.install_candidate)
        self.assertIs(m.DirectActivation.protected_identity,m.base.Activation.protected_identity)

if __name__=='__main__':unittest.main()
