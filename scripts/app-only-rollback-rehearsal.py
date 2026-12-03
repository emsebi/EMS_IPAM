#!/usr/bin/env python3
"""Disposable Docker rehearsal, never a VM deployment tool.

All containers/networks are newly named and owner-labelled, with no host ports,
no live mounts, no RADIUS modules, and no external device connections. The frozen
component is an inert sentinel, not RADIUS. Its result cannot prove live safety.
"""
import argparse
from dataclasses import replace
import hashlib
import json
import os
import select
import signal
from pathlib import Path
import subprocess
import tempfile
import time
import uuid
from app_only_transition import AppBaseline, TransitionFailure, canonical_environment
from app_only_mounts import AppMounts, BindMount, capture_app_mounts
from app_only_sources import capture_mount_sources

from app_only_journal import (JournalBlocked, TransitionJournal, execute_journaled_transition,
                              verify_pending_recovery)

BASELINE_SHA = 'f3995f6f75a258d63e6f93ec252825799e7a8de2'
LABEL = 'ems.app-only-rehearsal'
TABLES = ('companies', 'routing_domains', 'address_spaces', 'prefixes', 'hosts',
          'users', 'user_company_access', 'user_space_access', 'user_module_access',
          'personnel', 'company_contacts', 'company_connections', 'frozen_fixture_guard')


def command(*args, data=None, timeout=180):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        # Never include environment values, SQL rows, a dump or Docker inspect in logs.
        raise RuntimeError('Command failed: ' + ' '.join(args[:3]))
    return result.stdout


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


