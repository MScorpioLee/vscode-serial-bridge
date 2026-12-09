import copy
import hashlib
import importlib
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HELPERS = Path(__file__).resolve().parents[1] / 'helpers'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def profile_fixture(base=0x08000000):
    return {'schema': 1, 'name': 'test-stm32', 'target': 'stm32f103c8',
            'image_address': hex(base + 16), 'image_fill': 255,
            'flash': [{'start': hex(base), 'length': 2048}],
            'ram': [{'start': '0x20000000', 'length': 4096}],
            'program': [{'start': hex(base), 'length': 1536}],
            'protected': [{'start': hex(base + 1536), 'length': 512}],
            'identity': [{'address': '0xe0042000', 'width': 32, 'mask': '0xfff', 'value': '0x410'}]}


def elf_fixture(image, base=0x08000010, gap=False):
    payload = image if not gap else image[:64] + image[80:]
    loads = [(0x100, base, base, 64 if gap else len(image), 64 if gap else len(image))]
    if gap:
        loads.append((0x140, 0x20000000, base + 80, len(image) - 80, len(image) - 80 + 32))
    header = struct.pack('<16sHHIIIIIHHHHHH', b'\x7fELF\x01\x01\x01' + b'\0' * 9,
                         2, 40, 1, base | 1, 52, 0, 0x5000200, 52, 32, len(loads), 0, 0, 0)
    headers = b''.join(struct.pack('<IIIIIIII', 1, off, va, pa, size, mem, 5, 4)
                       for off, va, pa, size, mem in loads)
    return (header + headers).ljust(0x100, b'\0') + payload


def stage_assets(root, profile=None, image=None, elf=False, pack=True):
    profile = profile or profile_fixture()
    image = image or bytes(range(128))
    (root / 'chip-profile.json').write_text(json.dumps(profile))
    (root / 'image.bin').write_bytes(image)
    manifest = {'files': {'bin': {'bytes': len(image), 'sha256': sha(image)}},
                'source_sha256': {'src/main.c': 'b' * 64}}
    if pack:
        with zipfile.ZipFile(root / 'device.pack', 'w') as archive:
            archive.writestr('Device.pdsc', '<package />')
    if elf:
        data = elf_fixture(image, int(profile['image_address'], 0) if isinstance(profile['image_address'], str)
                           else profile['image_address'])
        (root / 'firmware.elf').write_bytes(data)
        manifest['files']['elf'] = {'bytes': len(data), 'sha256': sha(data)}
    (root / 'manifest.json').write_text(json.dumps(manifest))
    request = {'profile_kind': 'generic', 'target': profile['target'], 'has_pack': pack,
               'operation': 'validate', 'frequency': 100000, 'timeout': 180}
    if elf:
        request['debug_materials'] = True
    for name, field in [('image.bin', 'image_sha256'), ('manifest.json', 'manifest_sha256'),
                        ('chip-profile.json', 'chip_profile_sha256')]:
        request[field] = sha((root / name).read_bytes())
    if pack:
        request['pack_sha256'] = sha((root / 'device.pack').read_bytes())
    if elf:
        request['elf_sha256'] = sha((root / 'firmware.elf').read_bytes())
    return request, image


class ChipProfileTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue((HELPERS / 'chip_profile.py').exists(), 'generic chip profile policy is not implemented')
        sys.path.insert(0, str(HELPERS))
        self.addCleanup(lambda: sys.path.remove(str(HELPERS)))
        self.chip = importlib.import_module('chip_profile')
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_profile_normalizes_numeric_ranges_and_requires_identity(self):
        profile = self.chip.parse_profile(json.dumps(profile_fixture()))
        self.assertEqual(profile['image_address'], 0x08000010)
        self.assertEqual(profile['flash'], [{'start': 0x08000000, 'length': 2048}])
        self.assertEqual(profile['identity'][0], {'address': 0xe0042000, 'width': 32, 'mask': 4095, 'value': 1040})

    def test_human_profile_names_are_printable_but_targets_and_size_stay_bounded(self):
        profile = profile_fixture()
        profile['name'] = 'STM32F103C8 64KiB template, last 1KiB reserved'
        parsed = self.chip.parse_profile(json.dumps(profile))
        self.assertEqual(parsed['name'], profile['name'])
        for field, value in [('name', 'bad\nname'), ('target', 'STM32F103C8')]:
            with self.subTest(field=field):
                broken = {**profile, field: value}
                with self.assertRaises(ValueError): self.chip.parse_profile(json.dumps(broken))
        with self.assertRaises(ValueError): self.chip.parse_profile(json.dumps(profile) + ' ' * 65536)

    def test_unknown_duplicate_unsafe_numeric_and_overlapping_ranges_reject(self):
        cases = []
        for key, value in [('schema', True), ('shell', 'erase'), ('identity', []),
                           ('image_address', False), ('image_fill', 256)]:
            item = profile_fixture(); item[key] = value; cases.append(item)
        for key, ranges in [('flash', [{'start': 0, 'length': 4}, {'start': 2, 'length': 4}]),
                            ('ram', [{'start': 0x08000000, 'length': 4}]),
                            ('protected', [{'start': 0x08000010, 'length': 4}]),
                            ('program', [{'start': 0x08001000, 'length': 4}]),
                            ('flash', [{'start': 0xffffffff, 'length': 2}]),
                            ('flash', [{'start': 0, 'length': 32 * 1024 * 1024 + 1}])]:
            item = profile_fixture(); item[key] = ranges; cases.append(item)
        item = profile_fixture(); item['identity'][0]['mask'] = 0; cases.append(item)
        item = profile_fixture(); item['identity'][0]['address'] = '0xe0042001'; cases.append(item)
        for item in cases:
            with self.subTest(profile=item), self.assertRaises(ValueError):
                self.chip.parse_profile(json.dumps(item))
        with self.assertRaisesRegex(ValueError, 'duplicate|Duplicate'):
            self.chip.parse_profile('{"schema":1,"schema":1}')

    def test_assets_do_not_apply_f002_board_profile_stack_or_pack_requirement(self):
        request, image = stage_assets(self.root, pack=False)
        import builtins
        original = builtins.__import__
        def guarded(name, *args, **kwargs):
            if name.startswith('pyocd'):
                raise AssertionError('validation imported a USB backend')
            return original(name, *args, **kwargs)
        with patch('builtins.__import__', side_effect=guarded):
            profile, actual, report = self.chip.validate_assets(request, self.root)
        self.assertEqual(actual, image)
        self.assertEqual(report['profile_kind'], 'generic')
        self.assertTrue(report['validated'])
        self.assertFalse((self.root / 'preflash.bin').exists())

    def test_hash_target_source_metadata_and_image_program_boundaries_are_enforced(self):
        for case in ['hash', 'target', 'source', 'image']:
            with self.subTest(case=case):
                request, _ = stage_assets(self.root)
                if case == 'hash': request['chip_profile_sha256'] = '0' * 64
                elif case == 'target': request['target'] = 'other-target'
                elif case == 'source':
                    manifest = json.loads((self.root / 'manifest.json').read_text())
                    manifest['source_sha256'] = {}
                    (self.root / 'manifest.json').write_text(json.dumps(manifest))
                    request['manifest_sha256'] = sha((self.root / 'manifest.json').read_bytes())
                else:
                    profile = profile_fixture(); profile['image_address'] = '0x080005f0'
                    request, _ = stage_assets(self.root, profile=profile)
                with self.assertRaises(ValueError):
                    self.chip.validate_assets(request, self.root)

    def test_general_elf_arm_load_addresses_and_fill_gaps_must_match_binary(self):
        image = bytes(range(64)) + b'\xff' * 16 + bytes(range(48))
        request, _ = stage_assets(self.root, image=image, elf=True)
        elf = elf_fixture(image, gap=True)
        (self.root / 'firmware.elf').write_bytes(elf)
        manifest = json.loads((self.root / 'manifest.json').read_text())
        manifest['files']['elf'] = {'bytes': len(elf), 'sha256': sha(elf)}
        (self.root / 'manifest.json').write_text(json.dumps(manifest))
        request.update(elf_sha256=sha(elf), manifest_sha256=sha((self.root / 'manifest.json').read_bytes()))
        _, _, report = self.chip.validate_assets(request, self.root)
        self.assertEqual(report['elf_sha256'], sha(elf))
        broken = bytearray(elf); broken[18:20] = struct.pack('<H', 3)
        (self.root / 'firmware.elf').write_bytes(broken)
        with self.assertRaises(ValueError): self.chip.validate_assets(request, self.root)

    def test_generic_actions_use_image_offset_and_only_configured_flash_ram(self):
        profile = self.chip.parse_profile(json.dumps(profile_fixture()))
        actions = self.chip.validate_actions([{'op': 'breakpoint', 'address': '0x08000020'},
                                             {'op': 'read_memory', 'address': '0x20000000', 'length': 8}],
                                            profile, 128, False)
        self.assertEqual(actions[0]['address'], 0x08000020)
        for action in [{'op': 'breakpoint', 'address': 32},
                       {'op': 'read_memory', 'address': '0xe0042000', 'length': 4}]:
            with self.assertRaises(ValueError): self.chip.validate_actions([action], profile, 128, False)


if __name__ == '__main__': unittest.main()
