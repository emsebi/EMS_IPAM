"""Linux-local deployment lock and durable app-transition fence.

No CLI, Docker/VM access, automatic repair or database operation. All callers for
one installation must use the same private directory on a local durable disk.
An unfinished transition blocks further applies until explicit, read-only
baseline recovery verification succeeds. This is not host power-loss proof.
"""
from copy import deepcopy
from dataclasses import asdict
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

from app_only_transition import AppBaseline, TransitionFailure, execute_app_transition, protected_snapshot


class JournalError(RuntimeError):
    """Fixed reason only; never expose paths, adapter errors or configuration."""


class JournalBlocked(JournalError):
    pass


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate field')
        result[key] = value
    return result


def _valid(record):
    if not isinstance(record, dict) or set(record) != {
            'version', 'id', 'status', 'phase', 'baseline', 'protected_sha256', 'outcome'}:
        return False
    baseline = record['baseline']
    if (type(record['version']) is not int or record['version'] != 1
            or not isinstance(record['id'], str) or not re.fullmatch('[0-9a-f]{32}', record['id'])
            or not isinstance(baseline, dict) or set(baseline) != {'image_id', 'configuration_sha256'}):
        return False
    for value, pattern in ((baseline['image_id'], 'sha256:[0-9a-f]{64}'),
                           (baseline['configuration_sha256'], '[0-9a-f]{64}'),
                           (record['protected_sha256'], '[0-9a-f]{64}')):
        if not isinstance(value, str) or not re.fullmatch(pattern, value):
            return False
    return ((record['status'] == 'pending' and record['phase'] in ('install-candidate', 'restore-baseline')
             and record['outcome'] is None)
            or (record['status'] == 'recovery_required' and record['phase'] == 'finished'
                and record['outcome'] == 'rollback_failed')
            or (record['status'] == 'complete' and record['phase'] == 'finished'
                and record['outcome'] in ('applied', 'rolled_back', 'recovered')))


def _private(fd, directory=False):
    info = os.fstat(fd)
    if (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != (0o700 if directory else 0o600)
            or not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
            or (not directory and info.st_nlink != 1)):
        raise JournalError('unsafe-state-storage')


class TransitionJournal:
    """Keep lock inode stable; never delete it to resolve a stale operation."""
    def __init__(self, directory):
        self.directory = Path(directory).absolute()
        self.directory_fd = self.lock_fd = None
        self.owner_pid = None

    def __enter__(self):
        if self.directory_fd is not None:
            raise JournalError('journal-already-open')
        try:
            # Resolve with dirfds and NOFOLLOW, including every ancestor. A
            # caller must supply a real path; symlinked state paths are refused.
            parts = self.directory.parts
            if '..' in parts or len(parts) < 2:
                raise JournalError('unsafe-state-storage')
            self.directory_fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
            for index, part in enumerate(parts[1:]):
                if index == len(parts) - 2:
                    try:
                        os.mkdir(part, 0o700, dir_fd=self.directory_fd)
                        os.fsync(self.directory_fd)
                    except FileExistsError:
                        pass
                next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.directory_fd)
                os.close(self.directory_fd)
                self.directory_fd = next_fd
            _private(self.directory_fd, directory=True)
            self.lock_fd = os.open('lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
                                   0o600, dir_fd=self.directory_fd)
            _private(self.lock_fd)
            try:
                fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise JournalBlocked('transition-busy') from None
            os.fsync(self.directory_fd)
            self.owner_pid = os.getpid()
            return self
        except BaseException as error:
            self.__exit__(None, None, None)
            if isinstance(error, (JournalError, KeyboardInterrupt, SystemExit)):
                raise
            raise JournalError('state-storage-unavailable') from None

    def __exit__(self, *unused):
        # Closing releases flock even after exceptions; a killed process releases
        # it in the kernel. The durable pending record, not a PID, fences retry.
        for name in ('lock_fd', 'directory_fd'):
            fd = getattr(self, name)
            if fd is not None:
                os.close(fd)
                setattr(self, name, None)

    def _require_lock(self):
        if self.lock_fd is None or self.owner_pid != os.getpid():
            raise JournalError('journal-lock-required')

    def read(self):
        self._require_lock()
        try:
            fd = os.open('journal.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=self.directory_fd)
        except FileNotFoundError:
            return None
        except OSError:
            raise JournalError('invalid-journal') from None
        try:
            with os.fdopen(fd, 'r', encoding='utf-8') as stream:
                _private(stream.fileno())
                if os.fstat(stream.fileno()).st_size > 16384:
                    raise ValueError('oversize')
                record = json.loads(stream.read(16385), object_pairs_hook=_pairs)
                if not _valid(record):
                    raise ValueError('invalid record')
                return record
        except (OSError, ValueError, JournalError):
            raise JournalError('invalid-journal') from None

    def write(self, record):
        self._require_lock()
        if not _valid(record):
            raise JournalError('invalid-journal-record')
        temporary = 'record-' + uuid.uuid4().hex
        try:
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=self.directory_fd)
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                json.dump(record, stream, sort_keys=True)
                stream.write('\n')
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, 'journal.json', src_dir_fd=self.directory_fd, dst_dir_fd=self.directory_fd)
            os.fsync(self.directory_fd)
        except OSError:
            raise JournalError('journal-write-failed') from None
        finally:
            try:
                os.unlink(temporary, dir_fd=self.directory_fd)
            except FileNotFoundError:
                pass
            except OSError:
                raise JournalError('journal-write-failed') from None

    def require_idle(self):
        record = self.read()
        if record and record['status'] != 'complete':
            raise JournalBlocked('recovery-verification-required')


