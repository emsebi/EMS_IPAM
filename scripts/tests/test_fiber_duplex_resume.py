import importlib.util
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
spec=importlib.util.spec_from_file_location('resume',Path(__file__).resolve().parents[1]/'fiber-duplex-resume.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class ResumeTests(unittest.TestCase):
    def valid(self):
        return dict.fromkeys(m.GUARDS,True)
    def test_reuse_exact_preparation(self):
        self.assertEqual(m.decide(self.valid()),'reuse')
    def test_only_row_drift_rehearses(self):
        self.assertEqual(m.decide(dict(self.valid(),stored_rows_and_ledger=False)),'refresh')
    def test_no_other_guard_can_be_relaxed(self):
        for key in m.GUARDS-{'stored_rows_and_ledger'}:
            with self.subTest(key=key):
                self.assertEqual(m.decide(dict(self.valid(),**{key:False})),'blocked')
                self.assertEqual(m.decide(dict(self.valid(),stored_rows_and_ledger=False,**{key:False})),'blocked')
    def test_unknown_or_error_never_refreshes(self):
        for key in m.GUARDS:
            for unknown in (None,1,{'error_type':'TimeoutExpired'}):
                with self.subTest(key=key,unknown=unknown):
                    self.assertEqual(m.decide(dict(self.valid(),**{key:unknown})),'blocked')
    def test_missing_or_extra_guard_blocks(self):
        missing=self.valid();del missing['backup']
        self.assertEqual(m.decide(missing),'blocked')
        self.assertEqual(m.decide(dict(self.valid(),unexpected=True)),'blocked')

if __name__=='__main__':unittest.main()
