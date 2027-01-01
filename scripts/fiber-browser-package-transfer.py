#!/usr/bin/env python3
"""Read VM APT metadata, fetch exact matching public packages on hosted runner,
and privately unpack on VM only after independent local APT-index verification.

Never apt update/install on the VM. Never publish source URLs, apt config,
credentials or other host details. No service, container, or app changes.
"""
import concurrent.futures
import hashlib
import json
import os
from datetime import timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from xml.sax.saxutils import escape

REQUESTED = frozenset([
    'libatk1.0-0t64', 'libatk-bridge2.0-0t64', 'libnss3', 'libnspr4',
    'libdbus-1-3', 'libcups2t64', 'libdrm2', 'libxkbcommon0', 'libxcomposite1',
    'libxdamage1', 'libxfixes3', 'libxrandr2', 'libgbm1', 'libasound2t64',
    'libatspi2.0-0t64', 'libpango-1.0-0', 'libcairo2', 'libavahi-client3',
    'libavahi-common3', 'libdatrie1', 'libfontconfig1', 'libgraphite2-3',
    'libharfbuzz0b', 'libpixman-1-0', 'libthai0', 'libx11-xcb1', 'libxcb-dri3-0',
    'libxcb-present0', 'libxcb-randr0', 'libxcb-render0', 'libxcb-shm0',
    'libxcb-sync1', 'libxcb-xfixes0', 'libxi6', 'libxcursor1', 'libxrender1',
    'libxres1', 'libxshmfence1', 'libwayland-server0',
    'fonts-liberation', 'fonts-noto-core'
])
ARCHES = frozenset(['amd64', 'all'])
HOSTS = frozenset(['archive.ubuntu.com', 'security.ubuntu.com', 'snapshot.ubuntu.com'])
MAX_BYTES = 100 * 1024 * 1024
FIELDS = ('Package', 'Version', 'Architecture', 'SHA256', 'Filename', 'Size')


def run(args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=60)
    if result.returncode:
        # Never expose stdout/stderr (apt policy may include private URLs).
        raise RuntimeError(args[0] + ' failed, exit ' + str(result.returncode))
    return result.stdout


def records(text):
    return [dict(line.split(': ', 1) for line in block.splitlines()
                 if ': ' in line and not line.startswith((' ', '\t')))
            for block in text.split('\n\n') if block.strip()]


def validated_record(value):
    if set(value) != set(FIELDS):
        raise RuntimeError('Unexpected package metadata fields')
    pkg, version, arch, digest, filename, size = (value[x] for x in FIELDS)
    if pkg not in REQUESTED or arch not in ARCHES:
        raise RuntimeError('Package or architecture not allowlisted')
    if not isinstance(version, str) or not re.fullmatch(r'[0-9][A-Za-z0-9.+:~\-]{0,127}', version):
        raise RuntimeError('Invalid package version')
    if not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise RuntimeError('Invalid package hash')
    if not isinstance(filename, str) or not re.fullmatch(r'pool/(main|universe|restricted|multiverse)/[A-Za-z0-9.+~_\-]+/[A-Za-z0-9.+~_\-]+/[A-Za-z0-9.+~_\-]+\.deb', filename):
        raise RuntimeError('Invalid official archive path')
    basename = PurePosixPath(filename).name
    if not basename.startswith(pkg + '_'):
        raise RuntimeError('Package filename mismatch')
    if not isinstance(size, str) or not re.fullmatch(r'[1-9][0-9]{0,8}', size) or int(size) > MAX_BYTES:
        raise RuntimeError('Invalid package size')
    return value


def missing_packages():
    missing = []
    for package in sorted(REQUESTED):
        status = subprocess.run(['dpkg-query', '-W', '-f=${db:Status-Abbrev}', package],
                                capture_output=True, text=True, timeout=15)
        if status.returncode or not status.stdout.startswith('ii'):
            missing.append(package)
    return missing


def local_record(pkg):
    candidate = re.search(r'^\s*Candidate:\s*(\S+)\s*$', run(['apt-cache', 'policy', pkg]), re.M)
    if not candidate or candidate.group(1) == '(none)':
        raise RuntimeError('No APT candidate: ' + pkg)
    selected = {}
    for rec in records(run(['apt-cache', 'show', pkg])):
        if rec.get('Package') != pkg or rec.get('Version') != candidate.group(1) or rec.get('Architecture') not in ARCHES or not all(k in rec for k in FIELDS):
            continue
        value = validated_record({k: rec[k] for k in FIELDS})
        selected[tuple(value[k] for k in FIELDS)] = value
    if len(selected) != 1:
        raise RuntimeError('Missing or ambiguous APT candidate record: ' + pkg)
    return next(iter(selected.values()))


def snapshot_hints():
    # Dates only from Ubuntu public-release metadata; no source paths published.
    dates = set()
    for path in Path('/var/lib/apt/lists').glob('*_InRelease'):
        raw = path.read_text(errors='replace')
        if not re.search(r'^Origin: Ubuntu$', raw, re.M) or not re.search(r'^Codename: noble$', raw, re.M):
            continue
        date = re.search(r'^Date: (.+)$', raw, re.M)
        if date:
            dt = parsedate_to_datetime(date.group(1)).astimezone(timezone.utc)
            dates.add((dt + timedelta(hours=12)).strftime('%Y%m%dT%H%M%SZ'))
    return sorted(dates, reverse=True)[:5]


