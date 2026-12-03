"""Capture an app's observed Linux bind mounts; no Docker/VM or filesystem I/O.

This deliberately supports only the reviewed bind + tmpfs app profile. Named or
anonymous volumes and unrecognised mount semantics fail closed. The caller owns
policy, locking, source-file identity, backup, startup compatibility and durable
Compose selection; this inventory alone never authorizes an installation.
"""
from dataclasses import asdict, dataclass
import hashlib
import json
from pathlib import PurePosixPath
import re


class MountCaptureError(ValueError):
    def __init__(self):
        # Paths and inspect/configuration values must not enter public evidence.
        super().__init__('Unsupported or inconsistent app mount inventory')


def _require(condition):
    if not condition:
        raise MountCaptureError()


def _path(value):
    _require(isinstance(value, str) and value.startswith('/') and value != '/'
             and not re.search(r'[,\x00-\x1f\x7f]', value)
             and '..' not in PurePosixPath(value).parts
             and str(PurePosixPath(value)) == value and not value.startswith('//'))
    return value


def _tmpfs_options(value):
    _require(isinstance(value, str) and bool(value))
    keys = set()
    for item in value.split(','):
        _require(bool(re.fullmatch(r'(rw|ro|noexec|nosuid|nodev|size=[1-9][0-9]*[kKmMgG]?|mode=0?[0-7]{3,4}|uid=[0-9]+|gid=[0-9]+)', item)))
        key = 'access' if item in ('rw', 'ro') else item.split('=')[0]
        _require(key not in keys)
        keys.add(key)
    return value


@dataclass(frozen=True)
class BindMount:
    source: str
    target: str
    read_only: bool
    propagation: str = 'rprivate'

    def __post_init__(self):
        _path(self.source)
        _path(self.target)
        _require(type(self.read_only) is bool and self.propagation == 'rprivate')


@dataclass(frozen=True)
class AppMounts:
    binds: tuple
    tmpfs: tuple

    def __post_init__(self):
        _require(type(self.binds) is tuple and type(self.tmpfs) is tuple)
        targets = []
        for bind in self.binds:
            _require(isinstance(bind, BindMount))
            targets.append(bind.target)
        for target, options in self.tmpfs:
            _path(target)
            _tmpfs_options(options)
            targets.append(target)
        _require(bool(self.binds) and len(set(targets)) == len(targets))
        for a in targets:
            for b in targets:
                _require(a == b or not a.startswith(b + '/'))

    def fingerprint(self):
        # Normalise array order only; every source/target/mode/option is retained.
        data = {'binds': sorted((asdict(b) for b in self.binds), key=lambda b: b['target']),
                'tmpfs': sorted(self.tmpfs)}
        return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()

    def docker_arguments(self):
        # argv, never a shell command. --mount refuses missing bind sources;
        # unlike -v, it does not silently create an empty host directory.
        args = []
        for bind in sorted(self.binds, key=lambda b: b.target):
            spec = f'type=bind,src={bind.source},dst={bind.target},bind-propagation={bind.propagation}'
            if bind.read_only:
                spec += ',readonly'
            args += ['--mount', spec]
        for target, options in sorted(self.tmpfs):
            args += ['--tmpfs', target + ':' + options]
        return args


def capture_app_mounts(inspect, bind_policy, tmpfs_targets):
    """Require exact reviewed targets/modes, but capture ACTUAL host sources.

    bind_policy maps container targets to required read_only booleans. It must
    come from the reviewed adapter, not the inspect payload. No guessed LIVE or
    BACK source prefix is used. tmpfs_targets is the exact allowed target set.
    """
    try:
        _require(isinstance(inspect, dict) and isinstance(bind_policy, dict) and bool(bind_policy)
                 and all(type(v) is bool for v in bind_policy.values()))
        for target in [*bind_policy, *tmpfs_targets]:
            _path(target)
        host = inspect['HostConfig']
        _require(isinstance(host, dict) and not host.get('VolumesFrom'))
        tmpfs = host.get('Tmpfs') or {}
        _require(isinstance(tmpfs, dict) and set(tmpfs) == set(tmpfs_targets))
        for options in tmpfs.values():
            _tmpfs_options(options)
        mounts = inspect['Mounts']
        _require(isinstance(mounts, list))
        binds, seen = [], set()
        for mount in mounts:
            _require(isinstance(mount, dict))
            target = mount['Destination']
            _path(target)
            _require(target not in seen)
            seen.add(target)
            if mount['Type'] == 'tmpfs':
                _require(target in tmpfs and not mount.get('Source'))
                if 'RW' in mount:
                    _require(type(mount['RW']) is bool and mount['RW'] is ('ro' not in tmpfs[target].split(',')))
                continue
            _require(mount['Type'] == 'bind' and target in bind_policy
                     and type(mount['RW']) is bool and mount['RW'] is not bind_policy[target]
                     and mount.get('Mode', '') in ('', 'ro', 'rw')
                     and mount.get('Propagation') == 'rprivate')
            if mount.get('Mode'):
                _require((mount['Mode'] == 'ro') is bind_policy[target])
            binds.append(BindMount(mount['Source'], target, not mount['RW'], mount['Propagation']))
        _require({b.target for b in binds} == set(bind_policy))
        by_target = {b.target: b for b in binds}
        # Docker's effective Mounts omits recursive bind flags. Reject semantics
        # that this small profile cannot faithfully reconstruct.
        for requested in host.get('Mounts') or []:
            _require(set(requested) <= {'Type', 'Source', 'Target', 'ReadOnly', 'Consistency',
                      'BindOptions', 'VolumeOptions', 'TmpfsOptions', 'ImageOptions'}
                     and requested.get('Consistency', '') in ('', 'default')
                     and requested.get('Type') == 'bind' and requested.get('Target') in by_target)
            actual = by_target[requested['Target']]
            _require(requested.get('Source') == actual.source
                     and requested.get('ReadOnly', False) is actual.read_only)
            options = requested.get('BindOptions') or {}
            _require(isinstance(options, dict) and set(options) <= {
                'Propagation', 'NonRecursive', 'ReadOnlyNonRecursive', 'ReadOnlyForceRecursive'})
            _require(options.get('Propagation', 'rprivate') == 'rprivate'
                     and all(options.get(k, False) is False for k in (
                         'NonRecursive', 'ReadOnlyNonRecursive', 'ReadOnlyForceRecursive')))
            _require(not any(requested.get(k) for k in ('VolumeOptions', 'TmpfsOptions', 'ImageOptions')))
        return AppMounts(tuple(sorted(binds, key=lambda b: b.target)), tuple(sorted(tmpfs.items())))
    except (KeyError, TypeError, AttributeError, ValueError):
        raise MountCaptureError() from None
