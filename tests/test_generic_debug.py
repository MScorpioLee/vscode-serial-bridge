import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import types
import unittest
from unittest.mock import patch


HELPERS = Path(__file__).resolve().parents[1] / 'helpers'
sys.path.insert(0, str(HELPERS))
from debug_worker import _actions


class GenericActionTests(unittest.TestCase):
    def test_nonzero_image_breakpoints_are_bounded_by_the_actual_image(self):
        try:
            actions = _actions([{'op': 'breakpoint', 'address': '0x08000004'}], 16,
                               False, image_start=0x08000000)
        except TypeError as error:
            self.fail('Nonzero image addresses are not supported: ' + str(error))
        self.assertEqual(actions, [{'op': 'breakpoint', 'address': 0x08000004}])
        for address in [0, 0x08000003, 0x08000010]:
            with self.subTest(address=address), self.assertRaises(ValueError):
                _actions([{'op': 'breakpoint', 'address': address}], 16, False,
                         image_start=0x08000000)

    def test_configured_read_windows_replace_legacy_identity_and_ram_ranges(self):
        windows = ((0x08000000, 0x08000020), (0x30000000, 0x30000040))
        try:
            actions = _actions([{'op': 'read_memory', 'address': '0x3000003c', 'length': 4}],
                               16, False, image_start=0x08000000, memory_windows=windows)
        except TypeError as error:
            self.fail('Configured debug memory windows are not supported: ' + str(error))
        self.assertEqual(actions[0]['address'], 0x3000003c)
        for address, length in [(0x20000000, 4), (0x00100D90, 4), (0x3000003f, 2)]:
            with self.subTest(address=address), self.assertRaises(ValueError):
                _actions([{'op': 'read_memory', 'address': address, 'length': length}],
                         16, False, memory_windows=windows)
        self.assertEqual(_actions([{'op': 'breakpoint', 'address': 4}], 16, False),
                         [{'op': 'breakpoint', 'address': 4}])


