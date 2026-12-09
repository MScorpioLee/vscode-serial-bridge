"""Exercise the real socket framing and bounded disconnect behavior, without USB."""
import importlib.util
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch


HELPER = Path(__file__).parents[1] / 'helpers/pyocd_guard.py'
# Independently copied behavior from pyOCD 0.46.1. The surrounding sentinels
# establish that file patching preserves all methods except readline.
ORIGINAL = '''import socket

UNCHANGED = "keep me"

class ClientSocket:
    def __init__(self, sock):
        self._socket = sock
        self._buffer = bytearray()

    def read(self, packet_size=4096):
        return self._socket.recv(packet_size)

    def write(self, data):
        return self._socket.sendall(data)

    def readline(self):
        while True:
            # Try to extract a line from the buffer.
            offset = self._buffer.find(b'\\n')
            if offset != -1:
                offset += 1 # include lf
                data =  self._buffer[:offset]
                del self._buffer[:offset]
                return data
            # Read a chunk and put in the buffer, then try again.
            while True:
                try:
                    data = self.read()
                except socket.timeout:
                    pass
                else:
                    break
            self._buffer += data

    def sentinel(self):
        return "unchanged"
'''


class GuardTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(HELPER.exists(), 'pyOCD deadline guard has not been implemented')
        spec = importlib.util.spec_from_file_location('pyocd_guard_under_test', HELPER)
        self.guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.guard)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.file = self.root / 'sockets.py'
        self.file.write_text(ORIGINAL)
        self.file.chmod(0o640)
        self.backups = self.root / 'backups'

    def client(self, *, timeout=1, max_frame=4 * 1024 * 1024, previous=0.04):
        self.guard.patch_file(self.file, self.backups, timeout=timeout, max_frame=max_frame)
        namespace = {}
        exec(compile(self.file.read_text(), str(self.file), 'exec'), namespace)
        a, b = socket.socketpair()
        self.addCleanup(a.close)
        self.addCleanup(b.close)
        a.settimeout(previous)
        return namespace['ClientSocket'](a), a, b

    def test_eof_fails_immediately_and_closes_the_unusable_stream(self):
        client, stream, peer = self.client()
        peer.close()
        started = time.monotonic()
        with self.assertRaises(ConnectionAbortedError):
            client.readline()
        self.assertLess(time.monotonic() - started, 0.3)
        self.assertEqual(stream.fileno(), -1)
        self.assertEqual(stream.gettimeout(), 0.04)
        with self.assertRaises(OSError):
            client.write(b'no replay\n')

    def test_no_reply_has_a_whole_rpc_deadline_even_when_socket_is_blocking(self):
        client, stream, _ = self.client(previous=None)
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            client.readline()
        self.assertGreaterEqual(time.monotonic() - started, 0.85)
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(stream.gettimeout(), None)
        self.assertEqual(stream.fileno(), -1)

    def test_partial_trickle_does_not_extend_the_deadline(self):
        client, stream, peer = self.client()
        stop = threading.Event()
        self.addCleanup(stop.set)
        def trickle():
            while not stop.wait(0.12):
                try:
                    peer.sendall(b'x')
                except OSError:
                    break
        thread = threading.Thread(target=trickle, daemon=True)
        thread.start()
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            client.readline()
        stop.set()
        thread.join(timeout=0.4)
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(stream.fileno(), -1)

    def test_success_returns_one_frame_and_preserves_the_remainder(self):
        client, stream, peer = self.client(previous=0.17)
        peer.sendall(b'{"id":1}\n{"id":2}\n')
        self.assertEqual(client.readline(), b'{"id":1}\n')
        self.assertEqual(client.readline(), b'{"id":2}\n')
        self.assertEqual(stream.gettimeout(), 0.17)
        self.assertNotEqual(stream.fileno(), -1)

    def test_frame_limit_is_per_frame_and_closes_oversized_frame(self):
        client, stream, peer = self.client(max_frame=4)
        peer.sendall(b'a\nb\n')
        self.assertEqual(client.readline(), b'a\n')
        self.assertEqual(client.readline(), b'b\n')
        peer.sendall(b'12345\n')
        with self.assertRaises(ConnectionError):
            client.readline()
        self.assertEqual(stream.fileno(), -1)

    def test_disconnect_after_partial_reply_is_not_a_partial_success(self):
        client, stream, peer = self.client()
        peer.sendall(b'{"id":1')
        peer.close()
        with self.assertRaises(ConnectionAbortedError):
            client.readline()
        self.assertEqual(stream.fileno(), -1)

    def test_file_patch_preserves_other_methods_metadata_and_private_backup(self):
        result = self.guard.patch_file(self.file, self.backups)
        self.assertTrue(result['changed'])
        backup = Path(result['backup'])
        self.assertEqual(backup.read_text(), ORIGINAL)
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.backups.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o640)
        self.assertEqual(self.file.stat().st_uid, os.geteuid())
        text = self.file.read_text()
        self.assertTrue(text.startswith('import socket\n\nUNCHANGED = "keep me"'))
        self.assertTrue(text.endswith('    def sentinel(self):\n        return "unchanged"\n'))
        self.assertIn('SerialBridge guard', text)
        before = {p.name:(p.stat().st_mtime_ns, p.read_bytes()) for p in self.backups.iterdir()}
        modified = self.file.stat().st_mtime_ns
        second = self.guard.patch_file(self.file, self.backups)
        self.assertFalse(second['changed'])
        self.assertEqual(self.file.stat().st_mtime_ns, modified)
        self.assertEqual({p.name:(p.stat().st_mtime_ns,p.read_bytes()) for p in self.backups.iterdir()}, before)

    def test_unknown_readline_and_symlink_are_not_overwritten(self):
        bad = ORIGINAL.replace('offset += 1 # include lf', 'offset += 2 # user modification')
        self.file.write_text(bad)
        with self.assertRaises(ValueError):
            self.guard.patch_file(self.file, self.backups)
        self.assertEqual(self.file.read_text(), bad)
        alias = self.root / 'alias.py'
        alias.symlink_to(self.file)
        with self.assertRaises((ValueError,OSError)):
            self.guard.patch_file(alias, self.backups)
        self.assertTrue(alias.is_symlink())

    def test_tampered_guard_or_backup_is_rejected(self):
        result = self.guard.patch_file(self.file, self.backups)
        original_guard = self.file.read_text()
        self.file.write_text(original_guard.replace('deadline =', 'deadline = 1 +', 1))
        with self.assertRaises(ValueError):
            self.guard.patch_file(self.file, self.backups)
        self.file.write_text(original_guard)
        Path(result['backup']).write_text('tampered')
        with self.assertRaises(ValueError):
            self.guard.patch_file(self.file, self.backups)

    def test_guarded_file_can_be_reconfigured_without_replacing_original_backup(self):
        result = self.guard.patch_file(self.file, self.backups, timeout=1)
        updated = self.guard.patch_file(self.file, self.backups, timeout=2)
        self.assertTrue(updated['changed'])
        self.assertEqual(updated['backup'], result['backup'])
        self.assertEqual(Path(result['backup']).read_text(), ORIGINAL)
        self.assertIn('2.0', self.file.read_text())

    def test_invalid_limits_fail_before_any_file_mutation(self):
        for timeout in (0, 0.5, 121, float('inf'), float('nan'), True):
            with self.subTest(timeout=timeout), self.assertRaises(ValueError):
                self.guard.patch_file(self.file,self.backups,timeout=timeout)
        for size in (0,-1,False,1.5):
            with self.subTest(size=size), self.assertRaises(ValueError):
                self.guard.patch_file(self.file,self.backups,max_frame=size)
        self.assertEqual(self.file.read_text(), ORIGINAL)

    def test_runtime_install_is_explicit_and_does_not_modify_the_module_file(self):
        spec = importlib.util.spec_from_file_location('guard_socket_fixture', self.file)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        original = module.ClientSocket.readline
        fake = {'pyocd':types.ModuleType('pyocd'),
                'pyocd.utility':types.ModuleType('pyocd.utility'),
                'pyocd.utility.sockets':module}
        with patch.dict(sys.modules, fake):
            self.assertIs(module.ClientSocket.readline, original)
            self.assertTrue(self.guard.install(timeout=1))
            self.assertFalse(self.guard.install(timeout=1))
            a,b = socket.socketpair()
            try:
                client=module.ClientSocket(a)
                b.close()
                with self.assertRaises(ConnectionAbortedError):client.readline()
                self.assertEqual(a.fileno(),-1)
            finally:a.close();b.close()
        self.assertEqual(self.file.read_text(), ORIGINAL)

    def test_cli_patches_only_the_requested_copy(self):
        result=subprocess.run([sys.executable,str(HELPER),'--patch-file',str(self.file),
                               '--backup-dir',str(self.backups),'--timeout','1'],
                              capture_output=True,text=True,timeout=3)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('"changed": true',result.stdout)

    def test_runtime_install_accepts_intact_disk_guard(self):
        self.guard.patch_file(self.file,self.backups,timeout=1)
        spec=importlib.util.spec_from_file_location('guard_disk_fixture',self.file)
        module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        fake={'pyocd':types.ModuleType('pyocd'),
              'pyocd.utility':types.ModuleType('pyocd.utility'),
              'pyocd.utility.sockets':module}
        with patch.dict(sys.modules,fake):
            self.assertTrue(self.guard.install(timeout=2))
            self.assertFalse(self.guard.install(timeout=2))
        self.assertEqual(len(list(self.backups.glob('*.original'))),1)

    def test_runtime_install_refuses_unknown_existing_method(self):
        namespace={}
        exec(compile(ORIGINAL,str(self.file),'exec'),namespace)
        module=types.ModuleType('unknown_socket_fixture')
        module.ClientSocket=namespace['ClientSocket']
        module.ClientSocket.readline=lambda self:b'user patch\n'
        fake={'pyocd':types.ModuleType('pyocd'),
              'pyocd.utility':types.ModuleType('pyocd.utility'),
              'pyocd.utility.sockets':module}
        with patch.dict(sys.modules,fake),self.assertRaises(ValueError):
            self.guard.install()
        self.assertEqual(module.ClientSocket.readline(None),b'user patch\n')


if __name__ == '__main__':
    unittest.main()
