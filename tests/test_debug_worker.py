import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import textwrap
import threading
import types
import unittest
from unittest.mock import patch
import zipfile


HELPER = Path(__file__).resolve().parents[1] / 'helpers/debug_worker.py'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def arm_elf(image, machine=40, corrupt=False):
    # The actual F002 linker has flash code and RAM .data with flash LMA.
    code, data = image[:-16], image[-16:]
    header = struct.pack('<16sHHIIIIIHHHHHH',
                         b'\x7fELF\x01\x01\x01' + b'\0' * 9,
                         2, machine, 1, 0x81, 52, 0, 0x5000200,
                         52, 32, 2, 0, 0, 0)
    first = struct.pack('<IIIIIIII', 1, 0x100, 0, 0, len(code), len(code), 5, 0x100)
    second = struct.pack('<IIIIIIII', 1, 0x200, 0x20000000, len(code),
                         len(data), len(data) + 64, 6, 0x100)
    if corrupt:
        code = code[:8] + bytes([code[8] ^ 1]) + code[9:]
    return (header + first + second).ljust(0x100, b'\0') + code + b'\0' * (0x200 - 0x100 - len(code)) + data


class DebugWorkerTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(HELPER.exists(), 'The fixed-policy local debug worker has not been implemented')
        with patch.dict(sys.path_importer_cache):
            sys.path.insert(0, str(HELPER.parent))
            try:
                spec = importlib.util.spec_from_file_location('debug_worker_under_test', HELPER)
                self.worker = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(self.worker)
            finally:
                sys.path.pop(0)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.image = struct.pack('<I', 0x20000800) + b'\x12' * 252
        (self.root / 'image.bin').write_bytes(self.image)
        (self.root / 'firmware.elf').write_bytes(arm_elf(self.image))
        with zipfile.ZipFile(self.root / 'device.pack', 'w') as archive:
            archive.writestr('HDSC.HC32F002.pdsc', '<package><devices /></package>')
        self.manifest = {'board': 'pcb20261130', 'profile': 'sleep38k4_lpuart',
                         'device': 'HC32F002C4PZ',
                         'flash_program_region': [0, 0x4400], 'boot_journal_pages': [0x4400, 0x4600],
                         'files': {'bin': {'bytes': len(self.image), 'sha256': digest(self.image)}}}
        self.request = {'operation': 'debug', 'target': 'hc32f002c4pb',
                        'board': 'pcb20261130', 'profile': 'sleep38k4_lpuart',
                        'actions': [{'op': 'halt'}, {'op': 'registers'}]}
        self.refresh_files()
        self.flash = bytearray(self.image + b'\xA5' * (0x4800 - len(self.image)))
        self.original = bytes(self.flash)
        self.events = []
        self.lookups = []
        self.selected_options = None
        self.probe_uid = '870C8F060C85'
        self.product = 'HC32F002C4PB'
        self.pin_count = 20
        self.server_count = 0
        self.gdb_error = False
        self.gdb_mutates = None
        self.server_stopped = False
        self.simulate_detach = False
        self.halt_error = False
        fixture = self

        class Target:
            _svd_location = 'not-XML.sfr'
            def read_memory_block8(self, address, length):
                fixture.events.append(('read', address, length))
                if address == 0x00100D90:
                    return fixture.product.encode().ljust(32, b'\0')
                return list(fixture.flash[address:address + length])
            def read32(self, address):
                return {0x00100DB0: 0x4800, 0x00100DB4: 0x800,
                        0x00100DB8: fixture.pin_count << 16 | 512}[address]
            def halt(self):
                if fixture.halt_error:
                    raise RuntimeError('USB disconnected during cleanup halt')
                fixture.assertEqual((fixture.root / 'preflash.bin').read_bytes(), fixture.original)
                fixture.events.append(('halt',))
            def reset(self):
                fixture.fail('debugging must never reset the target')
            def reset_and_halt(self):
                fixture.fail('debugging must never reset the target')
            def resume(self):
                fixture.fail('the worker must not implicitly resume the target')

        class Session:
            target = Target()
            def __enter__(self):
                fixture.events.append(('enter',))
                return self
            def __exit__(self, *_):
                fixture.events.append(('exit',))

        self.session = Session()

        class Probe:
            @property
            def unique_id(self):
                return fixture.probe_uid

        class Aggregator:
            @staticmethod
            def get_probe_with_id(uid):
                fixture.lookups.append(uid)
                return Probe()

        def session(probe, options):
            fixture.selected_options = options
            fixture.events.append(('session',))
            return fixture.session

        class GDBServer:
            port = 12345
            def __init__(self, selected, **kwargs):
                fixture.assertIs(selected, fixture.session)
                fixture.server_count += 1
                fixture.assertEqual((fixture.root / 'preflash.bin').read_bytes(), fixture.original)
                fixture.assertIn(('halt',), fixture.events)
                self.target = selected.target
                self.lock = threading.RLock()
                self.client_sessions_lock = threading.RLock()
                self.client_sessions = [types.SimpleNamespace(is_attached_to_target=True,
                                                              is_socket_connected=False)]
                self.persist = True
                self.shutdown_event = threading.Event()
            def start(self):
                fixture.events.append(('gdbserver',))
            def stop(self, wait=True):
                fixture.server_stopped = True
                if fixture.simulate_detach:
                    self.notify_client_detached(self.client_sessions[0])
            def notify_client_detached(self, client):
                # This matches the unsafe default in pyOCD 0.46.1.
                self.target.resume()
            def _release_active_run_client(self, client):
                pass
            def join(self, timeout=None):
                pass
            def is_alive(self):
                return False

        self.modules = {name: types.ModuleType(name) for name in
                        ['pyocd', 'pyocd.core', 'pyocd.core.session', 'pyocd.probe',
                         'pyocd.probe.aggregator', 'pyocd.gdbserver', 'pyocd.gdbserver.gdbserver']}
        self.modules['pyocd.core.session'].Session = session
        self.modules['pyocd.probe.aggregator'].DebugProbeAggregator = Aggregator
        self.modules['pyocd.gdbserver.gdbserver'].GDBServer = GDBServer
        self.gdb = self.root / 'local-gdb'
        self.gdb.write_text('#!/usr/bin/env python3\n' + textwrap.dedent(r'''
            import json, os, re, sys, time
            from pathlib import Path
            root = Path.cwd()
            (root / 'gdb-pid').write_text(str(os.getpid()))
            (root / 'gdb-argv.json').write_text(json.dumps(sys.argv[1:]))
            print('(gdb)', flush=True)
            for line in sys.stdin:
                with (root / 'gdb-commands.txt').open('a') as stream:
                    stream.write(line)
                token, command = re.match(r'(\d+)(.*)', line.strip()).groups()
                if command.startswith('-exec-continue') or command.startswith('-exec-step') or command.startswith('-exec-next'):
                    print(token + '^running', flush=True)
                    print('*running,thread-id="all"', flush=True)
                    if not (root / 'gdb-never-stops').exists():
                        print('*stopped,reason="end-stepping-range",frame={addr="0x80"}', flush=True)
                elif command.startswith('-exec-interrupt'):
                    print(token + '^done', flush=True)
                    print('*stopped,reason="signal-received",signal-name="SIGINT"', flush=True)
                elif command.startswith('-data-list-register-values'):
                    if (root / 'gdb-fail').exists():
                        print(token + '^error,msg="simulated GDB read failure"', flush=True)
                    else:
                        print(token + '^done,register-values=[{number="0",value="0x1234"}]', flush=True)
                elif command.startswith('-target-select'):
                    print(token + '^connected', flush=True)
                    print('*stopped,reason="signal-received"', flush=True)
                else:
                    print(token + '^done', flush=True)
        '''))
        self.gdb.chmod(0o700)

    def refresh_files(self):
        elf = (self.root / 'firmware.elf').read_bytes()
        self.manifest['files']['elf'] = {'bytes': len(elf), 'sha256': digest(elf)}
        (self.root / 'manifest.json').write_text(json.dumps(self.manifest))
        for name, field in [('image.bin', 'image_sha256'), ('device.pack', 'pack_sha256'),
                            ('manifest.json', 'manifest_sha256'), ('firmware.elf', 'elf_sha256')]:
            self.request[field] = digest((self.root / name).read_bytes())

    def run_debug(self, uid='870C8F060C85', driver='cmsisdap', **changes):
        with patch.dict(sys.modules, self.modules), patch.dict(os.environ, {'SERIALBRIDGE_GDB_PATH': str(self.gdb)}):
            return self.worker.run_debug({**self.request, **changes}, self.root, uid, driver)

    def commands(self):
        return (self.root / 'gdb-commands.txt').read_text()

    def test_check_validates_elf_bin_and_manifest_without_importing_probe_backend(self):
        import builtins
        original = builtins.__import__
        def guarded(name, *args, **kwargs):
            if name.startswith('pyocd'):
                raise AssertionError('validation tried to load a probe backend')
            return original(name, *args, **kwargs)
        request = {**self.request, 'operation': 'validate', 'debug_materials': True, 'actions': []}
        with patch('builtins.__import__', side_effect=guarded):
            result = self.worker.validate_debug_request(request, self.root)
        self.assertTrue(result['validated'])
        self.assertEqual(result['elf_sha256'], digest((self.root / 'firmware.elf').read_bytes()))
        self.assertEqual(self.events, [])
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_elf_hash_architecture_and_load_segments_must_match_the_image(self):
        for case in ['hash', 'manifest', 'architecture', 'segments']:
            with self.subTest(case=case):
                (self.root / 'firmware.elf').write_bytes(arm_elf(self.image))
                self.refresh_files()
                if case == 'hash':
                    self.request['elf_sha256'] = '0' * 64
                elif case == 'manifest':
                    del self.manifest['files']['elf']
                    (self.root / 'manifest.json').write_text(json.dumps(self.manifest))
                    self.request['manifest_sha256'] = digest((self.root / 'manifest.json').read_bytes())
                else:
                    (self.root / 'firmware.elf').write_bytes(arm_elf(self.image, machine=3 if case == 'architecture' else 40,
                                                                  corrupt=case == 'segments'))
                    self.refresh_files()
                with self.assertRaisesRegex(ValueError, 'ELF|elf|ARM|image|symbol'):
                    self.worker.validate_debug_request(self.request, self.root)
        self.assertEqual(self.events, [])

    def test_unsafe_actions_and_network_gdb_path_are_rejected_before_hardware(self):
        cases = [dict(actions=[]), dict(gdb_path='/tmp/uploaded-executable'),
                 dict(actions=[{'op': 'monitor', 'command': 'erase'}]),
                 dict(actions=[{'op': 'locals', 'expression': 'system("rm")'}]),
                 dict(actions=[{'op': 'continue', 'wait_ms': 5001}]),
                 dict(actions=[{'op': 'step', 'count': 17}]),
                 dict(actions=[{'op': 'read_memory', 'address': '0x40000000', 'length': 4}]),
                 dict(actions=[{'op': 'read_memory', 'address': '0x200007ff', 'length': 2}]),
                 dict(actions=[{'op': 'breakpoint', 'address': '0x4400'}]),
                 dict(actions=[{'op': 'breakpoint', 'address': '0x81;monitor erase'}])]
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.run_debug(**changes)
        self.assertEqual(self.events, [])

    def test_complete_backup_precedes_halt_and_gdb_and_flash_is_verified_afterwards(self):
        actions = [{'op': 'halt'}, {'op': 'breakpoint', 'address': '0x80'}, {'op': 'registers'},
                   {'op': 'continue', 'wait_ms': 50}, {'op': 'step', 'count': 2}, {'op': 'next'},
                   {'op': 'backtrace', 'limit': 4}, {'op': 'locals'},
                   {'op': 'read_memory', 'address': '0x20000000', 'length': 16}]
        result = self.run_debug(actions=actions, timeout=180)
        for field in ['debugged', 'verified', 'flash_unchanged', 'full_readback_matches',
                      'boot_journal_preserved_during_flash']:
            self.assertIs(result[field], True)
        self.assertIs(result['hardware_programmed'], False)
        self.assertEqual(result['backup_sha256'], digest(self.original))
        self.assertEqual(result['flash_backup'], 'preflash.bin')
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertEqual((self.root / 'preflash.bin').stat().st_mode & 0o777, 0o600)
        self.assertLess(self.events.index(('read', 0, 0x4800)), self.events.index(('halt',)))
        self.assertEqual(self.events.count(('read', 0, 0x4800)), 3)
        self.assertTrue(self.server_stopped)
        self.assertEqual(len(result['results']), len(actions))
        self.assertIn('-break-insert -h *0x80', self.commands())
        self.assertIn('-break-delete', self.commands())
        self.assertNotIn('monitor', self.commands())
        self.assertNotIn('-target-download', self.commands())
        self.assertNotIn('-target-detach', self.commands())
        self.assertLess(self.commands().index('-gdb-set may-write-memory off'),
                        self.commands().index('-target-select'))
        argv = json.loads((self.root / 'gdb-argv.json').read_text())
        self.assertIn('-nx', argv)
        self.assertIn('-nh', argv)
        self.assertIn('set auto-load off', argv)
        self.assertIn('set debuginfod enabled off', argv)
        options = self.selected_options
        self.assertFalse(options['auto_unlock'])
        self.assertFalse(options['resume_on_disconnect'])
        self.assertTrue(options['serve_local_only'])
        self.assertTrue(options['soft_bkpt_as_hard'])
        self.assertEqual(options['stdio_mode'], 'off')
        self.assertEqual(options['gdbserver_port'], 0)
        self.assertEqual(options['connect_mode'], 'attach')
        self.assertIsNone(self.session.target._svd_location)

    def test_continue_is_interrupted_at_the_requested_bound_and_finishes_halted(self):
        (self.root / 'gdb-never-stops').touch()
        result = self.run_debug(actions=[{'op': 'continue', 'wait_ms': 10}])
        self.assertTrue(result['debugged'])
        self.assertIn('-exec-interrupt --all', self.commands())
        self.assertTrue(result['results'][0]['interrupted'])
        self.assertEqual(self.events[-2:], [('read', 0, 0x4800), ('exit',)])

    def test_image_mismatch_retains_backup_and_never_opens_a_gdbserver(self):
        self.flash[8] ^= 1
        self.original = bytes(self.flash)
        with self.assertRaisesRegex(RuntimeError, 'image|program'):
            self.run_debug()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertEqual(self.server_count, 0)
        self.assertNotIn(('halt',), self.events)

    def test_wrong_identity_does_not_back_up_or_halt(self):
        self.product = 'HC32F460'
        with self.assertRaisesRegex(RuntimeError, 'identity'):
            self.run_debug()
        self.assertFalse((self.root / 'preflash.bin').exists())
        self.assertEqual(self.server_count, 0)
        self.assertNotIn(('halt',), self.events)

    def test_short_probe_uid_is_rejected_before_session_creation(self):
        with self.assertRaisesRegex(RuntimeError, 'identity|UID'):
            self.run_debug(uid='870C8F')
        self.assertEqual(self.lookups, ['cmsisdap:870C8F'])
        self.assertEqual(self.events, [])

    def test_exact_uid_casing_policy_and_jlink_no_target_power(self):
        result = self.run_debug(uid='870c8f060c85')
        self.assertTrue(result['debugged'])
        self.assertEqual(self.lookups, ['cmsisdap:870c8f060c85'])
        (self.root / 'preflash.bin').unlink()
        self.probe_uid = '601012352'
        self.run_debug(uid='601012352', driver='jlink')
        self.assertIs(self.selected_options['jlink.power'], False)

    def test_gdb_error_closes_server_and_preserves_backup_without_resume(self):
        (self.root / 'gdb-fail').touch()
        with self.assertRaisesRegex(RuntimeError, 'GDB|simulated'):
            self.run_debug()
        self.assertTrue(self.server_stopped)
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertEqual(self.events[-1], ('exit',))

    def test_flash_or_journal_changes_during_debug_cannot_report_success(self):
        original_runner = self.worker._run_gdb
        def mutating(*args, **kwargs):
            result = original_runner(*args, **kwargs)
            self.flash[0x4400] ^= 1
            return result
        with patch.object(self.worker, '_run_gdb', side_effect=mutating):
            with self.assertRaisesRegex(RuntimeError, 'Flash|journal|changed'):
                self.run_debug()
        self.assertTrue(self.server_stopped)
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)

    def test_completed_results_and_failure_are_retained_in_private_report(self):
        (self.root / 'gdb-fail').touch()
        with self.assertRaisesRegex(RuntimeError, 'GDB|simulated'):
            self.run_debug(actions=[{'op': 'halt'}, {'op': 'read_memory', 'address': 0, 'length': 4},
                                    {'op': 'registers'}])
        report_file = self.root / 'report.json'
        self.assertTrue(report_file.exists(), 'GDB failure discarded completed inspection results')
        report = json.loads(report_file.read_text())
        self.assertEqual(report['status'], 'failed')
        self.assertEqual([item['op'] for item in report['results']], ['halt', 'read_memory'])
        self.assertEqual(report['backup_sha256'], digest(self.original))
        self.assertIn('GDB', report['error'])
        self.assertIs(report['hardware_programmed'], False)
        self.assertEqual(report_file.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(ProcessLookupError):
            os.kill(int((self.root / 'gdb-pid').read_text()), 0)

    def test_successful_report_is_persisted_and_corrupt_journal_is_reported_explicitly(self):
        self.run_debug()
        report_file = self.root / 'report.json'
        self.assertTrue(report_file.exists(), 'Successful result was not persisted')
        report = json.loads(report_file.read_text())
        self.assertEqual(report['status'], 'debugged')
        self.assertTrue(report['flash_unchanged'])
        (self.root / 'preflash.bin').unlink()
        original_runner = self.worker._run_gdb
        def mutating(*args, **kwargs):
            result = original_runner(*args, **kwargs)
            self.flash[0x4400] ^= 1
            return result
        with patch.object(self.worker, '_run_gdb', side_effect=mutating):
            with self.assertRaisesRegex(RuntimeError, 'journal|changed'):
                self.run_debug()
        failed = json.loads((self.root / 'report.json').read_text())
        self.assertEqual(failed['status'], 'failed')
        self.assertFalse(failed['flash_unchanged'])
        self.assertFalse(failed['boot_journal_preserved_during_flash'])
        self.assertEqual(len(failed['results']), 2)

    def test_gdb_client_detach_never_resumes_target_even_briefly(self):
        self.simulate_detach = True
        self.assertTrue(self.run_debug()['debugged'])
        self.assertTrue(self.server_stopped)

    def test_selector_registration_failure_reaps_gdb_subprocess(self):
        processes = []
        real_popen = self.worker.subprocess.Popen
        def popen(*args, **kwargs):
            process = real_popen(*args, **kwargs)
            processes.append(process)
            return process
        selector = types.SimpleNamespace(register=lambda *_: (_ for _ in ()).throw(OSError('selector failed')),
                                         close=lambda: None)
        try:
            with patch.object(self.worker.selectors, 'DefaultSelector', return_value=selector), \
                    patch.object(self.worker.subprocess, 'Popen', side_effect=popen):
                with self.assertRaisesRegex(OSError, 'selector failed'):
                    self.worker._run_gdb(self.gdb, self.root, 12345, [], self.worker.time.monotonic() + 5)
            self.assertEqual(len(processes), 1)
            self.assertIsNotNone(processes[0].poll(), 'GDB was orphaned after selector registration failed')
        finally:
            for process in processes:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                for stream in (process.stdin, process.stdout):
                    if stream is not None:
                        stream.close()

    def test_cleanup_halt_error_still_stops_server_and_preserves_primary_error(self):
        original_runner = self.worker._run_gdb
        def failing(*args, **kwargs):
            original_runner(*args, **kwargs)
            self.halt_error = True
            raise RuntimeError('primary debug transport error')
        with patch.object(self.worker, '_run_gdb', side_effect=failing):
            with self.assertRaisesRegex(RuntimeError, 'primary debug transport error'):
                self.run_debug()
        self.assertTrue(self.server_stopped)
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)


if __name__ == '__main__':
    unittest.main()
