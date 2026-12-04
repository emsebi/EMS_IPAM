from dataclasses import replace
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app_only_mounts import AppMounts, BindMount
from app_only_sources import capture_mount_sources, SourceIdentityError


class SourceIdentityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.modules = self.root / 'retained modules'
        self.backups = self.root / 'backups'
        self.modules.mkdir(); self.backups.mkdir()
        self.file = self.modules / 'inert.txt'
        self.file.write_bytes(b'Original synthetic content')
        self.mounts = AppMounts((BindMount(str(self.modules), '/modules', True),
                                 BindMount(str(self.backups), '/backups', False)), ())

    def capture(self, mounts=None, **limits):
        return capture_mount_sources(mounts or self.mounts, **limits)

    def test_repeatable_order_independent_and_no_atime_mutation(self):
        for path in (self.modules, self.file, self.backups):
            os.utime(path, ns=(1000000000, path.stat().st_mtime_ns))
        before = {p: p.stat() for p in (self.modules, self.file, self.backups)}
        identity = self.capture()
        self.assertEqual(self.capture(replace(self.mounts, binds=tuple(reversed(self.mounts.binds)))), identity)
        for path, info in before.items():
            self.assertEqual(path.stat().st_atime_ns, info.st_atime_ns)
            self.assertEqual(path.stat().st_mtime_ns, info.st_mtime_ns)
            self.assertEqual(path.stat().st_ctime_ns, info.st_ctime_ns)
        self.assertNotIn(str(self.root), repr(identity))

    def test_same_size_content_change_with_restored_mtime_is_detected(self):
        before = self.capture(); info = self.file.stat()
        self.file.write_bytes(b'X' * info.st_size)
        os.utime(self.file, ns=(info.st_atime_ns, info.st_mtime_ns))
        self.assertNotEqual(self.capture(), before)

    def test_identical_bytes_at_a_replaced_inode_are_not_the_same_source(self):
        before = self.capture(); info = self.file.stat()
        replacement = self.root / 'replacement'
        replacement.write_bytes(self.file.read_bytes())
        os.utime(replacement, ns=(info.st_atime_ns, info.st_mtime_ns))
        replacement.replace(self.file)
        self.assertNotEqual(self.capture(), before)

    def test_mode_change_and_new_or_removed_readonly_files_are_detected(self):
        before = self.capture()
        self.file.chmod(0o600)
        self.assertNotEqual(self.capture(), before)
        before = self.capture(); extra = self.modules / 'added'; extra.write_bytes(b'new')
        self.assertNotEqual(self.capture(), before)
        before = self.capture(); extra.unlink()
        self.assertNotEqual(self.capture(), before)

    def test_writable_backup_contents_may_change_but_root_replacement_is_detected(self):
        before = self.capture()
        (self.backups / 'acknowledged').write_bytes(b'new acknowledged backup data')
        (self.backups / 'not-traversed').symlink_to('/not-a-retained-source')
        self.assertEqual(self.capture(), before)
        self.backups.rename(self.root / 'old-backups'); self.backups.mkdir()
        self.assertNotEqual(self.capture(), before)

    def test_symlink_sources_ancestors_and_nested_entries_are_rejected(self):
        for kind in ('root', 'parent', 'child'):
            with self.subTest(kind=kind):
                link = self.root / 'link'
                link.symlink_to(self.modules if kind == 'root' else self.root, target_is_directory=True)
                try:
                    if kind == 'child':
                        child = self.modules / 'link'; child.symlink_to(self.file)
                        try:
                            with self.assertRaises(SourceIdentityError): self.capture()
                        finally: child.unlink()
                    else:
                        source = link if kind == 'root' else link / self.modules.name
                        mounts = replace(self.mounts, binds=(replace(self.mounts.binds[0], source=str(source)),))
                        with self.assertRaises(SourceIdentityError): self.capture(mounts)
                finally: link.unlink()

    def test_missing_fifo_and_hardlinked_readonly_files_fail_without_blocking(self):
        mounts = AppMounts((BindMount(str(self.root / 'missing'), '/modules', True),), ())
        with self.assertRaises(SourceIdentityError): self.capture(mounts)
        extra = self.modules / 'extra'; os.mkfifo(extra)
        with self.assertRaises(SourceIdentityError): self.capture()
        extra.unlink(); os.link(self.file, extra)
        with self.assertRaises(SourceIdentityError): self.capture()

    def test_explicit_bounds_reject_oversized_deep_or_populous_sources(self):
        with self.assertRaises(SourceIdentityError): self.capture(max_bytes=2)
        with self.assertRaises(SourceIdentityError): self.capture(max_entries=1)
        directory = self.modules / 'a' / 'b'; directory.mkdir(parents=True)
        with self.assertRaises(SourceIdentityError): self.capture(max_depth=1)

    def test_readonly_file_mount_is_supported_without_rewriting_content(self):
        mounts = AppMounts((BindMount(str(self.file), '/retained.conf', True),), ())
        before = self.file.read_bytes()
        self.assertEqual(self.capture(mounts), self.capture(mounts))
        self.assertEqual(self.file.read_bytes(), before)

    def test_file_change_during_read_is_rejected(self):
        read = os.read; changed = False
        def race(fd, size):
            nonlocal changed
            data = read(fd, size)
            if not changed:
                changed = True
                self.file.write_bytes(b'Changed while reading')
            return data
        with patch('app_only_sources.os.read', race), self.assertRaises(SourceIdentityError): self.capture()

    def test_path_replacement_during_read_is_rejected_even_with_open_descriptor(self):
        read = os.read; changed = False
        def race(fd, size):
            nonlocal changed
            data = read(fd, size)
            if not changed:
                changed = True
                self.modules.rename(self.root / 'original-object')
                self.modules.mkdir(); (self.modules / 'inert.txt').write_bytes(b'Original synthetic content')
            return data
        with patch('app_only_sources.os.read', race), self.assertRaises(SourceIdentityError): self.capture()

    def test_access_errors_are_redacted_and_never_fall_back_to_atime_changing_open(self):
        with patch('app_only_sources.os.open', side_effect=PermissionError('SECRET /private/path')):
            with self.assertRaises(SourceIdentityError) as caught: self.capture()
        self.assertEqual(str(caught.exception), 'Retained app source identity unavailable or unsafe')
        self.assertIsNone(caught.exception.__cause__)


if __name__ == '__main__':
    unittest.main()
