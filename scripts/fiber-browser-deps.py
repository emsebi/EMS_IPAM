#!/usr/bin/env python3
"""Unpack browser libraries into a private directory; never install packages.

Use the runner's signed APT package index and skip already installed packages,
including libc. No sudo, dpkg install/configure, apt update or service command.
Only the browser process receives the private library/font paths.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from xml.sax.saxutils import escape


def run(args, cwd=None):
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=180)
    if result.returncode:
        raise RuntimeError(args[0] + ' failed, exit ' + str(result.returncode))
    return result.stdout


def main():
    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    root.mkdir(mode=0o700)
    archives = root / 'archives'
    archives.mkdir()
    requested = ['libatk1.0-0t64', 'libatk-bridge2.0-0t64', 'libnss3', 'libnspr4',
                 'libdbus-1-3', 'libcups2t64', 'libdrm2', 'libxkbcommon0',
                 'libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2',
                 'libgbm1', 'libasound2t64', 'libatspi2.0-0t64', 'libpango-1.0-0',
                 'libcairo2', 'fonts-liberation', 'fonts-noto-core']
    graph = run(['apt-cache', 'depends', '--recurse', '--no-recommends', '--no-suggests',
                 '--no-conflicts', '--no-breaks', '--no-replaces', '--no-enhances', *requested])
    packages = set(requested)
    packages.update(line for line in graph.splitlines()
                    if re.fullmatch(r'[a-z0-9][a-z0-9+.-]*(?::[a-z0-9]+)?', line))
    missing = []
    for package in sorted(packages):
        status = subprocess.run(['dpkg-query', '-W', '-f=${db:Status-Abbrev}', package],
                                capture_output=True, text=True, timeout=15)
        if status.returncode or not status.stdout.startswith('ii'):
            missing.append(package)
    if missing:
        run(['apt-get', 'download', *missing], cwd=archives)
        for archive in sorted(archives.glob('*.deb')):
            run(['dpkg-deb', '--extract', str(archive), str(root)])
    (root / 'font-cache').mkdir()
    (root / 'fonts.conf').write_text('<fontconfig><dir>/usr/share/fonts</dir><dir>'
        + escape(str(root / 'usr/share/fonts')) + '</dir><cachedir>'
        + escape(str(root / 'font-cache')) + '</cachedir></fontconfig>')
    print(json.dumps({'browser_packages_unpacked': missing, 'host_packages_installed': 0}))


if __name__ == '__main__':
    main()
