#!/usr/bin/env python3
"""Unpack browser libraries into a private directory; never install packages.

Use the runner's signed APT package index and skip already installed packages,
including libc. No sudo, dpkg install/configure, apt update or service command.
Only the browser process receives the private library/font paths.
"""
import json
import hashlib
import shutil
import os
from pathlib import Path
import subprocess
import sys
from xml.sax.saxutils import escape


def run(args, cwd=None):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=300)
    if result.returncode:
        # Diagnose transport failures without publishing repository URLs or
        # any credentials configured in the host's package sources.
        output = result.stdout + result.stderr
        known = ['404 Not Found', 'Connection timed out', 'Could not resolve',
                 'Temporary failure resolving', 'Connection failed',
                 'Unable to locate package', 'No space left on device', 'no candidate version', 'not found', 'unable to find a source', "Can't select candidate version", 'Permission denied', 'Hash Sum mismatch']
        print(json.dumps({'package_errors': [x for x in known if x.lower() in output.lower()]}), flush=True)
        raise RuntimeError(args[0] + ' failed, exit ' + str(result.returncode))
    return result.stdout


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    root.mkdir(mode=0o700)
    archives = root / 'archives'
    archives.mkdir()
    # Runtime libraries only. APT's recursive graph includes every alternative
    # font and optional Mesa/LLVM drivers that headless Chromium does not use.
    requested = ['libatk1.0-0t64', 'libatk-bridge2.0-0t64', 'libnss3', 'libnspr4',
                 'libdbus-1-3', 'libcups2t64', 'libdrm2', 'libxkbcommon0',
                 'libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2',
                 'libgbm1', 'libasound2t64', 'libatspi2.0-0t64', 'libpango-1.0-0',
                 'libcairo2', 'libavahi-client3', 'libavahi-common3', 'libdatrie1',
                 'libfontconfig1', 'libgraphite2-3', 'libharfbuzz0b', 'libpixman-1-0',
                 'libthai0', 'libx11-xcb1', 'libxcb-dri3-0', 'libxcb-present0',
                 'libxcb-randr0', 'libxcb-render0', 'libxcb-shm0', 'libxcb-sync1',
                 'libxcb-xfixes0', 'libxi6', 'libxcursor1', 'libxrender1', 'libxres1',
                 'libxshmfence1', 'libwayland-server0', 'fonts-liberation', 'fonts-noto-core']

    # A hosted runner obtains package files from its signed APT repository.
    # No package is installed on either the VM or the production app stack.
    if len(sys.argv)==3 and sys.argv[2]=='--fetch':
        run(['apt-get', '-o', 'Acquire::Retries=2', 'download', *sorted(set(requested))], cwd=archives)
        return
    if len(sys.argv)!=3:
        raise RuntimeError('Expected directory of hosted package files')
    supplied=Path(sys.argv[2]).resolve()
    if not supplied.is_dir():
        raise RuntimeError('Hosted package artifact missing')
    missing = []
    for package in sorted(set(requested)):
        status = subprocess.run(['dpkg-query', '-W', '-f=${db:Status-Abbrev}', package],
                                capture_output=True, text=True, timeout=15)
        if status.returncode or not status.stdout.startswith('ii'):
            missing.append(package)
    print(json.dumps({'browser_packages_required': missing}), flush=True)
    arch = run(['dpkg','--print-architecture']).strip()
    candidates={}
    for archive in sorted(supplied.glob('*.deb')):
        if archive.is_symlink() or not archive.is_file():
            raise RuntimeError('Unsafe browser package artifact')
        package=run(['dpkg-deb','--field',str(archive),'Package']).strip()
        if package not in requested or package in candidates:
            raise RuntimeError('Unexpected or duplicate browser package')
        candidates[package]=archive
    for package in missing:
        archive=candidates.get(package)
        if archive is None:
            raise RuntimeError('Missing browser package: '+package)
        version=run(['dpkg-deb','--field',str(archive),'Version']).strip()
        package_arch=run(['dpkg-deb','--field',str(archive),'Architecture']).strip()
        if package_arch not in (arch,'all'):
            raise RuntimeError('Browser package architecture mismatch: '+package)
        checksum=hashlib.sha256(archive.read_bytes()).hexdigest()
        # Validate against the VM's own APT metadata, not against an artifact
        # manifest controlled by the transfer. Any version drift fails closed.
        index=run(['apt-cache','show',package])
        verified=False
        for record in index.split('\n\n'):
            fields=dict(line.split(': ',1) for line in record.splitlines() if ': ' in line and not line.startswith(' '))
            if fields.get('Package')==package and fields.get('Version')==version and fields.get('Architecture')==package_arch and fields.get('SHA256')==checksum:
                verified=True;break
        if not verified:
            raise RuntimeError('Hosted package not in VM APT index: '+package)
        private=archives/archive.name
        shutil.copyfile(archive,private)
        if hashlib.sha256(private.read_bytes()).hexdigest()!=checksum:
            raise RuntimeError('Browser package changed during copy')
        run(['dpkg-deb','--extract',str(private),str(root)])
    (root / 'font-cache').mkdir()
    (root / 'fonts.conf').write_text('<fontconfig><dir>/usr/share/fonts</dir><dir>'
        + escape(str(root / 'usr/share/fonts')) + '</dir><cachedir>'
        + escape(str(root / 'font-cache')) + '</cachedir></fontconfig>')
    print(json.dumps({'browser_packages_unpacked': missing, 'local_apt_index_verified': True,'host_packages_installed': 0}))

if __name__ == '__main__':
    main()
