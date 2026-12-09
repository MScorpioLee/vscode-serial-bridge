"""Data-profile Cortex-M programming with bounded geometry and durable backup."""

import argparse
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import re
import signal
import sys
import tempfile
import time

from chip_profile import (MAX_FLASH_BYTES, covered, overlaps, region_for, validate_assets,
                          validate_live_target)
from flash_worker import MAX_MANIFEST_BYTES, _hash, _job_directory, _read_file
from debug_worker import _write_report


def validate_request(request, job_dir):
    return validate_assets(request, job_dir)[2]


def open_session(profile, root, uid, driver, frequency, debug=False, has_pack=False):
    if driver not in ('cmsisdap', 'jlink'):
        raise ValueError("Unsupported local probe driver")
    pattern = r'[1-9][0-9]{0,19}' if driver == 'jlink' else r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}'
    if not isinstance(uid, str) or not re.fullmatch(pattern, uid):
        raise ValueError("Invalid exact local probe identity")
    from pyocd.core.session import Session
    from pyocd.probe.aggregator import DebugProbeAggregator
    probe = DebugProbeAggregator.get_probe_with_id(f'{driver}:{uid}')
    actual = getattr(probe, 'unique_id', None)
    if not isinstance(actual, str) or (actual.lower() != uid.lower() if driver == 'cmsisdap' else actual != uid):
        raise RuntimeError("Selected probe identity does not match the complete requested UID")
    options = {'no_config': True, 'target_override': profile['target'], 'connect_mode': 'attach',
               'auto_unlock': False, 'resume_on_disconnect': False, 'frequency': frequency,
               'project_dir': str(Path(root).resolve()), 'user_script': os.devnull,
               # Pack-defined connect/unlock/reset/write sequences may run
               # during Session.__enter__, before identity and durable backup.
               # Generic mode never executes them, even for official packs.
               'pack.debug_sequences.enable': False}
    if type(has_pack) is not bool:
        raise ValueError("has_pack must explicitly select the validated pack")
    if has_pack: options['pack'] = [str(Path(root) / 'device.pack')]
    if driver == 'jlink': options['jlink.power'] = False
    if debug:
        options.update({'serve_local_only': True, 'gdbserver_port': 0, 'persist': True,
                        'soft_bkpt_as_hard': True, 'enable_semihosting': False,
                        'semihost_use_syscalls': False, 'enable_swv': False,
                        'vector_catch': 'none', 'stdio_mode': 'off'})
    selected = Session(probe, options=options)
    # Merely disabling sequence execution leaves has_sequence() true in this
    # SDK, suppressing default ARM DAP/core initialization. Remove the runtime
    # delegate while retaining the pack's static target/map/Flash algorithms.
    selected.target.debug_sequence_delegate = None
    if selected.target.debug_sequence_delegate is not None:
        raise RuntimeError("Target cannot isolate vendor debug sequences for safe attach")
    debug_port = getattr(selected.target, 'dp', None)
    if debug_port is not None:
        debug_port.debug_sequence_delegate = None
    selected.target._svd_location = None
    return selected


def read_flash(target, profile):
    chunks = []
    for region in profile['flash']:
        cursor, end = region['start'], region['start'] + region['length']
        while cursor < end:
            length = min(65536, end - cursor)
            value = bytes(target.read_memory_block8(cursor, length))
            if len(value) != length:
                raise RuntimeError("Incomplete configured Flash read; backup or verification cannot proceed")
            chunks.append(value); cursor += length
    return b''.join(chunks)