class GenericDebugTests(unittest.TestCase):
    def setUp(self):
        path = HELPERS / 'generic_debug.py'
        self.assertTrue(path.is_file(), 'The fixed-policy generic debug runner is missing')
        spec = importlib.util.spec_from_file_location('generic_debug_under_test', path)
        self.worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.worker)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.image = b'ARM image bytes!'
        self.profile = {'target': 'stm32f103c8', 'image_address': 0x08000000,
                        'flash': [{'start': 0x08000000, 'length': 32},
                                  {'start': 0x08001000, 'length': 16}],
                        'ram': [{'start': 0x20000000, 'length': 64}]}
        self.memory = bytearray(self.image + b'\xA5' * (48 - len(self.image)))
        self.original = bytes(self.memory)
        self.events = []
        self.actions = [{'op': 'halt'}, {'op': 'read_memory', 'address': 0x20000000, 'length': 4}]
        self.request = {'operation': 'debug', 'profile_kind': 'generic', 'timeout': 30,
                        'frequency': 100000, 'actions': self.actions, 'has_pack': False}
        self.report = {'target': 'stm32f103c8', 'profile_kind': 'generic',
                       'chip_profile_sha256': 'a' * 64, 'image_sha256': 'b' * 64,
                       'elf_sha256': 'c' * 64}
        self.gdb_failure = False
        self.mutate_flash = False
        self.identity_failure = False
        self.backup_failure = False
        self.halt_failure = False
        self.after_halt_mutation = False
        self.fixture = self

    def dependencies(self):
        fixture = self

        class Target:
            def halt(self):
                fixture.events.append('halt')
                if fixture.halt_failure:
                    raise RuntimeError('simulated halt error')
                if fixture.after_halt_mutation:
                    fixture.memory[-1] ^= 1
                    fixture.after_halt_mutation = False
            def reset(self):
                fixture.fail('Generic debug must never reset')
            def resume(self):
                fixture.fail('Generic debug must never implicitly resume')

        target = Target()

        class Session:
            def __init__(self):
                self.target = target
            def __enter__(self):
                fixture.events.append('enter')
                return self
            def __exit__(self, *_):
                fixture.events.append('exit')

        class Server:
            port = 54321
            def __init__(self, session, target_running=None):
                fixture.assertIs(session.target, target)
                fixture.assertIs(target_running, False)
                fixture.assertEqual((fixture.root / 'preflash.bin').read_bytes(), fixture.original)
                fixture.assertIn('halt', fixture.events)
            def start(self):
                fixture.events.append('server-start')
            def stop(self, wait=True):
                fixture.events.append('server-stop')
            def join(self, timeout=None):
                pass
            def is_alive(self):
                return False

        modules = {name: types.ModuleType(name) for name in
                   ['pyocd', 'pyocd.gdbserver', 'pyocd.gdbserver.gdbserver']}
        modules['pyocd.gdbserver.gdbserver'].GDBServer = Server

        def open_session(profile, root, uid, driver, frequency, debug=False, has_pack=None):
            fixture.assertTrue(debug)
            fixture.assertIs(has_pack, False, 'Pack loading must follow the verified request flag')
            fixture.assertEqual(uid, 'DAP_001')
            fixture.assertEqual(driver, 'cmsisdap')
            fixture.assertEqual(frequency, 100000)
            fixture.events.append('open')
            return Session()

        def validate_live(target, profile):
            fixture.events.append('identity')
            if fixture.identity_failure:
                raise RuntimeError('identity mismatch')
            return [{'address': 0xE0042000, 'actual': 0x410}]

        def read_flash(target, profile):
            fixture.events.append('read-flash')
            return bytes(fixture.memory)

        def backup_flash(target, profile, root, report):
            fixture.events.append('backup')
            if fixture.backup_failure:
                raise OSError('backup fsync failed')
            raw = bytes(fixture.memory)
            (root / 'preflash.bin').write_bytes(raw)
            report.update({'backup_bytes': 48,
                           'backup_regions': [{'start': 0x08000000, 'length': 32, 'offset': 0},
                                              {'start': 0x08001000, 'length': 16, 'offset': 32}],
                           'backup_sha256': hashlib.sha256(raw).hexdigest()})
            return raw

        def image_from_backup(data, profile, image_bytes):
            return data[:image_bytes]

        def expected_flash(data, profile, image):
            return image + data[len(image):]

        def run_gdb(gdb, root, port, actions, deadline, on_result=None, before_close=None):
            fixture.assertEqual(port, 54321)
            fixture.events.append('gdb')
            completed = [{'op': 'halt', 'records': []}]
            if on_result is not None:
                on_result(completed)
            try:
                if fixture.gdb_failure:
                    raise RuntimeError('primary GDB transport error')
                if fixture.mutate_flash:
                    fixture.memory[-1] ^= 1
                return completed
            finally:
                if before_close is not None:
                    before_close()

        return modules, {'open_session': open_session, 'validate_live_target': validate_live,
                         'read_flash': read_flash, 'backup_flash': backup_flash,
                         'image_from_backup': image_from_backup, 'expected_flash': expected_flash,
                         '_run_gdb': run_gdb, '_gdb_path': lambda: Path('/local/arm-gdb'),
                         'validate_assets': lambda request, root: (self.profile, self.image, dict(self.report)),
                         'validate_actions': lambda actions, profile, size, allow_empty: actions}

    def run_debug(self, **changes):
        modules, replacements = self.dependencies()
        with patch.dict(sys.modules, modules), patch.multiple(self.worker, **replacements):
            return self.worker.run_debug({**self.request, **changes}, self.root, 'DAP_001', 'cmsisdap')

    def test_nonzero_multiple_flash_backup_precedes_halt_and_full_unchanged_receipt(self):
        result = self.run_debug()
        self.assertTrue(result['debugged'])
        self.assertTrue(result['verified'])
        self.assertTrue(result['flash_unchanged'])
        self.assertFalse(result['hardware_programmed'])
        self.assertEqual(result['backup_bytes'], 48)
        self.assertEqual(result['backup_regions'][1], {'start': 0x08001000, 'length': 16, 'offset': 32})
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertLess(self.events.index('identity'), self.events.index('backup'))
        self.assertLess(self.events.index('backup'), self.events.index('halt'))
        self.assertLess(self.events.index('halt'), self.events.index('gdb'))
        self.assertIn('server-stop', self.events)
        report = json.loads((self.root / 'report.json').read_text())
        self.assertEqual(report['status'], 'debugged')
        self.assertEqual((self.root / 'report.json').stat().st_mode & 0o777, 0o600)

    def test_identity_or_backup_failure_never_starts_gdb_or_halts(self):
        for flag in ['identity_failure', 'backup_failure']:
            with self.subTest(flag=flag):
                setattr(self, flag, True)
                self.events.clear()
                with self.assertRaises((RuntimeError, OSError)):
                    self.run_debug()
                self.assertNotIn('halt', self.events)
                self.assertNotIn('gdb', self.events)
                setattr(self, flag, False)

    def test_image_mismatch_keeps_complete_backup_without_debugging(self):
        self.memory[0] ^= 1
        with self.assertRaisesRegex(RuntimeError, 'image|match'):
            self.run_debug()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), bytes(self.memory))
        self.assertNotIn('gdb', self.events)

    def test_flash_change_while_halting_rejects_debugging(self):
        self.after_halt_mutation = True
        with self.assertRaisesRegex(RuntimeError, 'changed|stable'):
            self.run_debug()
        self.assertNotIn('gdb', self.events)
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)

    def test_secondary_flash_change_never_reports_success(self):
        self.mutate_flash = True
        with self.assertRaisesRegex(RuntimeError, 'Flash|changed'):
            self.run_debug()
        report = json.loads((self.root / 'report.json').read_text())
        self.assertFalse(report['verified'])
        self.assertFalse(report['flash_unchanged'])
        self.assertFalse(report['boot_journal_preserved_during_flash'])
        self.assertTrue(report['full_readback_matches'])
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)

    def test_gdb_failure_retains_partial_private_report_and_stops_server(self):
        self.gdb_failure = True
        with self.assertRaisesRegex(RuntimeError, 'primary GDB'):
            self.run_debug()
        report = json.loads((self.root / 'report.json').read_text())
        self.assertEqual(report['status'], 'failed')
        self.assertEqual(report['results'], [{'op': 'halt', 'records': []}])
        self.assertEqual(report['backup_bytes'], 48)
        self.assertIn('server-stop', self.events)

    def test_validate_or_network_executable_request_never_opens_session(self):
        for changes in [{'operation': 'validate'}, {'gdb_path': '/tmp/executable'}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.run_debug(**changes)
        self.assertEqual(self.events, [])

    def test_real_profile_backup_and_session_helpers_preserve_nonzero_flash(self):
        profile = {'schema': 1, 'name': 'stm32-test', 'target': 'stm32f103c8',
                   'image_address': '0x08000000', 'image_fill': 255,
                   'flash': [{'start': '0x08000000', 'length': 32},
                             {'start': '0x08001000', 'length': 16}],
                   'ram': [{'start': '0x20000000', 'length': 64}],
                   'program': [{'start': '0x08000000', 'length': 32}],
                   'protected': [{'start': '0x08001000', 'length': 16}],
                   'identity': [{'address': '0xe0042000', 'width': 32,
                                 'mask': '0xfff', 'value': '0x410'}]}
        header = struct.pack('<16sHHIIIIIHHHHHH', b'\x7fELF\x01\x01\x01' + b'\0' * 9,
                             2, 40, 1, 0x08000001, 52, 0, 0x5000200, 52, 32, 1, 0, 0, 0)
        segment = struct.pack('<IIIIIIII', 1, 256, 0x08000000, 0x08000000,
                              len(self.image), len(self.image), 5, 1)
        elf = (header + segment).ljust(256, b'\0') + self.image
        digest = lambda value: hashlib.sha256(value).hexdigest()
        manifest = {'files': {'bin': {'bytes': len(self.image), 'sha256': digest(self.image)},
                              'elf': {'bytes': len(elf), 'sha256': digest(elf)}},
                    'source_sha256': {'main.c': digest(b'firmware source')}}
        staged = {'image.bin': self.image, 'firmware.elf': elf,
                  'chip-profile.json': json.dumps(profile).encode(),
                  'manifest.json': json.dumps(manifest).encode()}
        for name, data in staged.items():
            (self.root / name).write_bytes(data)
        # Unselected pack files cannot override a validated built-in target.
        (self.root / 'device.pack').write_bytes(b'not a selected pack')
        request = {**self.request, 'target': 'stm32f103c8',
                   'image_sha256': digest(self.image), 'elf_sha256': digest(elf),
                   'manifest_sha256': digest(staged['manifest.json']),
                   'chip_profile_sha256': digest(staged['chip-profile.json'])}
        fixture = self

        class Map:
            def get_region_for_address(self, address, core=None):
                for start, length, flash, ram in [(0x08000000, 32, True, False),
                                                  (0x08001000, 16, True, False),
                                                  (0x20000000, 64, False, True)]:
                    if start <= address < start + length:
                        return types.SimpleNamespace(start=start, end=start + length - 1,
                                                     is_flash=flash, is_ram=ram, is_readable=True)
                return None

        class Target:
            memory_map = Map()
            def read_memory(self, address, transfer_size):
                fixture.assertEqual((address, transfer_size), (0xE0042000, 32))
                return 0x410
            def read_memory_block8(self, address, length):
                offset = address - 0x08000000 if address < 0x08001000 else 32 + address - 0x08001000
                return fixture.memory[offset:offset + length]
            def halt(self):
                fixture.assertEqual((fixture.root / 'preflash.bin').read_bytes(), fixture.original)

        class Session:
            def __init__(self, probe, options):
                fixture.assertNotIn('pack', options)
                fixture.assertFalse(options['auto_unlock'])
                fixture.assertFalse(options['resume_on_disconnect'])
                fixture.assertTrue(options['soft_bkpt_as_hard'])
                fixture.assertEqual(options['stdio_mode'], 'off')
                self.target = Target()
            def __enter__(self):
                return self
            def __exit__(self, *_):
                pass

        class Server:
            port = 54321
            def __init__(self, session, target_running=None):
                fixture.assertFalse(target_running)
            def start(self):
                pass
            def stop(self, wait=True):
                pass
            def join(self, timeout=None):
                pass
            def is_alive(self):
                return False

        modules = {name: types.ModuleType(name) for name in
                   ['pyocd', 'pyocd.core', 'pyocd.core.session', 'pyocd.probe',
                    'pyocd.probe.aggregator', 'pyocd.gdbserver', 'pyocd.gdbserver.gdbserver']}
        modules['pyocd.core.session'].Session = Session
        modules['pyocd.probe.aggregator'].DebugProbeAggregator = types.SimpleNamespace(
            get_probe_with_id=lambda uid: types.SimpleNamespace(unique_id='DAP_001'))
        modules['pyocd.gdbserver.gdbserver'].GDBServer = Server
        def gdb(*args, on_result=None, before_close=None):
            result = [{'op': 'halt', 'records': []}]
            on_result(result)
            before_close()
            return result
        with patch.dict(sys.modules, modules), patch.object(self.worker, '_gdb_path', return_value=Path('/local/gdb')), \
                patch.object(self.worker, '_run_gdb', side_effect=gdb):
            report = self.worker.run_debug(request, self.root, 'DAP_001', 'cmsisdap')
        self.assertTrue(report['debugged'])
        self.assertEqual(report['backup_bytes'], 48)
        self.assertEqual(report['backup_regions'], [{'start': 0x08000000, 'length': 32, 'offset': 0},
                                                   {'start': 0x08001000, 'length': 16, 'offset': 32}])
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), self.original)
        self.assertEqual((self.root / 'preflash.bin').stat().st_mode & 0o777, 0o600)


if __name__ == '__main__':
    unittest.main()
