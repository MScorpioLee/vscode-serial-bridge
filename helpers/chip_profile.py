"""Strict, data-only Cortex-M chip profiles and staged firmware validation."""

import io
import json
from pathlib import PurePosixPath
import re
import struct
import zipfile

from flash_worker import HEX256, NAME, MAX_MANIFEST_BYTES, _hash, _job_directory, _read_file

MAX_FLASH_BYTES = 32 * 1024 * 1024
MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_PACK_BYTES = 32 * 1024 * 1024
MAX_ELF_BYTES = 16 * 1024 * 1024
MAX_PROFILE_BYTES = 64 * 1024


def number(value, name, minimum=0, maximum=0xffffffff):
    if isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{1,8}", value):
        value = int(value, 16)
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"Invalid bounded integer {name}")
    return value


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON field {key}")
        result[key] = value
    return result


def _json(data):
    try:
        return json.loads(data, object_pairs_hook=_unique_pairs)
    except (ValueError, UnicodeDecodeError) as error:
        raise ValueError(f"Invalid strict JSON: {error}") from error


def covered(start, length, ranges):
    """Whether the complete half-open interval is covered by a sorted union."""
    cursor, end = start, start + length
    for region in ranges:
        lower, upper = region['start'], region['start'] + region['length']
        if lower > cursor:
            break
        if lower <= cursor < upper:
            cursor = min(end, upper)
            if cursor == end:
                return True
    return False


def overlaps(start, length, ranges):
    return any(start < r['start'] + r['length'] and r['start'] < start + length for r in ranges)


def _ranges(value, name, nonempty):
    if not isinstance(value, list) or len(value) > 16 or (nonempty and not value):
        raise ValueError(f"{name} requires {'1' if nonempty else '0'} to 16 ranges")
    result = []
    for item in value:
        if not isinstance(item, dict) or set(item) != {'start', 'length'}:
            raise ValueError(f"Unknown or missing {name} range fields")
        start = number(item['start'], name + '.start')
        length = number(item['length'], name + '.length', 1, 0x100000000)
        if start + length > 0x100000000:
            raise ValueError(f"{name} range exceeds the 32-bit address space")
        result.append({'start': start, 'length': length})
    result.sort(key=lambda region: region['start'])
    if any(a['start'] + a['length'] > b['start'] for a, b in zip(result, result[1:])):
        raise ValueError(f"Overlapping {name} ranges")
    return result


