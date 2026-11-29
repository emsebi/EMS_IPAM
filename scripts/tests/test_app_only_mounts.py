import copy
from dataclasses import replace
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app_only_mounts import AppMounts, BindMount, MountCaptureError, capture_app_mounts

POLICY = {'/modules': True, '/backups': False}


def observed():
    return {'Mounts': [
        {'Type': 'bind', 'Source': '/srv/installed release/modules', 'Destination': '/modules', 'RW': False, 'Mode': 'ro', 'Propagation': 'rprivate'},
        {'Type': 'bind', 'Source': '/srv/state/backups', 'Destination': '/backups', 'RW': True, 'Mode': 'rw', 'Propagation': 'rprivate'},
    ], 'HostConfig': {'Tmpfs': {'/tmp': 'size=64m,mode=1777'}, 'Mounts': [], 'VolumesFrom': None}}


class MountCaptureTests(unittest.TestCase):
    def capture(self, value=None):
        return capture_app_mounts(observed() if value is None else value, POLICY, {'/tmp'})

    def test_captures_actual_source_instead_of_assumed_live_or_backup_prefix(self):
        obj = observed()
        first = self.capture(obj)
        obj['Mounts'][0]['Source'] = '/srv/previous-update/retained-modules'
        second = self.capture(obj)
        self.assertNotEqual(first.fingerprint(), second.fingerprint())
        self.assertIn('src=/srv/previous-update/retained-modules,dst=/modules', ' '.join(second.docker_arguments()))
        self.assertEqual(second.binds[1].source, '/srv/previous-update/retained-modules')
        self.assertNotIn('-v', second.docker_arguments())

    def test_argv_keeps_spaces_and_shell_metacharacters_literal(self):
        obj = observed()
        obj['Mounts'][0]['Source'] = '/srv/$(not-a-command); modules'
        args = self.capture(obj).docker_arguments()
        self.assertIn('type=bind,src=/srv/$(not-a-command); modules,dst=/modules,bind-propagation=rprivate,readonly', args)
        self.assertIn('/tmp:size=64m,mode=1777', args)

    def test_capture_does_not_change_inspect_and_order_is_irrelevant(self):
        obj = observed()
        before = copy.deepcopy(obj)
        inventory = self.capture(obj)
        self.assertEqual(obj, before)
        obj['Mounts'].reverse()
        self.assertEqual(self.capture(obj), inventory)
        self.assertEqual(self.capture(obj).fingerprint(), inventory.fingerprint())

    def test_changed_sources_readonly_and_tmpfs_options_have_distinct_identity(self):
        inventory = self.capture()
        changes = [replace(inventory, binds=(replace(inventory.binds[0], source='/other/backups'), inventory.binds[1])),
                   replace(inventory, binds=(inventory.binds[0], replace(inventory.binds[1], read_only=False))),
                   replace(inventory, tmpfs=(('/tmp', 'size=32m,mode=1777'),))]
        for change in changes:
            self.assertNotEqual(change.fingerprint(), inventory.fingerprint())

    def test_missing_extra_duplicate_and_nested_targets_are_rejected(self):
        for mode in ['missing', 'extra', 'duplicate', 'nested']:
            with self.subTest(mode=mode):
                obj = observed()
                if mode == 'missing': obj['Mounts'].pop()
                elif mode == 'extra': obj['Mounts'].append({**obj['Mounts'][0], 'Destination': '/app'})
                elif mode == 'duplicate': obj['Mounts'].append(copy.deepcopy(obj['Mounts'][0]))
                else: obj['HostConfig']['Tmpfs']['/modules/hidden'] = 'size=64m'
                with self.assertRaises(MountCaptureError): self.capture(obj)
        with self.assertRaises(MountCaptureError):
            AppMounts((BindMount('/a', '/modules', True),), (('/modules/hidden', 'size=64m'),))

    def test_rw_and_mode_must_match_policy_and_each_other(self):
        for key, value in [('RW', True), ('RW', 0), ('Mode', 'rw'), ('Mode', 'ro,z'), ('Propagation', 'rshared')]:
            obj = observed(); obj['Mounts'][0][key] = value
            with self.subTest(key=key, value=value), self.assertRaises(MountCaptureError): self.capture(obj)

    def test_anonymous_named_volume_and_volumes_from_are_not_silently_recreated(self):
        for name in ['', 'existing-volume']:
            obj = observed(); obj['Mounts'][0].update(Type='volume', Name=name)
            with self.assertRaises(MountCaptureError): self.capture(obj)
        obj = observed(); obj['HostConfig']['VolumesFrom'] = ['other-service:ro']
        with self.assertRaises(MountCaptureError): self.capture(obj)

    def test_paths_cannot_inject_mount_options_or_change_target_meaning(self):
        for bad in ['relative', '/', '//srv/modules', '/srv/../modules', '/srv/./modules', '/srv/modules/', '/srv/modules,readonly=false', '/srv/modules\nprivate', '/srv/modules\x00']:
            obj = observed(); obj['Mounts'][0]['Source'] = bad
            with self.subTest(path=bad), self.assertRaises(MountCaptureError): self.capture(obj)

    def test_tmpfs_options_and_targets_must_be_explicit_and_supported(self):
        for value in ['', 'size=64m,exec', 'size=64m,size=1m', 'rw,ro', 'mode=8888', 'size=64m\nsecret']:
            obj = observed(); obj['HostConfig']['Tmpfs']['/tmp'] = value
            with self.subTest(options=value), self.assertRaises(MountCaptureError): self.capture(obj)
        obj = observed(); obj['HostConfig']['Tmpfs'] = {}
        with self.assertRaises(MountCaptureError): self.capture(obj)
        obj = observed(); obj['Mounts'].append({'Type':'tmpfs','Source':'','Destination':'/tmp'})
        self.assertEqual(self.capture(obj), self.capture())

    def test_recursive_or_inconsistent_request_is_not_lost_in_effective_inspect(self):
        obj = observed()
        request = {'Type':'bind', 'Source':obj['Mounts'][0]['Source'], 'Target':'/modules', 'ReadOnly':True, 'BindOptions':{'Propagation':'rprivate'}}
        obj['HostConfig']['Mounts'] = [request]
        self.assertEqual(self.capture(obj), self.capture())
        for key in ['NonRecursive', 'ReadOnlyNonRecursive', 'ReadOnlyForceRecursive', 'UnknownOption']:
            altered = copy.deepcopy(obj); altered['HostConfig']['Mounts'][0]['BindOptions'][key] = True
            with self.subTest(key=key), self.assertRaises(MountCaptureError): self.capture(altered)
        for key, value in [('Source','/other/source'), ('ReadOnly',False), ('Target','/other/target')]:
            altered = copy.deepcopy(obj); altered['HostConfig']['Mounts'][0][key] = value
            with self.subTest(key=key), self.assertRaises(MountCaptureError): self.capture(altered)

    def test_malformed_input_has_fixed_error_without_path_or_secret(self):
        for obj in [None, {}, {'HostConfig':{},'Mounts':None}, {'HostConfig':{'Tmpfs':{'/tmp':'SECRET'}}, 'Mounts':[]}]:
            with self.assertRaises(MountCaptureError) as caught: capture_app_mounts(obj, POLICY, {'/tmp'})
            self.assertEqual(str(caught.exception), 'Unsupported or inconsistent app mount inventory')
            self.assertNotIn('SECRET', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