class _JournalAdapter:
    def __init__(self, adapter, journal):
        self.adapter, self.journal = adapter, journal
        self.baseline = self.protected = self.record = None
        self.attempted = self.storage_failed = False

    def __getattr__(self, name):
        return getattr(self.adapter, name)

    def capture_baseline(self):
        self.baseline = self.adapter.capture_baseline()
        return self.baseline

    def protected_identity(self):
        value = self.adapter.protected_identity()
        if self.protected is None:
            self.protected = deepcopy(value)
        return value

    def persist(self):
        try:
            self.journal.write(self.record)
        except JournalError:
            self.storage_failed = True
            raise

    def install_candidate(self):
        # execute_app_transition has already validated this baseline/snapshot
        # and all preconditions. Persist before *any* app mutation is attempted.
        self.record = {'version': 1, 'id': uuid.uuid4().hex, 'status': 'pending',
                       'phase': 'install-candidate', 'baseline': asdict(self.baseline),
                       'protected_sha256': _digest(self.protected), 'outcome': None}
        self.persist()
        self.attempted = True
        return self.adapter.install_candidate()

    def restore_baseline(self, baseline):
        if not self.attempted:
            # Failure to persist the mutation fence means install never ran.
            return True
        self.record['phase'] = 'restore-baseline'
        try:
            self.persist()
        except JournalError:
            # The original durable install fence still blocks new applies.
            # Do not prevent in-process app recovery just because disk failed.
            pass
        return self.adapter.restore_baseline(baseline)

    def finish(self, report):
        if self.storage_failed:
            raise JournalError('journal-write-failed')
        if not self.attempted:
            return  # A preflight refusal did not mutate anything.
        self.record.update(status='recovery_required' if report['status'] == 'rollback_failed' else 'complete',
                           phase='finished', outcome=report['status'])
        self.persist()


def execute_journaled_transition(adapter, directory):
    """Lock before adapter access, fence mutations, preserve failure semantics."""
    with TransitionJournal(directory) as journal:
        journal.require_idle()
        wrapped = _JournalAdapter(adapter, journal)
        try:
            report = execute_app_transition(wrapped)
        except TransitionFailure as error:
            wrapped.finish(error.report)
            raise
        wrapped.finish(report)
        return report


def verify_pending_recovery(adapter, directory):
    """Explicit read-only recovery verification; never restore/retry anything.

    Caller supplies an adapter with independently retained data expectations.
    Only the pre-transition baseline is accepted. A candidate left running by a
    killed process is not accepted from health alone. No deletion/force flag.
    """
    with TransitionJournal(directory) as journal:
        record = journal.read()
        if not record or record['status'] == 'complete':
            raise JournalBlocked('no-pending-transition')
        baseline = AppBaseline(**record['baseline'])
        checks, errors = [], []
        for name, operation in (
            ('baseline-identity', lambda: adapter.verify_baseline_identity(baseline)),
            ('baseline-health', adapter.baseline_healthy),
            ('preserved-data', adapter.verify_preserved_data),
            ('protected-identity', lambda: _digest(protected_snapshot(adapter)) == record['protected_sha256']),
        ):
            try:
                if operation() is not True:
                    raise ValueError('unverified')
                checks.append(name)
            except (Exception, KeyboardInterrupt):
                errors.append(name)
        if errors:
            return {'status': 'recovery_required', 'checks': checks, 'failed_checks': errors}
        record.update(status='complete', phase='finished', outcome='recovered')
        journal.write(record)
        return {'status': 'recovered', 'checks': checks, 'failed_checks': []}
