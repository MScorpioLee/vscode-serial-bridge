"""Ownership checks for private Mac runtime directories."""

import os
from pathlib import Path


def private_directory(path):
    directory = Path(path)
    if (not directory.is_absolute() or directory == Path(directory.anchor)
            or directory == Path.home() or '..' in directory.parts):
        raise ValueError('Use a dedicated absolute runtime directory')
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        if os.fstat(fd).st_uid != os.geteuid():
            raise ValueError('Runtime directory must be owned by this user')
        os.fchmod(fd, 0o700)
    finally:
        os.close(fd)
    return directory
