import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('transport', Path(__file__).resolve().parents[1] / 'fiber-browser-package-transfer.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

DATA = b'synthetic deb bytes'
PIN = dict(Package='fonts-liberation', Version='1:2.1.5-3', Architecture='all',
           SHA256=hashlib.sha256(DATA).hexdigest(),
           Filename='pool/universe/f/fonts-liberation/fonts-liberation_2.1.5-3_all.deb',
           Size=str(len(DATA)))

class TestPackageTransfer(unittest.TestCase):
    def test_candidate_exact_not_hosted_latest(self):
        index = '\n\n'.join('\n'.join(k+': '+v for k,v in x.items())
                           for x in [dict(PIN, Version='1:3.0-1'), PIN])
        with patch.object(m,'run',side_effect=['  Candidate: 1:2.1.5-3\n',index]):
            self.assertEqual(m.local_record('fonts-liberation'), PIN)

    def test_manifest_validation_fail_closed(self):
        for bad in [dict(PIN, Filename='pool/../private.deb'), dict(PIN, Package='libc6'),
                    dict(PIN, SHA256='bad'), dict(PIN, Architecture='arm64'),
                    dict(PIN, Size='999999999')]:
            with self.assertRaises(RuntimeError):m.validated_record(bad)
        self.assertTrue(m.matches(PIN, DATA))
        self.assertFalse(m.matches(PIN, b'wrong'))

    def test_unmatched_candidate_does_not_extract(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td); supplied=p/'downloaded'; supplied.mkdir()
            (supplied/'manifest.json').write_text(json.dumps({'packages':[PIN],'snapshots':[]}))
            (supplied/Path(PIN['Filename']).name).write_bytes(DATA)
            with patch.object(m,'missing_packages',return_value=['fonts-liberation']), \
                 patch.object(m,'local_record',return_value=dict(PIN,Version='9.0')), \
                 patch.object(m,'run',return_value='amd64\n') as run:
                with self.assertRaisesRegex(RuntimeError,'candidate changed'):m.unpack(supplied,p/'private')
                self.assertEqual(run.call_args_list[0].args[0],['dpkg','--print-architecture'])
                self.assertEqual(run.call_count,1)

    def test_wrong_bytes_refused_before_dpkg(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td); supplied=p/'downloaded'; supplied.mkdir()
            (supplied/'manifest.json').write_text(json.dumps({'packages':[PIN],'snapshots':[]}))
            (supplied/Path(PIN['Filename']).name).write_bytes(b'x'*len(DATA))
            with patch.object(m,'missing_packages',return_value=['fonts-liberation']), \
                 patch.object(m,'local_record',return_value=PIN), \
                 patch.object(m,'run',return_value='amd64\n') as run:
                with self.assertRaisesRegex(RuntimeError,'verification failed'):m.unpack(supplied,p/'private')
                self.assertEqual(run.call_count,1)

    def test_reject_unauthorized_redirect(self):
        with self.assertRaisesRegex(RuntimeError,'Non-allowlisted'):
            m.OfficialOnly().redirect_request(None,None,302,'',{},'https://unknown.example/file')
if __name__ == '__main__':unittest.main()
