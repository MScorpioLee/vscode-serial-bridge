"""Per-user physical probe ownership, shared by all bridge modes/windows."""

import fcntl
import hashlib
import os
from pathlib import Path
import re
import stat


class ProbeLock:
    """Hold an OS advisory lock until this process and inherited workers close it.

    Lock files may remain after a process exits. Only flock determines ownership.
    A worker can retain ownership using subprocess ``pass_fds=(lock.fd,)``.
    """

    def __init__(self, uid, driver, directory=None):
        if driver not in ('cmsisdap', 'jlink'):
            raise ValueError('Invalid probe driver')
        pattern = r'[1-9][0-9]{0,19}' if driver == 'jlink' else r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}'
        if not isinstance(uid, str) or re.fullmatch(pattern, uid) is None:
            raise ValueError('Invalid probe UID')
        self.uid = uid
        self.driver = driver
        self.directory = Path(directory).expanduser().absolute() if directory is not None else Path.home() / '.local/share/serialbridge/probe-locks'
        # CMSIS-DAP selection treats case variants as the same complete ID.
        # Keep the original descriptor UID for the SDK, but share ownership
        # across every spelling. J-Link IDs are canonical decimal strings.
        lock_uid = uid.lower() if driver == 'cmsisdap' else uid
        self.filename = hashlib.sha256((driver + '\0' + lock_uid).encode('ascii')).hexdigest() + '.lock'
        self.fd = None

    def acquire(self):
        if self.fd is not None:
            return self
        self.directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        directory_fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        lock_fd = None
        try:
            directory_stat = os.fstat(directory_fd)
            if not stat.S_ISDIR(directory_stat.st_mode) or directory_stat.st_uid != os.getuid():
                raise PermissionError('Probe lock directory must be owned by the current user')
            os.fchmod(directory_fd, 0o700)
            lock_fd = os.open(self.filename, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, 0o600, dir_fd=directory_fd)
            lock_stat = os.fstat(lock_fd)
            if not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid != os.getuid() or lock_stat.st_nlink != 1:
                raise PermissionError('Probe lock file must be a regular file owned by the current user')
            os.fchmod(lock_fd, 0o600)
            try:
                fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise RuntimeError('Probe is already in use by another mapping or window') from error
            self.fd = lock_fd
            lock_fd = None
            return self
        finally:
            if lock_fd is not None:
                os.close(lock_fd)
            os.close(directory_fd)

    def close(self):
        if self.fd is not None:
            fd, self.fd = self.fd, None
            # Do not LOCK_UN: an inherited worker must keep the same open-file
            # description locked after its parent exits or closes its copy.
            os.close(fd)

    def __enter__(self):
        return self.acquire()

    def __exit__(self, *_):
        self.close()