def inventory(path):
    if run(['dpkg', '--print-architecture']).strip() != 'amd64':
        raise RuntimeError('VM architecture is not amd64')
    items = [local_record(pkg) for pkg in missing_packages()]
    path.write_text(json.dumps({'packages': items, 'snapshots': snapshot_hints()}, indent=2))
    print(json.dumps({'pinned_missing_packages': len(items)}))


def read_manifest(path):
    value = json.loads(path.read_text())
    if set(value) != {'packages', 'snapshots'} or not isinstance(value['packages'], list) or not isinstance(value['snapshots'], list):
        raise RuntimeError('Invalid manifest')
    items = [validated_record(v) for v in value['packages']]
    if len(items) != len({x['Package'] for x in items}) or len(items) > len(REQUESTED):
        raise RuntimeError('Duplicate packages')
    if len(value['snapshots']) > 5 or any(not isinstance(s, str) or not re.fullmatch(r'[0-9]{8}T[0-9]{6}Z', s) for s in value['snapshots']):
        raise RuntimeError('Invalid snapshot hints')
    return items, value['snapshots']


def matches(record, data):
    return len(data) == int(record['Size']) and hashlib.sha256(data).hexdigest() == record['SHA256']


class OfficialOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urllib.parse.urlparse(newurl)
        if url.scheme != 'https' or url.hostname not in HOSTS or url.port not in (None, 443) or url.username or url.password:
            raise RuntimeError('Non-allowlisted package redirect')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_one(record, snapshots, destination):
    path = urllib.parse.quote(record['Filename'], safe='/+~._-')
    bases = ['https://archive.ubuntu.com/ubuntu/', 'https://security.ubuntu.com/ubuntu/']
    bases += ['https://snapshot.ubuntu.com/ubuntu/' + s + '/' for s in snapshots]
    opener = urllib.request.build_opener(OfficialOnly())
    for base in bases:
        try:
            with opener.open(base + path, timeout=25) as response:
                data = response.read(int(record['Size']) + 1)
        except (OSError, urllib.error.URLError, RuntimeError):
            continue
        if not matches(record, data):
            continue
        (destination / PurePosixPath(record['Filename']).name).write_bytes(data)
        return record['Package']
    raise RuntimeError('Exact package unavailable: ' + record['Package'])


def fetch(manifest, destination):
    items, snapshots = read_manifest(manifest)
    destination.mkdir(mode=0o700)
    # Artifact cannot authorize a different version: unpack independently
    # re-reads the unchanged VM APT candidate and verifies every byte.
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(fetch_one, r, snapshots, destination) for r in items]
        for f in concurrent.futures.as_completed(futures):
            print('PASS exact package', f.result(), flush=True)
    (destination / 'manifest.json').write_text(manifest.read_text())
    print(json.dumps({'fetched_packages': len(items)}))


def unpack(supplied, root):
    root.mkdir(mode=0o700)
    archives = root / 'archives'
    archives.mkdir()
    items, _ = read_manifest(supplied / 'manifest.json')
    pinned = {r['Package']: r for r in items}
    missing = missing_packages()
    if run(['dpkg', '--print-architecture']).strip() != 'amd64' or set(missing) != set(pinned):
        raise RuntimeError('VM missing-package set changed; prepare again')
    expected = {PurePosixPath(pinned[p]['Filename']).name for p in missing}
    if {a.name for a in supplied.glob('*.deb')} != expected:
        raise RuntimeError('Unexpected or missing package artifacts')
    # Verify all candidates and files before extracting anything.
    for pkg in missing:
        r = pinned[pkg]
        if local_record(pkg) != r:
            raise RuntimeError('VM APT candidate changed: ' + pkg)
        archive = supplied / PurePosixPath(r['Filename']).name
        if archive.is_symlink() or not archive.is_file() or archive.stat().st_size != int(r['Size']) or not matches(r, archive.read_bytes()):
            raise RuntimeError('Artifact verification failed: ' + pkg)
        for key in ('Package', 'Version', 'Architecture'):
            if run(['dpkg-deb', '--field', str(archive), key]).strip() != r[key]:
                raise RuntimeError('Package identity mismatch: ' + pkg)
        private = archives / archive.name
        shutil.copyfile(archive, private)
        if not matches(r, private.read_bytes()):
            raise RuntimeError('Private copy verification failed: ' + pkg)
    for archive in sorted(archives.glob('*.deb')):
        run(['dpkg-deb', '--extract', str(archive), str(root)])
    (root / 'font-cache').mkdir()
    (root / 'fonts.conf').write_text('<fontconfig><dir>/usr/share/fonts</dir><dir>'
        + escape(str(root / 'usr/share/fonts')) + '</dir><cachedir>'
        + escape(str(root / 'font-cache')) + '</cachedir></fontconfig>')
    print(json.dumps({'browser_packages_unpacked': missing, 'local_apt_index_verified': True,
                      'host_packages_installed': 0}))


def main():
    os.umask(0o077)
    mode = sys.argv[1]
    if mode == 'inventory' and len(sys.argv) == 3:
        inventory(Path(sys.argv[2]))
    elif mode == 'fetch' and len(sys.argv) == 4:
        fetch(Path(sys.argv[2]), Path(sys.argv[3]))
    elif mode == 'unpack' and len(sys.argv) == 4:
        unpack(Path(sys.argv[2]), Path(sys.argv[3]))
    else:
        raise RuntimeError('Invalid package transfer operation')


if __name__ == '__main__':
    main()