def backup_flash(target, profile, root, report):
    previous = read_flash(target, profile)
    if not 0 < len(previous) <= MAX_FLASH_BYTES:
        raise RuntimeError("Invalid complete configured Flash backup size")
    fd, temporary = tempfile.mkstemp(prefix='.preflash-', dir=root)
    try:
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(previous); stream.flush(); os.fsync(stream.fileno())
        os.link(temporary, Path(root) / 'preflash.bin')
        directory_fd = os.open(root, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
        try: os.fsync(directory_fd)
        finally: os.close(directory_fd)
    finally:
        Path(temporary).unlink(missing_ok=True)
    offset, index = 0, []
    for region in profile['flash']:
        index.append({**region, 'offset': offset}); offset += region['length']
    report.update({'flash_backup': 'preflash.bin', 'backup_bytes': len(previous),
                   'backup_regions': index, 'backup_sha256': _hash(previous)})
    return previous


def _image_offset(profile, image_bytes):
    offset = 0
    for region in profile['flash']:
        if region['start'] <= profile['image_address'] and profile['image_address'] + image_bytes <= region['start'] + region['length']:
            return offset + profile['image_address'] - region['start']
        offset += region['length']
    # Contiguous configured Flash ranges may split one program interval.
    offset = 0
    for region in profile['flash']:
        if region['start'] <= profile['image_address'] < region['start'] + region['length']:
            if covered(profile['image_address'], image_bytes, profile['flash']):
                return offset + profile['image_address'] - region['start']
        offset += region['length']
    raise RuntimeError("Image does not fit the configured Flash backup index")


def image_from_backup(data, profile, image_bytes):
    offset = _image_offset(profile, image_bytes)
    return data[offset:offset + image_bytes]


def expected_flash(data, profile, image):
    value = bytearray(data)
    offset = _image_offset(profile, len(image))
    value[offset:offset + len(image)] = image
    return bytes(value)


def verify_flash(target, profile, expected):
    actual = read_flash(target, profile)
    if actual != expected:
        raise RuntimeError("Complete configured Flash readback differs from expected image and preserved outside bytes")
    return actual


def _geometry(info, address, kind):
    if info is None or type(info.base_addr) is not int or type(info.size) is not int:
        raise RuntimeError(f"Missing actual Flash {kind} geometry")
    start, length = info.base_addr, info.size
    if not 0 <= start <= address < start + length <= 0x100000000 or not 0 < length <= MAX_FLASH_BYTES:
        raise RuntimeError(f"Invalid actual Flash {kind} geometry")
    return start, length


def preflight_sectors(target, profile, image_bytes):
    cursor, image_end = profile['image_address'], profile['image_address'] + image_bytes
    result = {}
    page_sizes = {}
    operations = 0
    while cursor < image_end:
        region = region_for(target, cursor)
        flash = getattr(region, 'flash', None) if region is not None else None
        if region is None or not region.is_flash or not region.is_readable or flash is None:
            raise RuntimeError("Image requires an actual readable Flash region and flash algorithm")
        if not getattr(region, 'are_erased_sectors_readable', False):
            raise RuntimeError("Flash backend disables keep_unwritten preservation for unreadable erased sectors")
        start, sector_size = _geometry(flash.get_sector_info(cursor), cursor, 'sector')
        page_start, page_size = _geometry(flash.get_page_info(cursor), cursor, 'page')
        previous_page_size = page_sizes.setdefault(id(region), page_size)
        if page_size != previous_page_size:
            # FlashBuilder carries the previous page_info into creation of a
            # new sector. A changing page size could enlarge its erase unit
            # beyond the actual sector inspected here. Fail before writing.
            raise RuntimeError("Changing Flash page geometry within one region is not safely supported")
        size = max(sector_size, page_size)
        if (size % min(sector_size, page_size) or page_start < start
                or page_start + page_size > start + size or start < region.start or start + size > region.end + 1):
            raise RuntimeError("Actual page/sector geometry cannot be safely bounded to one Flash region")
        if (not covered(start, size, profile['flash']) or not covered(start, size, profile['program'])
                or overlaps(start, size, profile['protected'])):
            raise RuntimeError("Actual erase sector/page would escape backup/program ranges or overlap protected Flash")
        subcursor = start
        while subcursor < start + size:
            substart, subsize = _geometry(flash.get_sector_info(subcursor), subcursor, 'sector')
            if substart != subcursor or substart + subsize > start + size:
                raise RuntimeError("Variable erase sector boundaries do not cover the complete programming page")
            result[substart] = {'start': substart, 'length': subsize}
            subcursor += subsize; operations += 1
            if operations > 65536: raise RuntimeError("Excessive actual Flash geometry")
        page_cursor = start
        while page_cursor < start + size:
            pstart, psize = _geometry(flash.get_page_info(page_cursor), page_cursor, 'page')
            if psize != page_size or pstart != page_cursor or pstart + psize > start + size:
                raise RuntimeError("Unwritten programming page would escape its validated erase sectors")
            page_cursor += psize; operations += 1
            if operations > 65536: raise RuntimeError("Excessive actual Flash page geometry")
        cursor = min(image_end, start + size)
    return [result[start] for start in sorted(result)]


def run_flash(request, job_dir, uid, driver, progress=None):
    if not isinstance(request, dict) or request.get('operation') != 'flash':
        raise ValueError("An explicit generic flash operation is required")
    root = _job_directory(job_dir)
    profile, image, report = validate_assets(request, root)
    if os.path.lexists(root / 'preflash.bin'):
        raise ValueError("This job already has a backup; do not automatically retry")
    started = time.monotonic()
    def notify(phase, message):
        if progress is not None: progress({'type': 'progress', 'phase': phase, 'message': message})
    selected = open_session(profile, root, uid, driver, report['frequency'], has_pack=request['has_pack'])
    with selected:
        target = selected.target
        identity = validate_live_target(target, profile)
        report.update({'identity': identity, 'probe_uid': uid, 'probe_driver': driver,
                       'status': 'running', 'hardware_programmed': False})
        notify('backup', 'Backing up all configured Flash regions before halt or programming')
        previous = backup_flash(target, profile, root, report)
        _write_report(root, report)
        try:
            target.halt()
            if read_flash(target, profile) != previous:
                raise RuntimeError("Configured Flash changed while halting; no programming performed")
            report['erase_regions'] = preflight_sectors(target, profile, len(image))
            _write_report(root, report)
            from pyocd.flash.loader import FlashLoader
            notify('program', 'Programming validated sectors with unwritten bytes preserved')
            loader = FlashLoader(selected, chip_erase='sector', smart_flash=False, keep_unwritten=True)
            loader.add_data(profile['image_address'], image)
            report['hardware_programmed'] = True
            _write_report(root, report)
            loader.commit()
            notify('verify', 'Reading back every configured Flash region and all preserved outside bytes')
            verify_flash(target, profile, expected_flash(previous, profile, image))
            report.update({'verified': True, 'full_readback_matches': True,
                           'boot_journal_preserved_during_flash': True, 'status': 'programmed',
                           'elapsed_seconds': round(time.monotonic() - started, 3)})
            _write_report(root, report)
            target.reset()
        except BaseException as error:
            report.update({'status': 'failed', 'verified': False, 'error': str(error)[:2000],
                           'elapsed_seconds': round(time.monotonic() - started, 3)})
            try:
                target.halt()
            except BaseException as cleanup_error:
                report['cleanup_error'] = str(cleanup_error)[:500]
            _write_report(root, report)
            raise
    notify('complete', 'Image and every preserved configured Flash byte verified')
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--request', type=Path, required=True)
    parser.add_argument('--job-dir', type=Path, required=True)
    parser.add_argument('--uid', required=True)
    parser.add_argument('--driver', choices=['cmsisdap', 'jlink'], required=True)
    parser.add_argument('--probe-lock-fd', type=int)
    args = parser.parse_args(argv)
    if args.probe_lock_fd is not None:
        if args.probe_lock_fd < 3: parser.error('Invalid inherited probe lock')
        os.set_inheritable(args.probe_lock_fd, False)
    os.umask(0o077)
    output = sys.stdout
    def emit(event):
        print(json.dumps(event, ensure_ascii=True, separators=(',', ':')), file=output, flush=True)
    def interrupted(*_): raise InterruptedError('Generic local job cancelled; retain and inspect the backup')
    signal.signal(signal.SIGTERM, interrupted)
    root = None
    try:
        root = _job_directory(args.job_dir)
        if args.request != root / 'request.json': raise ValueError('Request must be staged request.json')
        request = json.loads(_read_file(root, 'request.json', MAX_MANIFEST_BYTES))
        with redirect_stdout(sys.stderr):
            if isinstance(request, dict) and request.get('operation') == 'validate':
                result = validate_request(request, root)
            elif isinstance(request, dict) and request.get('operation') == 'debug':
                from generic_debug import run_debug
                result = run_debug(request, root, args.uid, args.driver, progress=emit)
            else:
                result = run_flash(request, root, args.uid, args.driver, progress=emit)
        if 'erase_regions' in result:
            result = {key: value for key, value in result.items() if key != 'erase_regions'} | {
                'erase_region_count': len(result['erase_regions']), 'erase_regions_artifact': 'report.json'}
        emit({'type': 'result', 'result': result})
        return 0
    except (Exception, KeyboardInterrupt) as error:
        retained = root is not None and (root / 'preflash.bin').is_file() and not (root / 'preflash.bin').is_symlink()
        emit({'type': 'error', 'message': str(error)[:2000], 'backup_retained': retained})
        return 130 if isinstance(error, (InterruptedError, KeyboardInterrupt)) else 1


if __name__ == '__main__': raise SystemExit(main())