def parse_profile(data):
    if not isinstance(data, (str, bytes)) or len(data) > MAX_PROFILE_BYTES:
        raise ValueError("Chip profile must be bounded immutable JSON bytes")
    value = _json(data)
    required = {'schema', 'name', 'target', 'image_address', 'flash', 'ram', 'program', 'protected', 'identity'}
    if not isinstance(value, dict) or not required <= set(value) or set(value) - required - {'image_fill'}:
        raise ValueError("Unknown or missing chip profile fields")
    if type(value['schema']) is not int or value['schema'] != 1:
        raise ValueError("Unsupported chip profile schema")
    if not isinstance(value['name'], str) or not 1 <= len(value['name']) <= 120 or not value['name'].isprintable():
        raise ValueError("Chip profile name must be 1 to 120 printable characters")
    if not isinstance(value['target'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,127}', value['target']):
        raise ValueError("Invalid explicit lowercase chip profile target")
    profile = {'schema': 1, 'name': value['name'], 'target': value['target'],
               'image_address': number(value['image_address'], 'image_address'),
               'image_fill': number(value.get('image_fill', 255), 'image_fill', 0, 255)}
    for field in ('flash', 'ram', 'program', 'protected'):
        profile[field] = _ranges(value[field], field, field != 'protected')
    if sum(r['length'] for r in profile['flash']) > MAX_FLASH_BYTES:
        raise ValueError("Configured Flash backup exceeds 32 MiB")
    if any(overlaps(r['start'], r['length'], profile['ram']) for r in profile['flash']):
        raise ValueError("Flash and RAM ranges overlap")
    for field in ('program', 'protected'):
        if any(not covered(r['start'], r['length'], profile['flash']) for r in profile[field]):
            raise ValueError(f"{field} range is outside configured Flash backup")
    if any(overlaps(r['start'], r['length'], profile['protected']) for r in profile['program']):
        raise ValueError("Program and protected ranges overlap")
    if not any(r['start'] <= profile['image_address'] < r['start'] + r['length'] for r in profile['program']):
        raise ValueError("Image address is outside the configured program ranges")
    checks = value['identity']
    if not isinstance(checks, list) or not 1 <= len(checks) <= 16:
        raise ValueError("At least one explicit chip identity comparison is required")
    profile['identity'] = []
    for check in checks:
        if not isinstance(check, dict) or set(check) != {'address', 'width', 'mask', 'value'}:
            raise ValueError("Unknown or missing identity comparison fields")
        width = number(check['width'], 'identity.width', 8, 32)
        if width not in (8, 16, 32):
            raise ValueError("Identity width must be 8, 16 or 32")
        address = number(check['address'], 'identity.address')
        mask = number(check['mask'], 'identity.mask', 1, (1 << width) - 1)
        wanted = number(check['value'], 'identity.value', 0, (1 << width) - 1)
        if address % (width // 8) or address + width // 8 > 0x100000000 or wanted & ~mask:
            raise ValueError("Identity address must be aligned and value must fit its explicit mask")
        profile['identity'].append({'address': address, 'width': width, 'mask': mask, 'value': wanted})
    return profile


def _verify_elf(data, image, profile):
    if len(data) < 52:
        raise ValueError("Invalid ARM ELF header")
    header = struct.unpack_from('<16sHHIIIIIHHHHHH', data)
    ident, kind, machine, version, entry, offset = header[:6]
    size, phsize, count = header[8:11]
    base = profile['image_address']
    if (ident[:7] != b'\x7fELF\x01\x01\x01' or kind != 2 or machine != 40 or version != 1
            or size != 52 or phsize != 32 or not 1 <= count <= 128 or offset < 52
            or offset + count * 32 > len(data) or not base <= (entry & ~1) < base + len(image)):
        raise ValueError("Symbols must be a bounded ARM ELF32 little-endian executable matching the image")
    result = bytearray([profile['image_fill']]) * len(image)
    segments = []
    for index in range(count):
        kind, file_offset, virtual, physical, file_size, memory_size, _, _ = struct.unpack_from(
            '<IIIIIIII', data, offset + index * 32)
        if kind != 1:
            continue
        if (file_size > memory_size or file_offset + file_size > len(data)
                or virtual + memory_size > 0x100000000
                or (memory_size and not (covered(virtual, memory_size, profile['flash'])
                                        or covered(virtual, memory_size, profile['ram'])))):
            raise ValueError("ELF virtual load segment is outside configured Flash/RAM")
        if not file_size:
            continue
        if not base <= physical < base + len(image) or physical + file_size > base + len(image):
            raise ValueError("ELF physical load segment does not fit the binary image address")
        if any(physical < start + length and start < physical + file_size for start, length in segments):
            raise ValueError("ELF physical load segments overlap")
        segments.append((physical, file_size))
        result[physical - base:physical - base + file_size] = data[file_offset:file_offset + file_size]
    if not segments or bytes(result) != image:
        raise ValueError("ELF physical load bytes and fill gaps do not match the complete image")


def validate_actions(actions, profile, image_bytes, allow_empty):
    from debug_worker import _actions
    windows = [(r['start'], r['start'] + r['length']) for field in ('flash', 'ram') for r in profile[field]]
    return _actions(actions, image_bytes, allow_empty, image_start=profile['image_address'], memory_windows=windows)


def validate_assets(request, root):
    if not isinstance(request, dict) or request.get('profile_kind') != 'generic':
        raise ValueError("An explicit generic chip profile request is required")
    operation = request.get('operation')
    if operation not in ('validate', 'flash', 'debug'):
        raise ValueError("Unsupported generic operation")
    if type(request.get('has_pack')) is not bool:
        raise ValueError("has_pack must be an explicit boolean")
    if 'gdb_path' in request:
        raise ValueError("Network requests cannot specify executables")
    if 'debug_materials' in request and type(request['debug_materials']) is not bool:
        raise ValueError("debug_materials must be a boolean")
    root = _job_directory(root)
    assets = [('image.bin', 'image_sha256', MAX_IMAGE_BYTES),
              ('manifest.json', 'manifest_sha256', MAX_MANIFEST_BYTES),
              ('chip-profile.json', 'chip_profile_sha256', MAX_PROFILE_BYTES)]
    if request['has_pack']:
        assets.append(('device.pack', 'pack_sha256', MAX_PACK_BYTES))
    elif request.get('pack_sha256') is not None:
        raise ValueError("A pack hash requires an explicit device pack")
    debug = operation == 'debug' or request.get('debug_materials') is True
    if debug:
        assets.append(('firmware.elf', 'elf_sha256', MAX_ELF_BYTES))
    data, hashes = {}, {}
    for name, field, limit in assets:
        value = _read_file(root, name, limit)
        wanted = request.get(field)
        if not isinstance(wanted, str) or not HEX256.fullmatch(wanted) or _hash(value) != wanted:
            raise ValueError(f"{field} does not match the staged file")
        data[name] = value; hashes[field] = wanted
    profile = parse_profile(data['chip-profile.json'])
    if request.get('target') != profile['target']:
        raise ValueError("Requested target must exactly match the immutable chip profile")
    image = data['image.bin']
    start = profile['image_address']
    if not any(r['start'] <= start and start + len(image) <= r['start'] + r['length'] for r in profile['program']):
        raise ValueError("The contiguous image must fit within one configured program range")
    manifest = _json(data['manifest.json'])
    if not isinstance(manifest, dict):
        raise ValueError("Generic firmware manifest must be an object")
    for name, field in [('bin', 'image.bin')] + ([('elf', 'firmware.elf')] if debug else []):
        metadata = manifest.get('files', {}).get(name) if isinstance(manifest.get('files'), dict) else None
        if not isinstance(metadata, dict) or metadata.get('sha256') != _hash(data[field]):
            raise ValueError(f"Manifest requires matching {name} hash metadata")
        if name == 'bin' and 'bytes' not in metadata:
            raise ValueError("Manifest requires the binary size")
        for size_key in ('bytes', 'size'):
            if size_key in metadata and (type(metadata[size_key]) is not int or metadata[size_key] != len(data[field])):
                raise ValueError(f"Manifest {name} size mismatch")
    sources = manifest.get('source_sha256')
    if not isinstance(sources, dict) or not 1 <= len(sources) <= 10000:
        raise ValueError("Generic firmware requires a nonempty source_sha256 map")
    for path, wanted in sources.items():
        if (not isinstance(path, str) or not path or len(path) > 1024 or '\\' in path or '\0' in path
                or PurePosixPath(path).is_absolute() or '..' in PurePosixPath(path).parts
                or not isinstance(wanted, str) or not HEX256.fullmatch(wanted)):
            raise ValueError("Invalid project-relative source hash metadata")
    if request['has_pack']:
        try:
            with zipfile.ZipFile(io.BytesIO(data['device.pack'])) as archive:
                descriptors = [e for e in archive.infolist() if e.filename.lower().endswith('.pdsc')]
                if not descriptors or any(e.file_size > 8 * 1024 * 1024 or e.flag_bits & 1 for e in descriptors):
                    raise ValueError("Pack requires bounded unencrypted PDSC metadata")
                for item in descriptors: archive.read(item)
        except (OSError, RuntimeError, zipfile.BadZipFile) as error:
            raise ValueError("Invalid device pack archive") from error
    frequency = number(request.get('frequency', 100000), 'frequency', 10000, 2000000)
    timeout = number(request.get('timeout', 180), 'timeout', 10, 600)
    report = {'validated': True, 'profile_kind': 'generic', 'target': profile['target'],
              'chip_profile_name': profile['name'], 'image_address': start, 'image_bytes': len(image),
              'frequency': frequency, 'timeout': timeout, **hashes}
    if debug:
        _verify_elf(data['firmware.elf'], image, profile)
        report['elf_bytes'] = len(data['firmware.elf'])
        report['actions'] = validate_actions(request.get('actions', []), profile, len(image), operation == 'validate')
    return profile, image, report


def region_for(target, address):
    core = getattr(getattr(target, 'selected_core', None), 'node_name', None)
    return target.memory_map.get_region_for_address(address, core)


def validate_live_target(target, profile):
    for field in ('flash', 'ram'):
        for configured in profile[field]:
            cursor, end = configured['start'], configured['start'] + configured['length']
            while cursor < end:
                actual = region_for(target, cursor)
                if (actual is None or not getattr(actual, 'is_' + field, False)
                        or actual.end < cursor or not getattr(actual, 'is_readable', False)):
                    raise RuntimeError(f"Live memory map does not cover configured {field.title()} region")
                cursor = min(end, actual.end + 1)
    identity = []
    for check in profile['identity']:
        actual = target.read_memory(check['address'], transfer_size=check['width'])
        if type(actual) is not int or actual & check['mask'] != check['value']:
            raise RuntimeError(f"Live chip identity comparison failed at {check['address']:#x}")
        identity.append({**check, 'actual': actual})
    return identity
