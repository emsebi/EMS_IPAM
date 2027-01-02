import importlib.util,os,sys,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec=importlib.util.spec_from_file_location('direct',ROOT/'scripts/fiber-cutpanel-activation.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class CutpanelActivationTest(unittest.TestCase):
    def test_exact_source_allowlist(self):
        old,new=os.environ.get('FIBER_VISUAL_PREVIOUS_DIR'),os.environ.get('FIBER_VISUAL_CANDIDATE_DIR')
        if not old or not new:self.skipTest('Exact archives supplied by workflow')
        self.assertEqual(m.review(Path(old),Path(new)),sorted(m.CHANGED))
    def test_nonempty_table_blocks_rollback(self):
        for count in (1,300,None):
            with self.assertRaisesRegex(RuntimeError,'refusing'):
                m.empty_for_rollback(count)
        m.empty_for_rollback(0)
    def test_rehearsal_cleanup_required(self):
        a=m.CutpanelActivation('123');a.state={'data':{'count':1},'checks':[]}
        with patch.object(a,'browser'),patch.object(a,'added_schema'),patch.object(a,'splice_count',side_effect=[0,1]):
            with self.assertRaisesRegex(RuntimeError,'refusing'):
                a.prepare_rehearsal_records('clone','db')
        self.assertEqual(a.state['checks'],[])
    def test_trigger_only_exclusion(self):
        raw=b'-- Name: ordinary; Type: TABLE; Schema: public; Owner: -\nCREATE TABLE unchanged();\n-- Name: fiber_planner_cut_side_claims fiber_cut_attachment_legacy_claim; Type: TRIGGER; Schema: public; Owner: -\nCREATE TRIGGER fiber_cut_attachment_legacy_claim;\n-- Name: unrelated; Type: TRIGGER; Schema: public; Owner: -\nCREATE TRIGGER other;\n'
        kept,added=m.split_local_trigger(raw)
        self.assertIn(b'CREATE TRIGGER other;',kept);self.assertNotIn(b'CREATE TRIGGER fiber_cut_attachment_legacy_claim;',kept)
        self.assertIn(b'CREATE TRIGGER fiber_cut_attachment_legacy_claim;',added)
    def test_module_and_protection_guards(self):
        a=m.CutpanelActivation('123')
        self.assertTrue(a.backend_upgrade);self.assertTrue(a.migration_upgrade)
        self.assertIs(m.CutpanelActivation.install_candidate,m.base.Activation.install_candidate)
        self.assertIs(m.CutpanelActivation.protected_identity,m.base.Activation.protected_identity)

if __name__=='__main__':unittest.main()
