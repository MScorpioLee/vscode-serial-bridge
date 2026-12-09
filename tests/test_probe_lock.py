import importlib.util
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import unittest

HELPERS = Path(__file__).resolve().parents[1] / 'helpers'
spec = importlib.util.spec_from_file_location('probe_lock_under_test', HELPERS / 'probe_lock.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
ProbeLock = module.ProbeLock


class ProbeLockTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.directory = self.root / 'locks'

    def test_same_physical_probe_conflicts_until_last_owner_closes(self):
        first = ProbeLock('123456789', 'cmsisdap', self.directory).acquire()
        self.addCleanup(first.close)
        self.assertIsInstance(first.fd, int)
        with self.assertRaisesRegex(RuntimeError, 'use|占用'):
            ProbeLock('123456789', 'cmsisdap', self.directory).acquire()
        with ProbeLock('DAP_002', 'cmsisdap', self.directory), ProbeLock('123456789', 'jlink', self.directory):
            pass
        first.close()
        self.assertIsNone(first.fd)
        with ProbeLock('123456789', 'cmsisdap', self.directory) as second:
            self.assertIsInstance(second.fd, int)
        self.assertTrue(list(self.directory.iterdir()), 'a leftover filename is not an active lock')
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        self.assertTrue(all(p.stat().st_mode & 0o777 == 0o600 for p in self.directory.iterdir()))

    def test_parent_close_does_not_release_a_lock_inherited_by_a_worker(self):
        lock = ProbeLock('DAP_001', 'cmsisdap', self.directory).acquire()
        script = 'import os,sys;os.fstat(int(sys.argv[1]));print("ready",flush=True);sys.stdin.read()'
        child = subprocess.Popen([sys.executable, '-c', script, str(lock.fd)], pass_fds=(lock.fd,), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertTrue(select.select([child.stdout], [], [], 3)[0])
            self.assertEqual(child.stdout.readline().strip(), 'ready')
            lock.close()
            with self.assertRaises(RuntimeError):
                ProbeLock('DAP_001', 'cmsisdap', self.directory).acquire()
            child.stdin.close()
            self.assertEqual(child.wait(timeout=3), 0)
            with ProbeLock('DAP_001', 'cmsisdap', self.directory):
                pass
        finally:
            lock.close()
            if child.poll() is None:
                child.kill()
                child.wait(timeout=3)
            for stream in (child.stdin, child.stdout):
                stream.close()

    def test_context_failure_releases_lock_and_unsafe_identities_do_not_create_files(self):
        with self.assertRaises(ValueError):
            with ProbeLock('DAP_001', 'cmsisdap', self.directory):
                raise ValueError('operation failed')
        with ProbeLock('DAP_001', 'cmsisdap', self.directory):
            pass
        for uid, driver in [('../probe','cmsisdap'), ('UID\nopen','cmsisdap'), ('UID;command','cmsisdap'), ('00123','jlink'), ('123','unknown')]:
            with self.subTest(uid=uid,driver=driver), self.assertRaises(ValueError):
                ProbeLock(uid, driver, self.root / 'unused')
        self.assertFalse((self.root / 'unused').exists())

    def test_symlink_directory_and_lock_are_rejected_without_modifying_target(self):
        real = self.root / 'real'
        real.mkdir()
        linked = self.root / 'link'
        linked.symlink_to(real, target_is_directory=True)
        with self.assertRaises((OSError, ValueError)):
            ProbeLock('DAP_001', 'cmsisdap', linked).acquire()
        self.assertEqual(list(real.iterdir()), [])
        with ProbeLock('DAP_001', 'cmsisdap', self.directory):
            pass
        filename, = list(self.directory.iterdir())
        victim = self.root / 'victim'
        victim.write_text('keep me')
        filename.unlink()
        filename.symlink_to(victim)
        with self.assertRaises((OSError, ValueError)):
            ProbeLock('DAP_001', 'cmsisdap', self.directory).acquire()
        self.assertEqual(victim.read_text(), 'keep me')


    def test_cmsis_dap_case_variants_share_one_global_physical_lock(self):
        with ProbeLock('DAP_AbC_001', 'cmsisdap', self.directory):
            with self.assertRaisesRegex(RuntimeError, 'use|占用'):
                ProbeLock('dap_aBc_001', 'cmsisdap', self.directory).acquire()
        with ProbeLock('dap_abc_001', 'cmsisdap', self.directory):
            pass
        self.assertEqual(len(list(self.directory.iterdir())), 1)
