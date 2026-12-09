import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from test_chip_profile import HELPERS, profile_fixture, sha, stage_assets


class GenericWorkerTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue((HELPERS / 'generic_worker.py').exists(), 'generic worker is not implemented')
        sys.path.insert(0, str(HELPERS))
        self.addCleanup(lambda: sys.path.remove(str(HELPERS)))
        self.worker = importlib.import_module('generic_worker')
        self.chip = importlib.import_module('chip_profile')
        directory = tempfile.TemporaryDirectory(); self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.base = 0x08000000
        self.events = []
        self.native_uid = '870C8F060C85'
        self.identity = 0x10410
        self.corrupt_outside = False
        self.flash_type = True
        self.no_algorithm = False
        self.halt_mutates = False
        self.loader_options = None
        self.commit_error = False
        self.pack_connect_resets = False
        self.programmed = None
        self.regions = []
        self.memory = {}
        fixture = self

        class Algorithm:
            def get_sector_info(self, address):
                for start, size in fixture.sectors:
                    if start <= address < start + size:
                        return types.SimpleNamespace(base_addr=start, size=size)
            def get_page_info(self, address):
                return types.SimpleNamespace(base_addr=address // fixture.page_size * fixture.page_size,
                                             size=fixture.page_size)

        self.algorithm = Algorithm()
        class MemoryMap:
            def get_region_for_address(self, address, *_):
                return next((r for r in fixture.regions if r.start <= address <= r.end), None)
        class Target:
            _svd_location = 'ignored.sfr'
            memory_map = MemoryMap()
            def read_memory_block8(self, address, length):
                fixture.events.append(('read', address, length))
                return [fixture.memory[address + index] for index in range(length)]
            def read_memory(self, address, transfer_size=32):
                fixture.events.append(('identity', address, transfer_size))
                return fixture.identity
            def halt(self):
                fixture.assertTrue((fixture.root / 'preflash.bin').exists(), 'halt before durable backup')
                fixture.events.append(('halt',))
                if fixture.halt_mutates: fixture.memory[fixture.base + 1800] ^= 1
            def reset(self): fixture.events.append(('reset',))
            def reset_and_halt(self): fixture.fail('must use halt without reset before programming')
        class Session:
            target = Target()
            def __enter__(self):
                fixture.events.append(('enter',))
                if fixture.pack_connect_resets and fixture.session_options['pack.debug_sequences.enable']:
                    fixture.assertTrue((fixture.root / 'preflash.bin').exists(), 'pack DebugCoreStart reset before backup')
                    self.target.reset()
                return self
            def __exit__(self, *_): fixture.events.append(('exit',))
        self.session = Session()
        def session(probe, options):
            fixture.session_options = options
            fixture.events.append(('session',))
            return fixture.session
        class Aggregator:
            @staticmethod
            def get_probe_with_id(uid):
                fixture.events.append(('lookup', uid))
                return types.SimpleNamespace(unique_id=fixture.native_uid)
        class Loader:
            def __init__(self, selected, **kwargs): fixture.loader_options = kwargs
            def add_data(self, address, data): fixture.programmed = (address, bytes(data))
            def commit(self):
                fixture.events.append(('commit',))
                fixture.assertTrue((fixture.root / 'preflash.bin').exists())
                if fixture.commit_error: raise RuntimeError('simulated program failure')
                address, data = fixture.programmed
                fixture.memory.update({address + index: value for index, value in enumerate(data)})
                if fixture.corrupt_outside: fixture.memory[fixture.base + 1800] ^= 1
        self.modules = {n: types.ModuleType(n) for n in ['pyocd', 'pyocd.core', 'pyocd.core.session',
                        'pyocd.probe', 'pyocd.probe.aggregator', 'pyocd.flash', 'pyocd.flash.loader']}
        self.modules['pyocd.core.session'].Session = session
        self.modules['pyocd.probe.aggregator'].DebugProbeAggregator = Aggregator
        self.modules['pyocd.flash.loader'].FlashLoader = Loader
        self.configure()

    def configure(self, base=0x08000000, extra_region=False):
        self.base = base
        self.raw_profile = profile_fixture(base)
        if extra_region: self.raw_profile['flash'].append({'start': base + 4096, 'length': 1024})
        self.request, self.image = stage_assets(self.root, profile=self.raw_profile)
        self.request['operation'] = 'flash'
        self.profile = self.chip.parse_profile(json.dumps(self.raw_profile))
        self.sectors = [(base, 256), (base + 256, 256), (base + 512, 512), (base + 1024, 1024)]
        self.page_size = 64
        self.regions = [types.SimpleNamespace(start=r['start'], end=r['start'] + r['length'] - 1,
                        is_flash=True, is_ram=False, is_readable=True, are_erased_sectors_readable=True,
                        flash=self.algorithm)
                        for r in self.profile['flash']]
        self.regions.append(types.SimpleNamespace(start=0x20000000, end=0x20000fff,
                                                 is_flash=False, is_ram=True, is_readable=True))
        self.memory = {r['start'] + index: (index % 251) for r in self.profile['flash'] for index in range(r['length'])}

    def flash(self, **changes):
        with patch.dict(sys.modules, self.modules):
            return self.worker.run_flash({**self.request, **changes}, self.root, '870C8F060C85', 'cmsisdap')

    def test_full_multi_region_backup_and_expected_readback_only_changes_image(self):
        self.configure(extra_region=True)
        before = bytes(self.memory[r['start'] + i] for r in self.profile['flash'] for i in range(r['length']))
        report = self.flash()
        self.assertEqual((self.root / 'preflash.bin').read_bytes(), before)
        self.assertEqual((self.root / 'preflash.bin').stat().st_mode & 0o777, 0o600)
        self.assertEqual(report['backup_bytes'], 3072)
        self.assertEqual(report['backup_regions'], [{'start': self.base, 'length': 2048, 'offset': 0},
                                                    {'start': self.base + 4096, 'length': 1024, 'offset': 2048}])
        self.assertEqual(report['backup_sha256'], sha(before))
        self.assertEqual(self.programmed, (self.base + 16, self.image))
        self.assertTrue(report['verified'])
        self.assertTrue(report['boot_journal_preserved_during_flash'])
        self.assertEqual(self.loader_options, {'chip_erase': 'sector', 'smart_flash': False, 'keep_unwritten': True})
        self.assertLess(self.events.index(('halt',)), self.events.index(('commit',)))
        self.assertEqual(self.events[-2:], [('reset',), ('exit',)])
        self.assertFalse(self.session_options['auto_unlock'])
        self.assertFalse(self.session_options['resume_on_disconnect'])
        self.assertEqual(self.session_options['connect_mode'], 'attach')

    def test_zero_based_target_does_not_require_f002_stack_or_rom_format(self):
        self.configure(base=0)
        self.assertTrue(self.flash()['verified'])
        self.assertEqual(self.programmed[0], 16)

    def test_sector_overlapping_protected_or_unconfigured_program_rejects_before_commit(self):
        self.raw_profile['image_address'] = hex(self.base + 1400)
        self.request, _ = stage_assets(self.root, profile=self.raw_profile, image=b'X' * 32)
        self.request['operation'] = 'flash'
        with self.assertRaisesRegex(RuntimeError, 'sector|protected|program'):
            self.flash()
        self.assertTrue((self.root / 'preflash.bin').exists())
        self.assertNotIn(('commit',), self.events)
        self.assertNotIn(('reset',), self.events)

    def test_actual_page_wider_than_sector_cannot_escape_program_bounds(self):
        self.page_size = 2048
        with self.assertRaisesRegex(RuntimeError, 'page|sector|program|protected'):
            self.flash()
        self.assertTrue((self.root / 'preflash.bin').exists())
        self.assertNotIn(('commit',), self.events)

    def test_variable_sector_geometry_is_checked_at_every_touched_sector(self):
        self.raw_profile['image_address'] = hex(self.base + 500)
        self.request, _ = stage_assets(self.root, profile=self.raw_profile, image=b'V' * 300)
        self.request['operation'] = 'flash'
        report = self.flash()
        self.assertEqual(report['erase_regions'], [{'start': self.base + 256, 'length': 256},
                                                    {'start': self.base + 512, 'length': 512}])

    def test_live_identity_and_memory_map_mismatch_reject_before_backup_and_halt(self):
        for case in ['identity', 'map']:
            with self.subTest(case=case):
                self.events.clear(); self.identity = 0x10410
                if case == 'identity': self.identity = 0x999
                else: self.regions[0].is_flash = False
                with self.assertRaisesRegex(RuntimeError, 'identity|Flash|map'):
                    self.flash()
                self.assertFalse((self.root / 'preflash.bin').exists())
                self.assertNotIn(('halt',), self.events)

    def test_mutation_while_halting_rejects_before_write_and_keeps_backup(self):
        self.halt_mutates = True
        with self.assertRaisesRegex(RuntimeError, 'changed|stable'):
            self.flash()
        self.assertTrue((self.root / 'preflash.bin').exists())
        self.assertNotIn(('commit',), self.events)
        self.assertNotIn(('reset',), self.events)

    def test_outside_image_corruption_fails_full_readback_without_reset(self):
        self.corrupt_outside = True
        with self.assertRaisesRegex(RuntimeError, 'readback|Flash|preserv'):
            self.flash()
        self.assertNotIn(('reset',), self.events)
        report = json.loads((self.root / 'report.json').read_text())
        self.assertEqual(report['status'], 'failed')
        self.assertFalse(report['verified'])

    def test_exact_probe_uid_is_checked_before_creating_session(self):
        self.native_uid = '870C8F060C85-longer'
        with self.assertRaisesRegex(RuntimeError, 'identity|UID'):
            self.flash()
        self.assertFalse(any(event[0] == 'session' for event in self.events))

    def test_debug_session_disables_stdio_listener_and_keeps_hw_breakpoints(self):
        with patch.dict(sys.modules, self.modules):
            selected = self.worker.open_session(self.profile, self.root, '870c8f060c85', 'cmsisdap', 100000, debug=True)
        self.assertIs(selected, self.session)
        self.assertTrue(self.session_options['soft_bkpt_as_hard'])
        self.assertTrue(self.session_options['serve_local_only'])
        self.assertEqual(self.session_options['gdbserver_port'], 0)
        self.assertEqual(self.session_options['stdio_mode'], 'off')

    def test_absent_pack_does_not_load_an_unhashed_stale_device_pack(self):
        self.request['has_pack'] = False
        del self.request['pack_sha256']
        self.flash()
        self.assertNotIn('pack', self.session_options)

    def test_backend_that_forces_keep_unwritten_off_is_rejected_before_commit(self):
        self.regions[0].are_erased_sectors_readable = False
        with self.assertRaisesRegex(RuntimeError, 'unwritten|readable|preserv'):
            self.flash()
        self.assertTrue((self.root / 'preflash.bin').exists())
        self.assertNotIn(('commit',), self.events)

    def test_failed_program_attempt_halts_and_keeps_primary_error_and_backup(self):
        self.commit_error = True
        with self.assertRaisesRegex(RuntimeError, 'simulated program failure'):
            self.flash()
        self.assertEqual(self.events[-2:], [('halt',), ('exit',)])
        self.assertNotIn(('reset',), self.events)
        self.assertTrue((self.root / 'preflash.bin').exists())

    def test_real_sdk_loader_restores_every_unwritten_byte_in_erased_sector(self):
        # Execute the installed loader/builder, replacing only its physical Flash
        # algorithm and target memory. No probe discovery or USB is performed.
        try:
            from pyocd.flash.loader import FlashLoader
            from pyocd.flash.builder import FlashBuilder
            from pyocd.core.memory_map import FlashRegion
        except ImportError:
            self.skipTest('pyOCD SDK is not installed in this Python interpreter')
        before = bytes(self.memory[self.base + i] for i in range(2048))
        region = FlashRegion(start=self.base, length=2048, sector_size=256, page_size=64)
        region.flash = self.algorithm
        self.regions[0] = region
        region.is_erasable = True
        region.erased_byte_value = 255
        self.session.target.selected_core = types.SimpleNamespace(node_name='cortex_m')
        self.session.target.debug_sequence_delegate = None
        self.session.target.session = self.session
        self.session.board = types.SimpleNamespace(target=self.session.target)
        self.session.options = {'hide_programming_progress': True}
        self.session.notify = lambda *_: None
        algorithm = self.algorithm
        algorithm.region = region
        algorithm.target = self.session.target
        algorithm.Operation = types.SimpleNamespace(VERIFY='verify', ERASE='erase', PROGRAM='program')
        algorithm.is_erase_all_supported = False
        algorithm.is_double_buffering_supported = False
        algorithm.init = lambda *_: self.assertTrue((self.root / 'preflash.bin').exists())
        algorithm.uninit = lambda: None
        algorithm.cleanup = lambda: None
        algorithm.get_flash_builder = lambda: FlashBuilder(algorithm)
        algorithm.get_flash_info = lambda: types.SimpleNamespace(erase_weight=1, crc_supported=False)
        def sector_info(address):
            for start, size in self.sectors:
                if start <= address < start + size:
                    return types.SimpleNamespace(base_addr=start, size=size, erase_weight=1)
        algorithm.get_sector_info = sector_info
        algorithm.get_page_info = lambda address: types.SimpleNamespace(
            base_addr=address // 64 * 64, size=64, program_weight=1)
        def erase_sector(address):
            self.events.append(('erase', address))
            size = sector_info(address).size
            self.memory.update({address + i: 255 for i in range(size)})
        algorithm.erase_sector = erase_sector
        algorithm.program_page = lambda address, data: self.memory.update({address + i: v for i, v in enumerate(data)})
        self.modules['pyocd.flash.loader'].FlashLoader = FlashLoader
        report = self.flash()
        after = bytes(self.memory[self.base + i] for i in range(2048))
        self.assertEqual(after, before[:16] + self.image + before[144:])
        self.assertEqual([event for event in self.events if event[0] == 'erase'], [('erase', self.base)])
        self.assertTrue(report['verified'])

    def test_pack_connect_sequence_cannot_reset_target_before_backup(self):
        self.pack_connect_resets = True
        self.assertTrue(self.flash()['verified'])
        self.assertFalse(self.session_options['pack.debug_sequences.enable'])

    def test_changing_page_sizes_cannot_expand_sdk_erase_units_unexpectedly(self):
        self.raw_profile['program'][0]['length'] = 384
        self.raw_profile['protected'] = [{'start': self.base + 384, 'length': 1664}]
        self.request, _ = stage_assets(self.root, profile=self.raw_profile, image=b'P' * 260)
        self.request['operation'] = 'flash'
        self.sectors = [(self.base, 256), (self.base + 256, 128), (self.base + 384, 128),
                        (self.base + 512, 512), (self.base + 1024, 1024)]
        def page_info(address):
            size = 256 if address < self.base + 256 else 64
            return types.SimpleNamespace(base_addr=address // size * size, size=size)
        self.algorithm.get_page_info = page_info
        with self.assertRaisesRegex(RuntimeError, 'page|geometry'):
            self.flash()
        self.assertNotIn(('commit',), self.events)
        self.assertTrue((self.root / 'preflash.bin').exists())

    def test_real_sdk_session_ignores_inherited_user_script_and_restores_default_sequence_fallback(self):
        try:
            from pyocd.core.session import Session
            from pyocd.coresight.coresight_target import CoreSightTarget
        except ImportError:
            self.skipTest('pyOCD SDK is not installed in this Python interpreter')
        marker = self.root / 'untrusted-script-executed'
        source = 'from pathlib import Path\nPath(' + repr(str(marker)) + ').write_text("executed")\n'
        inherited = self.root / 'inherited'; inherited.mkdir()
        (inherited / 'pyocd_user.py').write_text(source)
        (self.root / 'pyocd_user.py').write_text(source)
        sequence_calls = []
        class Delegate:
            def has_sequence_with_name(self, *_): return True
            def run_sequence(self, *_args, **_kwargs): sequence_calls.append('reset/write')
            def get_sequence_functions(self): return types.SimpleNamespace(restore_temp_ap_csw=lambda: None)
        delegate = Delegate()
        target = types.SimpleNamespace(debug_sequence_delegate=delegate, primary_core_pname='core0',
                                       has_debug_sequence=lambda *_a, **_kw: True)
        probe = types.SimpleNamespace(unique_id='870C8F060C85',
                                      create_associated_board=lambda: types.SimpleNamespace(target=target))
        old_cwd = os.getcwd()
        try:
            with patch('pyocd.probe.aggregator.DebugProbeAggregator.get_probe_with_id', return_value=probe), \
                    patch.dict(os.environ, {'PYOCD_PROJECT_DIR': str(inherited)}):
                selected = self.worker.open_session(self.profile, self.root, '870C8F060C85', 'cmsisdap',
                                                    100000, has_pack=False)
                self.assertIsInstance(selected, Session)
                self.assertFalse(marker.exists(), 'Session executed an inherited/local pyocd_user.py')
                self.assertEqual(Path(selected.project_dir).resolve(), self.root.resolve())
                ran_pack_sequence = CoreSightTarget.call_pre_discovery_debug_sequence(target, 'DebugPortSetup')
                fallback_calls = []
                if not ran_pack_sequence: fallback_calls.append('default ARM initialization')
                self.assertEqual(sequence_calls, [])
                self.assertEqual(fallback_calls, ['default ARM initialization'])
                self.assertIsNone(target.debug_sequence_delegate)
        finally:
            os.chdir(old_cwd)


if __name__ == '__main__': unittest.main()
