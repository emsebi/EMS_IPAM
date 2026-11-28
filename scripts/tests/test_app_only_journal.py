import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app_only_journal import (JournalBlocked, JournalError, TransitionJournal,
                              execute_journaled_transition, verify_pending_recovery)
from app_only_transition import TransitionFailure
from test_app_only_transition import Adapter, OLD, NEW


class JournalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.state = self.root / 'state'

    def record(self):
        with TransitionJournal(self.state) as journal:
            return journal.read()

    def failed_recovery(self):
        adapter = Adapter()
        adapter.failures.update(candidate=False, restore=False)
        with self.assertRaises(TransitionFailure) as error:
            execute_journaled_transition(adapter, self.state)
        self.assertEqual(error.exception.report['status'], 'rollback_failed')
        self.assertEqual(self.record()['status'], 'recovery_required')
        return adapter

    def test_journal_methods_require_held_lock(self):
        journal = TransitionJournal(self.state)
        for operation in (journal.read, lambda: journal.write({})):
            with self.assertRaisesRegex(JournalError, 'journal-lock-required'):
                operation()
        self.assertFalse(self.state.exists())

    def test_success_and_repeated_rollback_capture_current_baseline(self):
        adapter = Adapter()
        self.assertEqual(execute_journaled_transition(adapter, self.state)['status'], 'applied')
        first = self.record()
        self.assertEqual(first['baseline']['image_id'], OLD.image_id)
        adapter.failures['candidate'] = False
        with self.assertRaises(TransitionFailure) as error:
            execute_journaled_transition(adapter, self.state)
        self.assertEqual(error.exception.report['status'], 'rolled_back')
        second = self.record()
        self.assertEqual(second['baseline']['image_id'], NEW.image_id)
        self.assertEqual(second['outcome'], 'rolled_back')
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(adapter.app, NEW)
        self.assertEqual(adapter.rows.count('acknowledged-new-write'), 2)

    def test_preflight_refusal_has_no_mutation_or_pending_record(self):
        adapter = Adapter(); adapter.failures['preconditions'] = False
        with self.assertRaises(TransitionFailure) as error:
            execute_journaled_transition(adapter, self.state)
        self.assertEqual(error.exception.report['status'], 'blocked')
        self.assertIsNone(self.record())
        self.assertNotIn('install', adapter.events)
        self.assertNotIn('restore', adapter.events)

    def test_lock_denies_even_adapter_reads_and_is_released_on_exception(self):
        adapter = Adapter()
        with TransitionJournal(self.state):
            with self.assertRaisesRegex(JournalBlocked, 'transition-busy'):
                execute_journaled_transition(adapter, self.state)
            self.assertEqual(adapter.events, [])
        self.assertEqual(execute_journaled_transition(adapter, self.state)['status'], 'applied')
        self.assertEqual((self.state / 'lock').stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.state / 'journal.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o700)

    def test_unverified_recovery_blocks_future_apply_without_adapter_access(self):
        self.failed_recovery()
        adapter = Adapter()
        with self.assertRaisesRegex(JournalBlocked, 'recovery-verification-required'):
            execute_journaled_transition(adapter, self.state)
        self.assertEqual(adapter.events, [])
        self.assertEqual(self.record()['status'], 'recovery_required')

    def test_explicit_recovery_is_read_only_and_requires_every_check(self):
        adapter = self.failed_recovery()
        for field, value in [('id', 'other'), ('image', 'other'), ('started_at', 'later'),
                             ('restarts', 1), ('running', False)]:
            original = adapter.protected['inert'][field]
            adapter.protected['inert'][field] = value
            self.assertEqual(verify_pending_recovery(adapter, self.state)['failed_checks'], ['protected-identity'])
            adapter.protected['inert'][field] = original
        adapter.failures.update(identity=False, health=None, data=RuntimeError('secret-value'))
        report = verify_pending_recovery(adapter, self.state)
        self.assertEqual(report['failed_checks'], ['baseline-identity', 'baseline-health', 'preserved-data'])
        self.assertIn('protected-identity', report['checks'])
        self.assertEqual(self.record()['status'], 'recovery_required')
        adapter.failures.clear(); adapter.events.clear()
        self.assertEqual(verify_pending_recovery(adapter, self.state)['status'], 'recovered')
        self.assertNotIn('install', adapter.events)
        self.assertNotIn('restore', adapter.events)
        self.assertEqual(adapter.rows, ['existing', 'acknowledged-new-write'])
        self.assertEqual(execute_journaled_transition(adapter, self.state)['status'], 'applied')

    def test_different_healthy_candidate_is_not_baseline_recovery(self):
        adapter = self.failed_recovery(); adapter.app = NEW; adapter.failures.clear()
        self.assertEqual(verify_pending_recovery(adapter, self.state)['failed_checks'], ['baseline-identity'])
        self.assertEqual(self.record()['status'], 'recovery_required')

    def test_journal_does_not_store_raw_adapter_errors_or_protected_details(self):
        adapter = self.failed_recovery()
        text = (self.state / 'journal.json').read_text()
        for sensitive in ('secret-value', 'container-id', 'image-id', 'started_at', 'acknowledged-new-write'):
            self.assertNotIn(sensitive, text)
        self.assertEqual(len(self.record()['protected_sha256']), 64)

    def test_storage_failure_before_fence_prevents_install_and_restore(self):
        adapter = Adapter()
        with patch.object(TransitionJournal, 'write', side_effect=JournalError('journal-write-failed')):
            with self.assertRaisesRegex(JournalError, 'journal-write-failed'):
                execute_journaled_transition(adapter, self.state)
        self.assertNotIn('install', adapter.events)
        self.assertNotIn('restore', adapter.events)
        self.assertEqual(adapter.app, OLD)

    def test_storage_failure_during_recovery_does_not_prevent_app_restore(self):
        adapter = Adapter(); adapter.failures['candidate'] = False
        write = TransitionJournal.write
        def fail_recovery(journal, record):
            if record['phase'] == 'restore-baseline':
                raise JournalError('journal-write-failed')
            return write(journal, record)
        with patch.object(TransitionJournal, 'write', fail_recovery):
            with self.assertRaisesRegex(JournalError, 'journal-write-failed'):
                execute_journaled_transition(adapter, self.state)
        self.assertEqual(adapter.app, OLD)
        self.assertIn('restore', adapter.events)
        self.assertEqual(self.record()['status'], 'pending')
        self.assertEqual(verify_pending_recovery(adapter, self.state)['status'], 'recovered')

    def test_terminal_write_failure_cannot_report_success_or_allow_next_apply(self):
        adapter = Adapter(); write = TransitionJournal.write
        def fail_complete(journal, record):
            if record['status'] == 'complete':
                raise JournalError('journal-write-failed')
            return write(journal, record)
        with patch.object(TransitionJournal, 'write', fail_complete):
            with self.assertRaisesRegex(JournalError, 'journal-write-failed'):
                execute_journaled_transition(adapter, self.state)
        self.assertEqual(adapter.app, NEW)
        self.assertEqual(self.record()['status'], 'pending')
        with self.assertRaises(JournalBlocked):
            execute_journaled_transition(Adapter(), self.state)

    def test_failed_atomic_replace_retains_previous_valid_journal(self):
        execute_journaled_transition(Adapter(), self.state)
        before = (self.state / 'journal.json').read_bytes()
        adapter = Adapter()
        with patch('app_only_journal.os.replace', side_effect=OSError('secret-value')):
            with self.assertRaises(JournalError) as error:
                execute_journaled_transition(adapter, self.state)
        self.assertNotIn('secret-value', str(error.exception))
        self.assertEqual((self.state / 'journal.json').read_bytes(), before)
        self.assertNotIn('install', adapter.events)
        self.assertEqual(sorted(p.name for p in self.state.iterdir()), ['journal.json', 'lock'])

    def test_file_fsync_failure_before_replace_prevents_mutation(self):
        adapter = Adapter(); real_fsync = os.fsync
        def fail_file(fd):
            import stat
            if stat.S_ISREG(os.fstat(fd).st_mode):
                raise OSError('secret-value')
            return real_fsync(fd)
        with patch('app_only_journal.os.fsync', fail_file):
            with self.assertRaises(JournalError):
                execute_journaled_transition(adapter, self.state)
        self.assertNotIn('install', adapter.events)
        self.assertIsNone(self.record())

    def test_corrupt_or_unknown_records_are_not_treated_as_empty(self):
        execute_journaled_transition(Adapter(), self.state)
        record = self.record()
        variants = ['{', '{}', json.dumps({**record, 'version': 2}),
                    json.dumps({**record, 'version': True}), json.dumps({**record, 'status': 'approved'}),
                    json.dumps({**record, 'outcome': 'rollback_failed'}),
                    json.dumps({**record, 'baseline': {'image_id': 'latest'}}),
                    json.dumps(record)[:-1] + ',"status":"complete"}', ' ' * 16385]
        for raw in variants:
            (self.state / 'journal.json').write_text(raw)
            adapter = Adapter()
            with self.assertRaisesRegex(JournalError, 'invalid-journal'):
                execute_journaled_transition(adapter, self.state)
            self.assertEqual(adapter.events, [])

    def test_symlink_hardlink_permissions_and_nonregular_storage_are_rejected(self):
        with TransitionJournal(self.state):
            pass
        alias = self.root / 'alias'; alias.symlink_to(self.state, target_is_directory=True)
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), alias)
        # Symlink in an ancestor is also rejected.
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), alias / 'child')
        self.state.chmod(0o755)
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), self.state)
        self.state.chmod(0o700)
        target = self.root / 'private'; target.write_text('secret-value'); target.chmod(0o600)
        journal = self.state / 'journal.json'; journal.symlink_to(target)
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), self.state)
        journal.unlink(); os.link(target, journal)
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), self.state)
        journal.unlink(); os.mkfifo(journal, 0o600)
        with self.assertRaises(JournalError):
            execute_journaled_transition(Adapter(), self.state)
        self.assertEqual(target.read_text(), 'secret-value')

    def test_no_pending_record_cannot_be_marked_recovered(self):
        with self.assertRaisesRegex(JournalBlocked, 'no-pending-transition'):
            verify_pending_recovery(Adapter(), self.state)
        execute_journaled_transition(Adapter(), self.state)
        with self.assertRaisesRegex(JournalBlocked, 'no-pending-transition'):
            verify_pending_recovery(Adapter(), self.state)

    def test_sigkill_releases_lock_but_durable_fence_blocks_retry(self):
        for stage in ('install', 'restore', 'before-finish'):
            with self.subTest(stage=stage):
                directory = self.root / stage
                process = subprocess.Popen([sys.executable, __file__, '--crash-worker', str(directory), stage],
                                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                try:
                    self.assertTrue(select.select([process.stdout], [], [], 10)[0], 'worker checkpoint timeout')
                    self.assertEqual(process.stdout.readline().strip(), 'checkpoint')
                    adapter = Adapter()
                    with self.assertRaisesRegex(JournalBlocked, 'transition-busy'):
                        execute_journaled_transition(adapter, directory)
                    self.assertEqual(adapter.events, [])
                    process.kill(); self.assertEqual(process.wait(timeout=5), -signal.SIGKILL)
                    with TransitionJournal(directory) as journal:
                        self.assertEqual(journal.read()['status'], 'pending')
                    with self.assertRaisesRegex(JournalBlocked, 'recovery-verification-required'):
                        execute_journaled_transition(adapter, directory)
                    # The worker wrote this simulated app state before SIGKILL;
                    # a new process must inspect/reconcile it, never just retry.
                    adapter.app = OLD if (directory / 'app-state').read_text() == 'old' else NEW
                    if stage != 'restore':
                        self.assertEqual(verify_pending_recovery(adapter, directory)['status'], 'recovery_required')
                    else:
                        self.assertEqual(verify_pending_recovery(adapter, directory)['status'], 'recovered')
                finally:
                    if process.poll() is None:
                        process.kill(); process.wait(timeout=5)
                    process.stdout.close(); process.stderr.close()


def crash_worker(directory, stage):
    state = Path(directory)
    adapter = Adapter()
    def checkpoint():
        with (state / 'app-state').open('w') as stream:
            stream.write('old' if adapter.app == OLD else 'new')
            stream.flush(); os.fsync(stream.fileno())
        print('checkpoint', flush=True)
        signal.pause()
    if stage == 'before-finish':
        from app_only_journal import _JournalAdapter
        with patch.object(_JournalAdapter, 'finish', lambda *args: checkpoint()):
            execute_journaled_transition(adapter, state)
    else:
        adapter.hooks[stage] = checkpoint
        if stage == 'restore':
            adapter.failures['candidate'] = False
        execute_journaled_transition(adapter, state)


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--crash-worker':
        crash_worker(sys.argv[2], sys.argv[3])
    else:
        unittest.main()
