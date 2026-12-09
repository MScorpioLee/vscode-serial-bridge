"""Bound pyOCD 0.46.1 RPC reads without opening a probe or retrying commands.

Runtime installation is explicit. File patching accepts only the known original
ClientSocket.readline implementation or an intact copy of this guard.
"""
# Original comparison template from pyOCD utility/sockets.py:
# Copyright (c) 2006-2020,2025 Arm Limited; (c) 2021 Chris Reed.
# Original template SPDX-License-Identifier: Apache-2.0.
import argparse
import ast
from hashlib import sha256
import inspect
import json
import math
import os
from pathlib import Path
import re
import stat
import tempfile
import textwrap


DEFAULT_TIMEOUT = 20
DEFAULT_MAX_FRAME = 4 * 1024 * 1024
DOC = 'SerialBridge bounded RPC read v1. No automatic reconnect or replay.'
ORIGINAL_READLINE = '''def readline(self):
    while True:
        offset = self._buffer.find(b'\\n')
        if offset != -1:
            offset += 1
            data = self._buffer[:offset]
            del self._buffer[:offset]
            return data
        while True:
            try:
                data = self.read()
            except socket.timeout:
                pass
            else:
                break
        self._buffer += data
'''


def _limits(timeout, max_frame):
    if (isinstance(timeout, bool) or not isinstance(timeout, (int, float))
            or not math.isfinite(timeout) or not 1 <= timeout <= 120):
        raise ValueError('RPC deadline must be between 1 and 120 seconds')
    if (isinstance(max_frame, bool) or not isinstance(max_frame, int)
            or not 1 <= max_frame <= 64 * 1024 * 1024):
        raise ValueError('RPC frame limit must be between 1 byte and 64 MiB')
    return float(timeout), max_frame


def _readline_source(timeout, max_frame, original_hash='runtime'):
    timeout, max_frame = _limits(timeout, max_frame)
    return f'''def readline(self):
    """{DOC}"""
    # SerialBridge guard v1; original_sha256={original_hash}
    import socket
    import time
    _deadline_seconds = {timeout!r}
    _max_frame = {max_frame!r}
    stream = self._socket
    if stream is None:
        raise ConnectionAbortedError('pyOCD RPC socket is not connected')
    previous_timeout = stream.gettimeout()
    deadline = time.monotonic() + _deadline_seconds
    failed = False
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError('pyOCD RPC response deadline expired')
            offset = self._buffer.find(b'\\n')
            if offset != -1:
                if offset + 1 > _max_frame:
                    raise ConnectionError('pyOCD RPC response exceeds frame limit')
                data = self._buffer[:offset + 1]
                del self._buffer[:offset + 1]
                return data
            if len(self._buffer) >= _max_frame:
                raise ConnectionError('pyOCD RPC response exceeds frame limit')
            bounded_timeout = remaining
            if previous_timeout is not None and previous_timeout > 0:
                bounded_timeout = min(previous_timeout, remaining)
            stream.settimeout(bounded_timeout)
            try:
                data = self.read()
            except socket.timeout:
                continue
            if not data:
                raise ConnectionAbortedError('pyOCD RPC peer closed before a complete response')
            self._buffer += data
    except (OSError, ValueError):
        failed = True
        raise
    finally:
        try:
            stream.settimeout(previous_timeout)
        except OSError:
            pass
        if failed:
            # A late reply cannot be associated with the next request. Closing
            # the stream prevents a later write from silently reusing it.
            stream.close()
'''


def _dump(source):
    return ast.dump(ast.parse(textwrap.dedent(source)), include_attributes=False)