class Rehearsal:
    def __init__(self, baseline, candidate, evidence):
        self.baseline, self.candidate, self.evidence = baseline, candidate, evidence
        self.owner = uuid.uuid4().hex
        self.prefix = 'ems-rollback-test-' + self.owner
        self.app, self.db, self.frozen = [self.prefix + '-' + x for x in ('app', 'db', 'frozen')]
        self.net = self.prefix + '-net'
        self.old_image, self.new_image = [self.prefix + ':' + x for x in ('baseline', 'candidate')]
        self.report = {'status': 'running', 'baseline_sha': BASELINE_SHA,
                       'candidate_sha': command('git', '-C', str(candidate), 'rev-parse', 'HEAD').decode().strip(),
                       'environment': 'disposable Docker; inert frozen sentinel, no RADIUS service',
                       'deployed_sha': None, 'vm_acceptance': 'not tested', 'checks': []}
        self.phase = 'initialization'
        self.protected = None
        self.backup_verified = False
        self.backup_state = None
        self.expected_rows = self.expected_ledger = None
        self.expect_colors_off = False
        self.report['transitions'] = []
        self.report['backups'] = []
        self.app_configurations = {}
        self.app_mount_inventory = {}
        self.app_source_identity = {}
        self.report['baseline_identity_mismatches'] = []

    def check(self, name):
        self.report['checks'].append(name)
        print('PASS ' + name, flush=True)

    def inspect(self, kind, name):
        return json.loads(command('docker', kind, 'inspect', name))[0]

    def owned(self, kind, name):
        obj = self.inspect(kind, name)
        labels = obj.get('Config', {}).get('Labels') if kind in ('container', 'image') else obj.get('Labels')
        require((labels or {}).get(LABEL) == self.owner, 'Refusing to mutate a resource not owned by this rehearsal')
        return obj

    def remove_app(self):
        self.owned('container', self.app)
        command('docker', 'rm', '-f', '-v', self.app)

    def remove_app_if_present(self):
        if subprocess.run(['docker', 'container', 'inspect', self.app],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            self.remove_app()

    def app_baseline(self):
        obj = self.owned('container', self.app)
        # Hash only reproducible launch configuration, never emit Env/credentials.
        # Hostname, assigned IP, container ID and start time change on recreation.
        config = {k: obj['Config'].get(k) for k in ('Cmd', 'Entrypoint', 'Env', 'User', 'WorkingDir', 'ExposedPorts', 'Volumes', 'Labels')}
        config['Env'] = canonical_environment(config['Env'])
        host = {k: obj['HostConfig'].get(k) for k in ('Binds', 'Mounts', 'Tmpfs', 'ReadonlyRootfs', 'CapDrop',
                'CapAdd', 'SecurityOpt', 'NetworkMode', 'PortBindings', 'RestartPolicy')}
        fields = {**{'config.' + k: v for k, v in config.items()}, **{'host.' + k: v for k, v in host.items()}}
        mounts = capture_app_mounts(obj, {'/empty-modules': True, '/backups': False}, {'/tmp'})
        fields['resolved.mounts'] = mounts.fingerprint()
        sources = capture_mount_sources(mounts)
        fields['retained.sources'] = sources.fingerprint
        digest = hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()
        self.app_mount_inventory[digest] = mounts
        self.app_source_identity[digest] = sources
        self.app_configurations[digest] = fields
        return AppBaseline(obj['Image'], digest)

    def verify_mount_sources(self, baseline):
        key = baseline.configuration_sha256
        require(capture_mount_sources(self.app_mount_inventory[key]) == self.app_source_identity[key],
                'Retained app source changed')
        return True

    def preserved_data(self):
        return (all(p.read_bytes() == value for p, value in self.fixture_files.items())
                and self.snapshot() == self.expected_rows and self.ledger() == self.expected_ledger
                and (not self.expect_colors_off
                     or self.sql('SELECT bool_and(NOT inherit_color_to_children) FROM prefixes;') == 't'))

    def identity(self, name):
        obj = self.owned('container', name)
        return {k: v for k, v in [('id', obj['Id']), ('image', obj['Image']),
                ('started_at', obj['State']['StartedAt']), ('restarts', obj['RestartCount']),
                ('running', obj['State']['Running'])]}

    def assert_protected(self):
        require(self.protected == {n: self.identity(n) for n in (self.db, self.frozen)},
                'Protected component identity or running state changed')

    def sql(self, sql, database='rehearsal'):
        return command('docker', 'exec', '-i', self.db, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1',
                       '-U', 'rehearsal', '-d', database, data=sql.encode()).decode().strip()

    def snapshot(self, database='rehearsal', include_additive=False):
        # Preserve full rows (including archived values, hashes, IDs and timestamps).
        # Only the explicitly additive IPAM column is excluded from old-row comparison.
        pairs = ','.join("'%s',(SELECT COALESCE(jsonb_agg(r ORDER BY r::text),'[]'::jsonb) FROM "
                         "(SELECT to_jsonb(t)%s AS r FROM %s t) q)" %
                         (table, "-'inherit_color_to_children'" if table == 'prefixes' and not include_additive else '', table)
                         for table in TABLES)
        return json.loads(self.sql('SELECT jsonb_build_object(' + pairs + ');', database))

    def ledger(self, database='rehearsal'):
        return json.loads(self.sql("SELECT jsonb_object_agg(module_id || '/' || version, checksum) FROM schema_migrations;", database))

    def current_backup_state(self, database='rehearsal'):
        return {'rows': self.snapshot(database, include_additive=True), 'ledger': self.ledger(database)}

    def prepare_backup(self, case):
        self.phase = 'backup and isolated restore before ' + case
        self.backup_verified = False
        self.assert_protected()
        before = self.current_backup_state()
        dump = self.temp / 'baseline.dump'
        dump.write_bytes(command('docker', 'exec', self.db, 'pg_dump', '-Fc', '-U', 'rehearsal', '-d', 'rehearsal'))
        require(dump.stat().st_size > 0, 'Empty backup')
        digest = hashlib.sha256(dump.read_bytes()).hexdigest()
        # Both databases belong to this disposable owned test container. The
        # running app database is never restored, dropped or replaced.
        self.owned('container', self.db)
        command('docker', 'exec', self.db, 'dropdb', '--if-exists', '-U', 'rehearsal', 'restored')
        command('docker', 'exec', self.db, 'createdb', '-U', 'rehearsal', 'restored')
        command('docker', 'exec', '-i', self.db, 'pg_restore', '--exit-on-error', '-U', 'rehearsal', '-d', 'restored', data=dump.read_bytes())
        require(self.current_backup_state('restored') == before, 'Restored complete rows or ledger differs')
        require(self.current_backup_state() == before, 'Data changed while preparing backup')
        self.assert_protected()
        self.backup_state, self.backup_verified = before, True
        self.report['backup_sha256'] = digest
        self.report['backups'].append({'case': case, 'sha256': digest, 'restored_and_compared': True})
        self.check('current backup restored with complete rows, grants, color values and ledger before ' + case)

    def health(self):
        try:
            payload = command('docker', 'exec', self.app, 'node', '-e',
                              "fetch('http://127.0.0.1:8080/health',{signal:AbortSignal.timeout(1500)})"
                              ".then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())})"
                              ".catch(()=>process.exit(1))", timeout=5)
            obj = json.loads(payload)
            return obj.get('ok') is True and obj.get('database') == 'ready' and obj.get('modules') == []
        except (RuntimeError, subprocess.TimeoutExpired, ValueError):
            return False

    def wait_health(self, attempts=45):
        for _ in range(attempts):
            if self.health():
                return True
            time.sleep(1)
        return False

    def start_app(self, image, mounts, broken=False, wrong_config=False):
        args = ['docker', 'run', '-d', '--name', self.app, '--label', LABEL + '=' + self.owner,
                '--network', self.net, '--read-only', '--cap-drop', 'ALL',
                '--security-opt', 'no-new-privileges:true', *mounts.docker_arguments(), '-e', 'PGHOST=' + self.db,
                '-e', 'PGUSER=rehearsal', '-e', 'PGPASSWORD=Synthetic-Database-Only', '-e', 'PGDATABASE=rehearsal',
                '-e', 'EMS_ADMIN_USERNAME=rehearsal-admin', '-e', 'EMS_ADMIN_PASSWORD=Synthetic-Admin-Only',
                '-e', 'EMS_MODULES_DIR=/empty-modules', '-e', 'BACKUP_DIR=/backups']
        if wrong_config:
            args += ['-e', 'EMS_REHEARSAL_RUNTIME_MARKER=wrong']
        args += [image]
        if broken:
            # Real unhealthy process in the candidate image; no synthetic success stub.
            args += ['node', '-e', "require('http').createServer((q,r)=>{r.writeHead(503);r.end('unhealthy')}).listen(8080)"]
        command(*args)

    def verify_candidate_files(self):
        root = self.candidate / 'docker-app'
        paths = sorted(str(p.relative_to(root)) for d in ('public', 'server')
                       for p in (root / d).rglob('*') if p.is_file())
        actual = command('docker', 'exec', self.app, 'find', '/app/public', '/app/server', '-type', 'f', '-print0')
        require(set(p.decode().removeprefix('/app/') for p in actual.split(b'\0') if p) == set(paths),
                'Candidate file inventory differs')
        paths += ['package.json', 'package-lock.json']
        hashes = command('docker', 'exec', self.app, 'sha256sum', '--', *('/app/' + p for p in paths)).decode().splitlines()
        require(len(hashes) == len(paths), 'Candidate file hash count differs')
        for rel, line in zip(paths, hashes):
            require(line.split()[0] == hashlib.sha256((root / rel).read_bytes()).hexdigest(), 'Candidate file hash differs')
        served = command('docker', 'exec', self.app, 'node', '-e',
                         "fetch('http://127.0.0.1:8080/ipam-import-format.mjs').then(async r=>{"
                         "if(!r.ok)process.exit(1);process.stdout.write(Buffer.from(await r.arrayBuffer()))})")
        require(served == (root / 'public/ipam-import-format.mjs').read_bytes(), 'Served Import classifier differs')
        self.report['verified_candidate_files'] = len(paths)

    def run(self, temp):
        self.temp = temp
        # Synthetic files only. Sources intentionally are not LIVE/modules or
        # a candidate checkout. Replacements must use the observed inventory.
        self.module_path = temp / 'installed elsewhere' / 'retained-modules'
        self.backup_path = temp / 'persistent-backups'
        self.alternate_modules = temp / 'wrong-but-identical-modules'
        self.fixture_files = {}
        for directory in (self.module_path, self.backup_path, self.alternate_modules):
            directory.mkdir(parents=True)
            directory.chmod(0o777 if directory == self.backup_path else 0o755)
            marker = directory / 'synthetic-preserved.txt'
            marker.write_bytes(b'Synthetic preserved mount data. No module or credential.\n')
            self.fixture_files[marker] = marker.read_bytes()
        self.initial_mounts = AppMounts((BindMount(str(self.module_path), '/empty-modules', True),
                                        BindMount(str(self.backup_path), '/backups', False)),
                                       (('/tmp', 'size=64m,mode=1777'),))
        self.journal_directory = temp / 'app-transition-state'
        self.report['journal_checks'] = []
        require(command('git', '-C', str(self.baseline), 'rev-parse', 'HEAD').decode().strip() == BASELINE_SHA,
                'Baseline must be the explicitly pinned former app source')
        command('docker', 'info')
        for kind, name in [('container', x) for x in (self.app, self.db, self.frozen)] + [('network', self.net)]:
            existing = subprocess.run(['docker', kind, 'inspect', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            require(existing.returncode != 0, 'Refusing an existing resource name')
        self.phase = 'build only disposable app images'
        for source, image in [(self.baseline, self.old_image), (self.candidate, self.new_image)]:
            command('docker', 'build', '--label', LABEL + '=' + self.owner, '-t', image, str(source / 'docker-app'), timeout=600)
        command('docker', 'pull', 'postgres:16-alpine')
        command('docker', 'network', 'create', '--internal', '--label', LABEL + '=' + self.owner, self.net)
        command('docker', 'run', '-d', '--name', self.db, '--label', LABEL + '=' + self.owner, '--network', self.net,
                '--tmpfs', '/var/lib/postgresql/data:rw,size=512m', '-e', 'POSTGRES_USER=rehearsal',
                '-e', 'POSTGRES_DB=rehearsal', '-e', 'POSTGRES_PASSWORD=Synthetic-Database-Only', 'postgres:16-alpine')
        command('docker', 'run', '-d', '--name', self.frozen, '--label', LABEL + '=' + self.owner, '--network', 'none',
                '--read-only', '--cap-drop', 'ALL', '--entrypoint', 'sh', 'postgres:16-alpine',
                '-c', 'while :; do sleep 3600; done')
        self.phase = 'start baseline and seed synthetic rows'
        self.start_app(self.old_image, self.initial_mounts)
        require(self.wait_health(), 'Baseline health failed')
        self.sql("""UPDATE app_settings SET value='{"enabled":false}'::jsonb WHERE key='backup';
          INSERT INTO companies(id,name) VALUES('test-company','Synthetic rollback company');
          INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('test-space','test-company','Synthetic LAN','192.0.2.0/24');
          INSERT INTO prefixes(id,space_id,cidr,name,color) VALUES('test-prefix','test-space','192.0.2.0/25','Legacy white','#ffffff');
          INSERT INTO hosts(id,space_id,ip,name,mac) VALUES('test-host','test-space','192.0.2.7','Synthetic host','02:00:00:00:00:07');
          INSERT INTO users(id,username,password_hash,role) VALUES('test-reader','synthetic-reader','not-a-real-password-hash','viewer');
          INSERT INTO user_space_access(user_id,space_id) VALUES('test-reader','test-space');
          INSERT INTO user_module_access(user_id,module_id) VALUES('test-reader','ipam');
          CREATE TABLE frozen_fixture_guard(id text PRIMARY KEY,payload jsonb NOT NULL);
          INSERT INTO frozen_fixture_guard VALUES('inert-sentinel','{"must":"remain byte-identical","value":42}');""")
        before, old_ledger = self.snapshot(), self.ledger()
        require('core/004-prefix-color-inheritance' not in old_ledger, 'Baseline unexpectedly includes candidate migration')
        self.protected = {n: self.identity(n) for n in (self.db, self.frozen)}
        require(all(v['running'] and v['restarts'] == 0 for v in self.protected.values()), 'Fixture is not stable')
        self.check('baseline running with synthetic data and isolated protected sentinel')
        self.expected_rows, self.expected_ledger = before, old_ledger

        def upgraded_writes():
            require(self.snapshot() == before, 'Upgrade changed legacy fixture rows or grants')
            new_ledger = self.ledger()
            require({k: v for k, v in new_ledger.items() if k != 'core/004-prefix-color-inheritance'} == old_ledger,
                    'Unexpected migration or changed old checksum')
            require(new_ledger.get('core/004-prefix-color-inheritance') == hashlib.sha256(
                (self.candidate / 'docker-app/server/migrations/004-prefix-color-inheritance.sql').read_bytes()).hexdigest(), 'Missing expected migration')
            require(self.sql("SELECT inherit_color_to_children FROM prefixes WHERE id='test-prefix';") == 't', 'Legacy color backfill lost')
            require(self.sql("SELECT column_default FROM information_schema.columns WHERE table_name='prefixes' AND column_name='inherit_color_to_children';") == 'false', 'New prefix default is not OFF')
            self.assert_protected()
            self.check('candidate healthy; complete runtime files and served Import asset match; additive upgrade preserves data')
            self.sql("""INSERT INTO prefixes(id,space_id,cidr,name,color)
              VALUES('new-prefix','test-space','192.0.2.128/26','Created after upgrade','#ffffff');
              UPDATE prefixes SET inherit_color_to_children=false WHERE id='test-prefix';
              INSERT INTO hosts(id,space_id,ip,name) VALUES('new-host','test-space','192.0.2.8','Created after upgrade');""")
            command('docker', 'exec', self.app, 'node', '-e',
                    "require('fs').writeFileSync('/backups/acknowledged.txt','Created after upgrade\\n')")
            acknowledged = self.backup_path / 'acknowledged.txt'
            self.fixture_files[acknowledged] = b'Created after upgrade\n'
            self.expected_rows, self.expected_ledger = self.snapshot(), new_ledger
            self.expect_colors_off = True
            require(self.preserved_data(), 'New default or saved opt-out failed')

        self.transition_case('candidate-health-failure', 'rolled_back', on_candidate=upgraded_writes)
        self.transition_case('stale-backup-blocked', 'blocked', skip_backup=True)
        self.transition_case('candidate-creation-failure', 'rolled_back')
        for fault, failed_check in (
            ('rollback-command-failure', 'restore-baseline'),
            ('rollback-unhealthy', 'rollback-health'),
            ('rollback-wrong-image', 'rollback-identity'),
            ('rollback-wrong-config', 'rollback-identity'),
            ('rollback-wrong-mount', 'rollback-identity'),
            ('protected-inspection-failure', 'protected-after-rollback'),
        ):
            self.transition_case(fault, 'rollback_failed', failed_check=failed_check)
        self.transition_case('successful-apply', 'applied')
        require(self.identity(self.app)['image'] == self.owned('image', self.new_image)['Id'], 'Successful candidate not installed in fixture')
        # The current baseline is now the new image, not the historical pinned old one.
        self.transition_case('repeat-candidate-health-failure', 'rolled_back')
        require(self.identity(self.app)['image'] == self.owned('image', self.new_image)['Id'], 'Repeated rollback did not retain current fixture baseline')
        self.process_kill_case()
        self.missing_mount_source_case()
        self.source_identity_cases()
        self.assert_protected()
        self.report['mount_capture'] = {'observed_sources_used': True, 'read_only_modules': True,
            'missing_bind_source_not_created': True, 'wrong_source_rollback_rejected': True,
            'preserved_fixture_files': len(self.fixture_files)}
        self.report['protected_identity_unchanged'] = True
        self.report['data_preserved'] = True
        self.check('all transition cases preserve acknowledged writes, color choices and protected identities without DB restore')
        self.report['status'] = 'passed'

    def transition_case(self, fault, expected, on_candidate=None, failed_check=None, skip_backup=False):
        if not skip_backup:
            self.prepare_backup(fault)
        self.phase = 'transition: ' + fault
        adapter = RehearsalTransitionAdapter(self, fault, on_candidate)
        baseline = adapter.capture_baseline()
        app_identity = self.identity(self.app)
        try:
            result = execute_journaled_transition(adapter, self.journal_directory)
        except TransitionFailure as error:
            result = error.report
        # Persist the actual result even when the test's expected outcome differs.
        self.report['transitions'].append({'case': fault, 'expected': expected, 'result': result})
        require(result['status'] == expected, 'Unexpected transition outcome: ' + fault)
        if expected == 'blocked':
            require(self.identity(self.app) == app_identity and not result['rollback']['attempted'],
                    'Blocked preflight mutated the app')
        if failed_check:
            require(failed_check in [item['phase'] for item in result['rollback']['errors']],
                    'Injected rollback failure was not explicitly detected')
        if expected == 'rolled_back':
            require(self.app_baseline() == baseline, 'Rollback differs from captured current baseline')
            require(all(name in result['checks'] for name in ('rollback-identity', 'rollback-health', 'rollback-data', 'protected-after-rollback')),
                    'Rollback was accepted without all recovery evidence')
        self.assert_protected()
        require(self.preserved_data(), 'Transition changed acknowledged data')
        self.check(fault + ': ' + expected + ' with explicit evidence')
        with TransitionJournal(self.journal_directory) as journal:
            record = journal.read()
        require(record['status'] == ('recovery_required' if expected == 'rollback_failed' else 'complete'),
                'Journal does not match verified transition outcome')
        if expected != 'blocked':
            require(record['outcome'] == expected, 'Journal outcome differs from controller')
        self.report['journal_checks'].append({'case': fault, 'status': record['status'], 'outcome': record['outcome']})
        if expected == 'rollback_failed':
            # A new apply is refused before even querying the adapter.
            try:
                execute_journaled_transition(RehearsalTransitionAdapter(self), self.journal_directory)
                raise RuntimeError('Unverified recovery allowed another apply')
            except JournalBlocked as error:
                require(str(error) == 'recovery-verification-required', 'Unexpected journal refusal')
            # Test-harness reset only, AFTER asserting failed recovery. This is
            # never an implicit retry/repair in the controller or a VM operation.
            recovery = RehearsalTransitionAdapter(self)
            require(recovery.restore_baseline(baseline) and recovery.verify_baseline_identity(baseline)
                    and recovery.baseline_healthy() and recovery.verify_preserved_data(), 'Isolated fixture recovery failed')
            self.assert_protected()
            verification = verify_pending_recovery(recovery, self.journal_directory)
            require(verification['status'] == 'recovered', 'Recovered fixture journal remains unverified')
            self.report['journal_checks'][-1]['retry_blocked'] = True
            self.report['journal_checks'][-1]['recovery_verification'] = verification

    def process_kill_case(self):
        # Kill a real controller process after the owned app has been removed,
        # with its pending record fsynced. No Docker command is still in flight
        # at the acknowledged checkpoint; protected components are untouched.
        self.prepare_backup('process-kill-after-app-removal')
        self.phase = 'process kill after app removal'
        baseline = self.app_baseline()
        read_fd, write_fd = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(read_fd)
            try:
                class InterruptedAdapter(RehearsalTransitionAdapter):
                    def install_candidate(inner):
                        inner.r.remove_app()
                        os.write(write_fd, b'removed')
                        signal.pause()
                        raise RuntimeError('Unexpected resume')
                execute_journaled_transition(InterruptedAdapter(self), self.journal_directory)
            finally:
                os._exit(2)
        os.close(write_fd)
        try:
            require(bool(select.select([read_fd], [], [], 60)[0]) and os.read(read_fd, 16) == b'removed',
                    'Interrupted worker did not reach the app-removal checkpoint')
        finally:
            os.close(read_fd)
            os.kill(pid, signal.SIGKILL)
            _, status = os.waitpid(pid, 0)
        require(os.WIFSIGNALED(status) and os.WTERMSIG(status) == signal.SIGKILL, 'Worker was not killed as expected')
        with TransitionJournal(self.journal_directory) as journal:
            record = journal.read()
        require(record['status'] == 'pending' and record['phase'] == 'install-candidate', 'Lost durable pending fence')
        try:
            execute_journaled_transition(RehearsalTransitionAdapter(self), self.journal_directory)
            raise RuntimeError('A killed transition was silently retried')
        except JournalBlocked as error:
            require(str(error) == 'recovery-verification-required', 'Unexpected post-kill refusal')
        self.assert_protected()
        require(self.preserved_data(), 'Process kill changed acknowledged data')
        class MissingAppAdapter(RehearsalTransitionAdapter):
            def baseline_healthy(inner):
                return inner.r.wait_health(attempts=1)
        unverified = verify_pending_recovery(MissingAppAdapter(self), self.journal_directory)
        require(unverified['status'] == 'recovery_required'
                and unverified['failed_checks'] == ['baseline-identity', 'baseline-health'],
                'Missing app was accepted as recovered')
        # Explicit test-harness repair only. The journal itself never restores
        # anything, and this exact captured image/config must pass every check.
        recovery = RehearsalTransitionAdapter(self)
        require(recovery.restore_baseline(baseline), 'Post-kill fixture restoration failed')
        verification = verify_pending_recovery(recovery, self.journal_directory)
        require(verification['status'] == 'recovered', 'Post-kill recovery was not fully verified')
        self.report['process_kill'] = {'signal': 'SIGKILL', 'checkpoint': 'owned-app-removed',
            'pending_fence_survived': True, 'retry_blocked': True,
            'before_repair_verification': unverified, 'recovery_verification': verification}
        self.check('real controller SIGKILL after app removal: retry blocked, explicit baseline recovery verified')

    def missing_mount_source_case(self):
        # Docker must refuse a missing source rather than create an empty
        # modules directory. Use another owned app name, never the real app.
        absent = self.temp / 'must-not-be-created'
        failed_name = self.prefix + '-missing-bind'
        args = ['docker', 'create', '--name', failed_name, '--label', LABEL + '=' + self.owner,
                '--network', 'none', '--mount', 'type=bind,src=' + str(absent) + ',dst=/empty-modules,readonly',
                self.new_image]
        try:
            result = subprocess.run(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            require(result.returncode != 0 and not absent.exists(), 'Missing bind source was silently created')
            self.check('missing bind source refused without creating an empty module directory')
        finally:
            if subprocess.run(['docker', 'container', 'inspect', failed_name],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
                self.owned('container', failed_name)
                command('docker', 'rm', '-f', '-v', failed_name)

    def source_identity_cases(self):
        # Substitute only a synthetic host pathname. Docker's existing bind
        # continues to hold its original object; never modify a retained file.
        self.report['source_identity'] = []
        for phase in ('preflight', 'rollback'):
            case = 'same-path-source-substitution-' + phase
            self.prepare_backup(case)
            baseline = self.app_baseline()
            before_app = self.identity(self.app)
            saved_source = self.temp / 'temporarily-retained-original'
            after_candidate = []

            def substitute():
                self.module_path.rename(saved_source)
                self.module_path.symlink_to(self.alternate_modules, target_is_directory=True)

            class SourceDriftAdapter(RehearsalTransitionAdapter):
                def verify_preconditions(inner, old):
                    if phase == 'preflight':
                        substitute()
                    return super().verify_preconditions(old)

                def verify_candidate(inner):
                    result = super().verify_candidate()
                    substitute()
                    after_candidate.append(self.identity(self.app))
                    return result

                def baseline_healthy(inner):
                    return self.wait_health(attempts=3) if after_candidate else super().baseline_healthy()

            try:
                try:
                    execute_journaled_transition(SourceDriftAdapter(self, 'candidate-health-failure'), self.journal_directory)
                    raise RuntimeError('Unsafe source substitution was accepted')
                except TransitionFailure as error:
                    result = error.report
                expected = 'blocked' if phase == 'preflight' else 'rollback_failed'
                require(result['status'] == expected, 'Unexpected source drift outcome')
                require(self.identity(self.app) == (before_app if phase == 'preflight' else after_candidate[0]),
                        'Source rejection removed or replaced the current app')
                if phase == 'rollback':
                    require('restore-baseline' in [item['phase'] for item in result['rollback']['errors']],
                            'Unsafe restore was not explicitly rejected')
                    try:
                        execute_journaled_transition(RehearsalTransitionAdapter(self), self.journal_directory)
                        raise RuntimeError('Unsafe source recovery allowed retry')
                    except JournalBlocked:
                        pass
                self.assert_protected()
            finally:
                # Explicit test-harness repair after evidence; never a runtime
                # repair of a protected file/source by the transition adapter.
                if self.module_path.is_symlink():
                    self.module_path.unlink()
                if saved_source.exists():
                    saved_source.rename(self.module_path)
            self.verify_mount_sources(baseline)
            recovery = RehearsalTransitionAdapter(self)
            if phase == 'rollback':
                require(recovery.restore_baseline(baseline), 'Fixture source recovery failed')
                verification = verify_pending_recovery(recovery, self.journal_directory)
                require(verification['status'] == 'recovered', 'Source recovery not verified')
            else:
                verification = {'status': 'not-required'}
            require(self.preserved_data(), 'Source test changed acknowledged data')
            self.assert_protected()
            self.report['transitions'].append({'case': case, 'expected': expected, 'result': result})
            self.report['source_identity'].append({'case': case, 'status': expected,
                'app_unchanged_on_refusal': True, 'retry_blocked': phase == 'rollback',
                'recovery_verification': verification})
            self.check(case + ': refused before app mutation; original synthetic source recovered')

    def cleanup(self):
        failures = []
        for kind, names in [('container', [self.app, self.frozen, self.db]), ('network', [self.net]), ('image', [self.new_image, self.old_image])]:
            for name in names:
                try:
                    if subprocess.run(['docker', kind, 'inspect', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
                        continue
                    self.owned(kind, name)
                    args = ['docker', kind, 'rm'] + (['-f', '-v'] if kind == 'container' else []) + [name]
                    command(*args)
                except Exception:
                    failures.append(kind + ':cleanup-failed')
        self.report['cleanup_failures'] = failures
        if failures:
            self.report['status'] = 'failed'
        self.evidence.parent.mkdir(parents=True, exist_ok=True)
        self.evidence.write_text(json.dumps(self.report, indent=2) + '\n')


class RehearsalTransitionAdapter:
    """Disposable owned resources only; deliberately not a VM/Compose adapter."""
    def __init__(self, rehearsal, fault=None, on_candidate=None):
        self.r, self.fault, self.on_candidate = rehearsal, fault, on_candidate
        self.mutated = self.restoring = False

    def capture_baseline(self):
        self.baseline = self.r.app_baseline()
        return self.baseline

    def protected_identity(self):
        if self.mutated and self.fault == 'protected-inspection-failure':
            raise RuntimeError('Injected unreadable protected evidence; no protected mutation')
        return {n: self.r.identity(n) for n in (self.r.db, self.r.frozen)}

    def verify_preconditions(self, baseline):
        self.r.verify_mount_sources(baseline)
        self.r.assert_protected()
        self.r.owned('image', baseline.image_id)
        self.r.owned('image', self.r.new_image)
        require(self.r.owned('network', self.r.net)['Internal'], 'Fixture network must be internal')
        return (self.r.backup_verified and self.r.backup_state == self.r.current_backup_state()
                and self.r.preserved_data())

    def verify_baseline_identity(self, baseline):
        current = self.r.app_baseline()
        if current != baseline:
            old = self.r.app_configurations[baseline.configuration_sha256]
            new = self.r.app_configurations[current.configuration_sha256]
            changed = [key for key in old if old[key] != new[key]]
            # Field names and order-equivalence only, never values or Env hashes.
            order_only = [key for key in changed if isinstance(old[key], list) and isinstance(new[key], list)
                          and sorted(map(repr, old[key])) == sorted(map(repr, new[key]))]
            self.r.report['baseline_identity_mismatches'].append({'case': self.fault,
                'image_matches': current.image_id == baseline.image_id, 'changed_fields': changed, 'order_only_fields': order_only})
        return current == baseline

    def baseline_healthy(self):
        short = self.restoring and self.fault in ('rollback-command-failure', 'rollback-unhealthy')
        return self.r.wait_health(attempts=3 if short else 45)

    def verify_preserved_data(self):
        return self.r.preserved_data()

    def install_candidate(self):
        self.r.verify_mount_sources(self.baseline)
        self.mutated = True
        self.r.remove_app_if_present()
        if self.fault == 'candidate-creation-failure':
            raise RuntimeError('Injected create failure after removing only the owned app')
        self.r.start_app(self.r.new_image, self.r.app_mount_inventory[self.baseline.configuration_sha256])
        return True

    def verify_candidate(self):
        self.r.verify_mount_sources(self.baseline)
        require(self.r.wait_health(), 'Candidate health failed before injection')
        require(self.r.identity(self.r.app)['image'] == self.r.owned('image', self.r.new_image)['Id'], 'Wrong candidate image')
        self.r.verify_candidate_files()
        if self.on_candidate:
            self.on_candidate()
        if self.fault != 'successful-apply':
            self.r.remove_app()
            self.r.start_app(self.r.new_image, self.r.app_mount_inventory[self.baseline.configuration_sha256], broken=True)
            return self.r.wait_health(attempts=3)
        return True

    def restore_baseline(self, baseline):
        self.r.verify_mount_sources(baseline)
        self.restoring = True
        if self.fault == 'rollback-command-failure':
            raise RuntimeError('Injected restore command failure')
        self.r.remove_app_if_present()
        image = self.r.new_image if self.fault == 'rollback-wrong-image' else baseline.image_id
        mounts = self.r.app_mount_inventory[baseline.configuration_sha256]
        if self.fault == 'rollback-wrong-mount':
            mounts = replace(mounts, binds=tuple(replace(b, source=str(self.r.alternate_modules))
                if b.target == '/empty-modules' else b for b in mounts.binds))
        self.r.start_app(image, mounts, broken=self.fault == 'rollback-unhealthy', wrong_config=self.fault == 'rollback-wrong-config')
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', type=Path, required=True)
    parser.add_argument('--candidate', type=Path, required=True)
    parser.add_argument('--evidence', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    rehearsal = Rehearsal(args.baseline.resolve(), args.candidate.resolve(), args.evidence.resolve())
    try:
        with tempfile.TemporaryDirectory(prefix='ems-rollback-rehearsal-') as temp:
            rehearsal.run(Path(temp))
    except Exception as error:
        rehearsal.report.update(status='failed', failed_phase=rehearsal.phase, error=str(error))
        print('FAIL ' + rehearsal.phase + ': ' + str(error), flush=True)
    finally:
        rehearsal.cleanup()
    return 0 if rehearsal.report['status'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
