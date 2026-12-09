import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import zipfile

HELPER = Path(__file__).resolve().parents[1] / 'helpers/flash_worker.py'


def load_worker():
    spec = importlib.util.spec_from_file_location('flash_worker_under_test', HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def digest(data):
    return hashlib.sha256(data).hexdigest()


class FlashWorkerTests(unittest.TestCase):
    def setUp(self):
        self.worker = load_worker()
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        image = struct.pack('<I', 0x20000800) + b'\x12' * 252
        (self.root / 'image.bin').write_bytes(image)
        with zipfile.ZipFile(self.root / 'device.pack', 'w') as archive:
            archive.writestr('HDSC.HC32F002.pdsc', '<package><devices /></package>')
        self.manifest = {'board': 'pcb20261130', 'profile': 'sleep38k4_lpuart',
                         'device': 'HC32F002C4PZ', 'open_pin': 'PD05', 'close_pin': 'PD04',
                         'flash_program_region': [0, 0x4400], 'boot_journal_pages': [0x4400, 0x4600],
                         'files': {'bin': {'bytes': len(image), 'sha256': digest(image)}}}
        self.request = {'operation': 'flash', 'target': 'hc32f002c4pb',
                        'board': 'pcb20261130', 'profile': 'sleep38k4_lpuart', 'frequency': 100000}
        self.refresh_files()
        self.events = []
        self.flash = bytearray(b'\xA5' * 0x4800)
        self.original = bytes(self.flash)
        self.product = 'HC32F002C4PB'
        self.pin_count = 20
        self.corrupt_image = False
        self.corrupt_journal = False
        self.commit_error = False
        self.selection = None
        self.lookups = []
        self.probe_native_uid = '870C8F060C85'
        self.probe_available = True
        self.loader_options = None
        fixture = self

        class Target:
            _svd_location = 'non-XML.sfr'
            def read_memory_block8(self, address, length):
                fixture.events.append(('read', address, length))
                if address == 0x00100D90:
                    return fixture.product.encode().ljust(32, b'\0')
                return list(fixture.flash[address:address + length])
            def read32(self, address):
                return {0x00100DB0: 0x4800, 0x00100DB4: 0x800,
                        0x00100DB8: fixture.pin_count << 16 | 512}[address]
            def reset_and_halt(self):
                backup = fixture.root / 'preflash.bin'
                fixture.assertTrue(backup.exists(), 'reset preceded full backup')
                fixture.assertEqual(backup.read_bytes(), fixture.original)
                fixture.events.append(('halt',))
            def reset(self):
                fixture.events.append(('reset',))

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
                return fixture.probe_native_uid

        self.probe = Probe()

        class DebugProbeAggregator:
            @staticmethod
            def get_probe_with_id(uid):
                fixture.lookups.append(uid)
                return fixture.probe if fixture.probe_available else None

        def create_session(probe, **kwargs):
            fixture.selection = {'probe': probe, **kwargs}
            fixture.events.append(('session',))
            return fixture.session

        class FlashLoader:
            def __init__(self, selected, **kwargs):
                fixture.assertIs(selected, fixture.session)
                fixture.loader_options = kwargs
                self.data = None
            def add_data(self, address, data):
                fixture.assertEqual(address, 0)
                self.data = bytes(data)
            def commit(self):
                fixture.assertEqual((fixture.root / 'preflash.bin').read_bytes(), fixture.original)
                fixture.events.append(('commit',))
                if fixture.commit_error:
                    raise RuntimeError('simulated transport interruption')
                fixture.flash[:len(self.data)] = self.data
                if fixture.corrupt_image:
                    fixture.flash[4] ^= 1
                if fixture.corrupt_journal:
                    fixture.flash[0x4400] ^= 1

        self.modules = {}
        for name in ['pyocd', 'pyocd.core', 'pyocd.core.session',
                     'pyocd.probe', 'pyocd.probe.aggregator', 'pyocd.flash', 'pyocd.flash.loader']:
            self.modules[name] = types.ModuleType(name)
        self.modules['pyocd.core.session'].Session = create_session
        self.modules['pyocd.probe.aggregator'].DebugProbeAggregator = DebugProbeAggregator
        self.modules['pyocd.flash.loader'].FlashLoader = FlashLoader

    def refresh_files(self):
        (self.root / 'manifest.json').write_text(json.dumps(self.manifest))
        for name, field in [('image.bin', 'image_sha256'), ('device.pack', 'pack_sha256'),
                            ('manifest.json', 'manifest_sha256')]:
            self.request[field] = digest((self.root / name).read_bytes())

    def run_flash(self, **changes):
        request = {**self.request, **changes}
        with patch.dict(sys.modules, self.modules):
            return self.worker.run_flash(request, self.root, '870C8F060C85', 'cmsisdap')

    def test_validation_never_imports_pyocd_or_creates_backup(self):
        import builtins
        original = builtins.__import__
        def guarded(name, *args, **kwargs):
            if name.startswith('pyocd'):
                raise AssertionError('validation tried to load a probe backend')
            return original(name, *args, **kwargs)
        with patch('builtins.__import__', side_effect=guarded):
            result = self.worker.validate_request({**self.request, 'operation': 'validate'}, self.root)
        self.assertTrue(result['validated'])
        self.assertNotIn('verified', result)
        self.assertFalse((self.root / 'preflash.bin').exists())
        self.assertEqual(self.events, [])

    def test_full_backup_precedes_halt_program_and_full_verification(self):
        report = self.run_flash()
        self.assertTrue(report['verified'])
        self.assertTrue(report['full_readback_matches'])
        self.assertTrue(report['boot_journal_preserved_during_flash'])
        self.assertEqual(report['flash_backup'], 'preflash.bin')
        self.assertEqual(report['backup_sha256'], digest(self.original))
        self.assertEqual(report['frequency'], 100000)
        self.assertEqual(report['manifest_device'], 'HC32F002C4PZ')
        self.assertEqual(report['open_pin'], 'PD05')
        self.assertEqual((self.root / 'preflash.bin').stat().st_mode & 0o777, 0o600)
        self.assertLess(self.events.index(('read', 0, 0x4800)), self.events.index(('halt',)))
        self.assertLess(self.events.index(('halt',)), self.events.index(('commit',)))
        self.assertEqual(self.events.count(('read', 0x4400, 1024)), 2)
        self.assertIn(('read', 0, 256), self.events)
        self.assertEqual(self.events[-2:], [('reset',), ('exit',)])
        self.assertEqual(self.loader_options, {'chip_erase': 'sector', 'smart_flash': False})
        self.assertIsNone(self.session.target._svd_location)
        self.assertEqual(self.lookups, ['cmsisdap:870C8F060C85'])
        self.assertIs(self.selection['probe'], self.probe)
        options = self.selection['options']
        self.assertEqual(options['target_override'], 'hc32f002c4pb')
        self.assertTrue(options['pack.debug_sequences.enable'])
        self.assertTrue(options['no_config'])
        self.assertFalse(options['auto_unlock'])
        self.assertFalse(options['resume_on_disconnect'])
        self.assertEqual(options['connect_mode'], 'attach')
        self.assertEqual(options['frequency'], 100000)

    def test_jlink_uses_exact_serial_and_does_not_enable_target_power(self):
        self.probe_native_uid = '601012352'
        with patch.dict(sys.modules, self.modules):
            self.worker.run_flash(self.request, self.root, '601012352', 'jlink')
        self.assertEqual(self.lookups, ['jlink:601012352'])
        self.assertIs(self.selection['probe'], self.probe)
        self.assertIs(self.selection['options']['jlink.power'], False)

    def test_short_uid_cannot_select_a_probe_with_a_longer_matching_identifier(self):
        with patch.dict(sys.modules, self.modules):
            with self.assertRaisesRegex(RuntimeError, 'identity|probe'):
                self.worker.run_flash(self.request, self.root, '870C8F', 'cmsisdap')
        self.assertIsNone(self.selection)
        self.assertNotIn(('enter',), self.events)
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_wrong_full_uid_from_backend_is_rejected_before_session_creation(self):
        self.probe_native_uid = 'OTHER870C8F060C85'
        with self.assertRaisesRegex(RuntimeError, 'identity|probe'):
            self.run_flash()
        self.assertIsNone(self.selection)
        self.assertNotIn(('enter',), self.events)

    def test_full_cmsis_uid_match_is_case_insensitive_but_lookup_preserves_raw_serial(self):
        with patch.dict(sys.modules, self.modules):
            report = self.worker.run_flash(self.request, self.root, '870c8f060c85', 'cmsisdap')
        self.assertEqual(self.lookups, ['cmsisdap:870c8f060c85'])
        self.assertIs(self.selection['probe'], self.probe)
        self.assertTrue(report['verified'])

    def test_unavailable_exact_lookup_has_no_fuzzy_fallback_or_session(self):
        self.probe_available = False
        with self.assertRaisesRegex(RuntimeError, 'unavailable'):
            self.run_flash()
        self.assertEqual(self.lookups, ['cmsisdap:870C8F060C85'])
        self.assertIsNone(self.selection)
        self.assertEqual(self.events, [])

    def test_jlink_short_or_noncanonical_serial_never_creates_a_session(self):
        self.probe_native_uid = '601012352'
        for uid, error in [('601', RuntimeError), ('0601012352', ValueError)]:
            with self.subTest(uid=uid), patch.dict(sys.modules, self.modules):
                with self.assertRaises(error):
                    self.worker.run_flash(self.request, self.root, uid, 'jlink')
        self.assertIsNone(self.selection)
        self.assertNotIn(('enter',), self.events)
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_wrong_chip_or_pin_count_does_not_back_up_reset_or_program(self):
        for product, pins in [('HC32F460', 20), ('HC32F002C4PB', 24)]:
            with self.subTest(product=product, pins=pins):
                self.product, self.pin_count = product, pins
                self.events.clear()
                with self.assertRaisesRegex((ValueError, RuntimeError), 'target|Target|identity|Identity'):
                    self.run_flash()
                self.assertNotIn(('halt',), self.events)
                self.assertNotIn(('commit',), self.events)
                self.assertNotIn(('reset',), self.events)
                self.assertFalse((self.root / 'preflash.bin').exists())

    def test_image_mismatch_preserves_backup_and_does_not_reset(self):
        self.corrupt_image = True
        with self.assertRaisesRegex(RuntimeError, 'readback|image'):
            self.run_flash()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertNotIn(('reset',), self.events)

    def test_journal_mismatch_preserves_backup_and_does_not_reset(self):
        self.corrupt_journal = True
        with self.assertRaisesRegex(RuntimeError, 'journal|Journal'):
            self.run_flash()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertNotIn(('reset',), self.events)

    def test_commit_error_is_not_retried_or_reset(self):
        self.commit_error = True
        with self.assertRaisesRegex(RuntimeError, 'transport interruption'):
            self.run_flash()
        self.assertEqual(self.events.count(('commit',)), 1)
        self.assertNotIn(('reset',), self.events)
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)

    def test_existing_backup_is_never_overwritten(self):
        (self.root / 'preflash.bin').write_bytes(b'previous irreplaceable backup')
        with self.assertRaises((ValueError, FileExistsError)):
            self.run_flash()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), b'previous irreplaceable backup')
        self.assertEqual(self.events, [])

    def test_request_bounds_and_hashes_reject_before_probe_selection(self):
        cases = [{'target': 'cortex_m'}, {'operation': 'shell'}, {'frequency': 2000001},
                 {'frequency': 9999}, {'frequency': True}, {'board': 'different'},
                 {'profile': 'different'}, {'image_sha256': '0' * 64},
                 {'manifest_sha256': '0' * 64}, {'pack_sha256': '0' * 64}]
        for changes in cases:
            with self.subTest(changes=changes), self.assertRaises((ValueError, RuntimeError)):
                self.run_flash(**changes)
        self.assertEqual(self.events, [])

    def test_size_stack_pointer_and_preserved_region_are_enforced(self):
        for image in [b'x' * 191, b'x' * 0x4401, struct.pack('<I', 0x20001000) + b'x' * 252]:
            with self.subTest(size=len(image)):
                (self.root / 'image.bin').write_bytes(image)
                self.manifest['files']['bin'] = {'bytes': len(image), 'sha256': digest(image)}
                self.refresh_files()
                with self.assertRaises((ValueError, RuntimeError)):
                    self.run_flash()
        self.assertEqual(self.events, [])

    def test_input_symlinks_are_refused_without_probe_selection(self):
        target = self.root / 'unrelated.bin'
        target.write_bytes((self.root / 'image.bin').read_bytes())
        (self.root / 'image.bin').unlink()
        (self.root / 'image.bin').symlink_to(target)
        with self.assertRaises((OSError, ValueError)):
            self.run_flash()
        self.assertEqual(self.events, [])

    def test_validate_operation_cannot_be_misused_to_flash(self):
        with self.assertRaisesRegex(ValueError, 'operation'):
            self.run_flash(operation='validate')
        self.assertEqual(self.events, [])

    def test_backup_fsync_failure_prevents_halt_or_programming(self):
        with patch.object(self.worker.os, 'fsync', side_effect=OSError('simulated storage failure')):
            with self.assertRaisesRegex(OSError, 'storage failure'):
                self.run_flash()
        self.assertNotIn(('halt',), self.events)
        self.assertNotIn(('commit',), self.events)
        self.assertNotIn(('reset',), self.events)
        self.assertFalse((self.root / 'preflash.bin').exists())
        self.assertEqual(bytes(self.flash), self.original)

    def test_incomplete_flash_backup_prevents_halt_or_programming(self):
        self.flash.pop()
        with self.assertRaisesRegex(RuntimeError, 'Incomplete full Flash backup'):
            self.run_flash()
        self.assertNotIn(('halt',), self.events)
        self.assertNotIn(('commit',), self.events)
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_invalid_device_pack_is_rejected_before_probe_selection(self):
        (self.root / 'device.pack').write_bytes(b'not a pack archive')
        self.refresh_files()
        with self.assertRaisesRegex(ValueError, 'pack'):
            self.run_flash()
        self.assertEqual(self.events, [])

    def test_cli_validate_is_json_only_and_does_not_require_probe_dependencies(self):
        import subprocess
        (self.root / 'request.json').write_text(json.dumps({**self.request, 'operation': 'validate'}))
        process = subprocess.run(
            [sys.executable, str(HELPER), '--request', str(self.root / 'request.json'),
             '--job-dir', str(self.root), '--uid', '870C8F060C85', '--driver', 'cmsisdap'],
            capture_output=True, text=True, timeout=5)
        self.assertEqual(process.returncode, 0, process.stderr)
        frames = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0]['type'], 'result')
        self.assertTrue(frames[0]['result']['validated'])
        self.assertNotIn('verified', frames[0]['result'])
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_cli_rejects_wrong_target_before_opening_probe_and_reports_no_backup(self):
        import subprocess
        (self.root / 'request.json').write_text(json.dumps({**self.request, 'target': 'cortex_m'}))
        process = subprocess.run(
            [sys.executable, str(HELPER), '--request', str(self.root / 'request.json'),
             '--job-dir', str(self.root), '--uid', '870C8F060C85', '--driver', 'cmsisdap'],
            capture_output=True, text=True, timeout=5)
        self.assertEqual(process.returncode, 1)
        frames = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual(len(frames), 1)
        self.assertEqual(frames[0]['type'], 'error')
        self.assertFalse(frames[0]['backup_retained'])
        self.assertIn('HC32F002', frames[0]['message'])