def install(timeout=DEFAULT_TIMEOUT, max_frame=DEFAULT_MAX_FRAME):
    """Install in this Python process only; return whether the method changed."""
    timeout, max_frame = _limits(timeout, max_frame)
    from pyocd.utility.sockets import ClientSocket
    previous = ClientSocket.readline
    if getattr(previous, '_serialbridge_guard', False):
        if (getattr(previous, '_serialbridge_timeout', None) == timeout
                and getattr(previous, '_serialbridge_max_frame', None) == max_frame):
            return False
    else:
        try:
            known = _dump(inspect.getsource(previous)) == _dump(ORIGINAL_READLINE)
        except (OSError, TypeError, SyntaxError):
            known = False
        # A guard previously installed on disk has the same generated body.
        if not known:
            try:
                source = textwrap.dedent(inspect.getsource(previous))
                _guard_parameters(ast.parse(source).body[0], source)
            except (ValueError, TypeError, SyntaxError, OSError):
                raise ValueError('Unknown pyOCD readline implementation; refusing replacement') from None
    namespace = {}
    exec(compile(_readline_source(timeout, max_frame), '<serialbridge-pyocd-guard>', 'exec'), namespace)
    guarded = namespace['readline']
    guarded._serialbridge_guard = True
    guarded._serialbridge_timeout = timeout
    guarded._serialbridge_max_frame = max_frame
    ClientSocket.readline = guarded
    return True


def _target(source):
    try:
        tree = ast.parse(source)
    except SyntaxError as error:
        raise ValueError('Invalid Python socket module') from error
    classes = [node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'ClientSocket']
    if len(classes) != 1:
        raise ValueError('Expected exactly one ClientSocket class')
    methods = [node for node in classes[0].body
               if isinstance(node, ast.FunctionDef) and node.name == 'readline']
    if len(methods) != 1 or methods[0].decorator_list:
        raise ValueError('Expected one undecorated ClientSocket.readline method')
    return methods[0]


def _guard_parameters(node, source):
    if ast.get_docstring(node) != DOC:
        raise ValueError('Not a known SerialBridge guard')
    match = re.search(r'# SerialBridge guard v1; original_sha256=([0-9a-f]{64})\s*$', source, re.MULTILINE)
    if not match:
        raise ValueError('Missing original source identity')
    constants = {}
    for item in node.body:
        if (isinstance(item, ast.Assign) and len(item.targets) == 1
                and isinstance(item.targets[0], ast.Name)
                and item.targets[0].id in {'_deadline_seconds', '_max_frame'}):
            name = item.targets[0].id
            if name in constants:
                raise ValueError('Ambiguous guard limits')
            try:
                constants[name] = ast.literal_eval(item.value)
            except (ValueError, TypeError) as error:
                raise ValueError('Invalid guard limits') from error
    if set(constants) != {'_deadline_seconds', '_max_frame'}:
        raise ValueError('Missing guard limits')
    timeout, max_frame = _limits(constants['_deadline_seconds'], constants['_max_frame'])
    expected = ast.parse(_readline_source(timeout, max_frame, match[1])).body[0]
    if ast.dump(node, include_attributes=False) != ast.dump(expected, include_attributes=False):
        raise ValueError('Guard implementation has changed; refusing replacement')
    return timeout, max_frame, match[1]


