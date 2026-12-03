"""Read retained bind sources on the LOCAL Linux Docker host; never modify them.

Read-only trees are bounded and pinned by object/metadata/content identity.
Writable binds pin only the root object: acknowledged backup writes are allowed.
The caller must exclude competing host writers under its deployment lock. This
is a point-in-time check, not a filesystem snapshot or a remote-daemon adapter.
"""
from contextlib import contextmanager, ExitStack
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import PurePosixPath
import stat

from app_only_mounts import AppMounts


class SourceIdentityError(ValueError):
    def __init__(self):
        super().__init__('Retained app source identity unavailable or unsafe')


def require(condition):
    if not condition:
        raise SourceIdentityError()


def anchor(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)


def metadata(info):
    return (*anchor(info), info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


@contextmanager
def source_descriptor(source):
    # Every component is opened relative to its already-open parent. Never
    # follow a symlink, including one above the declared bind source.
    with ExitStack() as stack:
        def opened(name, flags, parent=None):
            fd = os.open(name, flags | os.O_CLOEXEC | os.O_NOFOLLOW, dir_fd=parent)
            stack.callback(os.close, fd)
            return fd
        fd = opened('/', os.O_PATH | os.O_DIRECTORY)
        chain = [anchor(os.fstat(fd))]
        parts = PurePosixPath(source).parts[1:]
        for component in parts[:-1]:
            fd = opened(component, os.O_PATH | os.O_DIRECTORY, fd)
            chain.append(anchor(os.fstat(fd)))
        info = os.stat(parts[-1], dir_fd=fd, follow_symlinks=False)
        require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOATIME
        if stat.S_ISDIR(info.st_mode):
            flags |= os.O_DIRECTORY
        root = opened(parts[-1], flags, fd)
        require(metadata(os.fstat(root)) == metadata(info))
        yield root, chain


@dataclass(frozen=True, repr=False)
class HostSourceIdentity:
    fingerprint: str


def capture_mount_sources(mounts, *, max_entries=10000, max_bytes=128*1024*1024, max_depth=32):
    """Return only a digest; never return filenames, content or raw OS errors.

    O_NOATIME avoids changing retained-file timestamps; insufficient ownership
    fails closed rather than retrying a metadata-changing open. Symlinks,
    hard-linked regular files, special files and cross-device subtrees are not
    supported. Read-only content/metadata and all source/ancestor identities
    must remain stable during traversal. New writable-backup children are not
    traversed, hashed or rejected.
    """
    try:
        require(isinstance(mounts, AppMounts))
        require(all(type(n) is int and n > 0 for n in (max_entries, max_bytes, max_depth)))
        require(all(hasattr(os, name) for name in ('O_PATH', 'O_NOFOLLOW', 'O_NOATIME')))
        digest = hashlib.sha256()
        budget = {'entries': 0, 'bytes': 0}

        def add(value):
            digest.update(json.dumps(value, separators=(',', ':'), ensure_ascii=True).encode()+b'\n')

        def tree(fd, device, depth=0):
            require(depth <= max_depth)
            before = os.fstat(fd)
            require(before.st_dev == device)
            budget['entries'] += 1
            require(budget['entries'] <= max_entries)
            # ctime detects races within a check, but cannot be restored by an
            # operator. Identity retains inode/mode/owner/size/mtime/content.
            add(metadata(before)[:-1])
            if stat.S_ISREG(before.st_mode):
                require(before.st_nlink == 1 and budget['bytes']+before.st_size <= max_bytes)
                content = hashlib.sha256()
                size = 0
                while True:
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        break
                    size += len(chunk)
                    budget['bytes'] += len(chunk)
                    require(budget['bytes'] <= max_bytes)
                    content.update(chunk)
                require(size == before.st_size)
                add(content.hexdigest())
            else:
                require(stat.S_ISDIR(before.st_mode))
                names = sorted(os.listdir(fd))
                require(len(names)+budget['entries'] <= max_entries)
                for name in names:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
                    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME | os.O_CLOEXEC
                    if stat.S_ISDIR(info.st_mode):
                        flags |= os.O_DIRECTORY
                    child = os.open(name, flags, dir_fd=fd)
                    try:
                        require(metadata(os.fstat(child)) == metadata(info))
                        add(name)
                        tree(child, device, depth+1)
                        require(metadata(os.stat(name, dir_fd=fd, follow_symlinks=False)) == metadata(info))
                    finally:
                        os.close(child)
                require(sorted(os.listdir(fd)) == names)
            require(metadata(os.fstat(fd)) == metadata(before))

        add(mounts.fingerprint())
        for bind in sorted(mounts.binds, key=lambda b: b.target):
            with source_descriptor(bind.source) as (fd, chain):
                before = os.fstat(fd)
                add(chain)
                if bind.read_only:
                    tree(fd, before.st_dev)
                else:
                    require(stat.S_ISDIR(before.st_mode))
                    add(anchor(before))
                # Reopen by pathname too: a parent/root may have been replaced
                # while the original file descriptors remained valid.
                with source_descriptor(bind.source) as (current, current_chain):
                    same = metadata if bind.read_only else anchor
                    require(chain == current_chain and same(before) == same(os.fstat(current)))
        return HostSourceIdentity(digest.hexdigest())
    except (OSError, ValueError, TypeError, AttributeError, IndexError, RecursionError):
        raise SourceIdentityError() from None