def _read_owned_regular(path, *, private=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Expected a regular file')
        if private and (info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError('Backup must be owned by this user with mode 0600')
        return stream.read(), info


def _exclusive_private(path, data):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def _backup(directory, name, data, info, original_hash, *, create):
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    metadata = directory.lstat()
    if (not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.geteuid()
            or stat.S_IMODE(metadata.st_mode) != 0o700):
        raise ValueError('Backup directory must be owned, private, and not a symlink')
    backup = directory / f'{name}.{original_hash}.original'
    meta = backup.with_name(backup.name + '.json')
    if create and not os.path.lexists(backup):
        _exclusive_private(backup, data)
    saved, _ = _read_owned_regular(backup, private=True)
    if sha256(saved).hexdigest() != original_hash:
        raise ValueError('Original backup identity changed')
    original = _target(saved.decode('utf-8'))
    lines = saved.decode('utf-8').splitlines(keepends=True)
    original_source = ''.join(lines[original.lineno - 1:original.end_lineno])
    if _dump(original_source) != _dump(ORIGINAL_READLINE):
        raise ValueError('Backup is not the supported original pyOCD method')
    if create and not os.path.lexists(meta):
        record = {'sha256': original_hash, 'uid': info.st_uid, 'gid': info.st_gid,
                  'mode': stat.S_IMODE(info.st_mode)}
        _exclusive_private(meta, json.dumps(record, sort_keys=True).encode() + b'\n')
    stored, _ = _read_owned_regular(meta, private=True)
    record = json.loads(stored)
    if (record.get('sha256') != original_hash or set(record) != {'sha256', 'uid', 'gid', 'mode'}
            or any(type(record[key]) is not int or record[key] < 0 for key in ['uid', 'gid', 'mode'])):
        raise ValueError('Original backup metadata changed')
    return backup


def patch_file(path, backup_dir, timeout=DEFAULT_TIMEOUT, max_frame=DEFAULT_MAX_FRAME):
    """Patch a known source copy atomically, preserving ownership and mode.

    The exact original bytes and their ownership/mode metadata are retained in
    private files. Unknown methods and tampered backups are never overwritten.
    """
    timeout, max_frame = _limits(timeout, max_frame)
    path, backup_dir = Path(path), Path(backup_dir)
    raw, info = _read_owned_regular(path)
    try:
        source = raw.decode('utf-8')
    except UnicodeDecodeError as error:
        raise ValueError('Socket source must be UTF-8 Python') from error
    node = _target(source)
    lines = source.splitlines(keepends=True)
    method = textwrap.dedent(''.join(lines[node.lineno - 1:node.end_lineno]))
    original = _dump(method) == _dump(ORIGINAL_READLINE)
    if original:
        original_hash = sha256(raw).hexdigest()
    else:
        previous_timeout, previous_max_frame, original_hash = _guard_parameters(node, method)
    backup = _backup(backup_dir, path.name, raw, info, original_hash, create=original)
    if not original and previous_timeout == timeout and previous_max_frame == max_frame:
        return {'changed': False, 'backup': str(backup), 'original_sha256': original_hash,
                'patched_sha256': sha256(raw).hexdigest(), 'timeout': timeout, 'max_frame': max_frame}
    replacement = textwrap.indent(_readline_source(timeout, max_frame, original_hash), ' ' * node.col_offset)
    patched = ''.join(lines[:node.lineno - 1]) + replacement + ''.join(lines[node.end_lineno:])
    compile(patched, str(path), 'exec')
    fd, temporary = tempfile.mkstemp(prefix='.serialbridge-pyocd-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(patched.encode('utf-8'))
            stream.flush()
            os.fsync(stream.fileno())
            os.fchown(stream.fileno(), info.st_uid, info.st_gid)
            os.fchmod(stream.fileno(), stat.S_IMODE(info.st_mode))
        current, current_info = _read_owned_regular(path)
        if (current != raw or current_info.st_ino != info.st_ino or current_info.st_dev != info.st_dev):
            raise ValueError('Socket source changed during patch preparation')
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return {'changed': True, 'backup': str(backup), 'original_sha256': original_hash,
            'patched_sha256': sha256(patched.encode('utf-8')).hexdigest(),
            'timeout': timeout, 'max_frame': max_frame}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--patch-file', type=Path, required=True)
    parser.add_argument('--backup-dir', type=Path, required=True)
    parser.add_argument('--timeout', type=float, default=DEFAULT_TIMEOUT)
    parser.add_argument('--max-frame', type=int, default=DEFAULT_MAX_FRAME)
    args = parser.parse_args()
    try:
        result = patch_file(args.patch_file, args.backup_dir, args.timeout, args.max_frame)
    except (OSError, ValueError, SyntaxError) as error:
        parser.exit(1, f'pyOCD guard patch refused: {error}\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
