"""Guarded Mac-local Cortex-M inspection using a verified chip profile."""

import json
import os
import sys
import time

from chip_profile import validate_actions, validate_assets, validate_live_target
from debug_worker import (MAX_RESULT_BYTES, _gdb_path, _halt_only_server_class,
                          _integer, _job_directory, _run_gdb, _stop_server,
                          _write_report)
from generic_worker import (backup_flash, expected_flash, image_from_backup,
                            open_session, read_flash)


def run_debug(request, job_dir, uid, driver, progress=None):
    """Inspect one identified Cortex-M target without resetting or programming."""
    if not isinstance(request, dict) or request.get('operation') != 'debug':
        raise ValueError('run_debug requires an explicit debug operation')
    if 'gdb_path' in request:
        raise ValueError('GDB executable paths cannot be supplied by a network request')
    root = _job_directory(job_dir)
    profile, image, report = validate_assets(request, root)
    actions = validate_actions(request.get('actions', []), profile, len(image), allow_empty=False)
    timeout = _integer(request.get('timeout', 180), 'timeout', 10, 600)
    frequency = _integer(request.get('frequency', 100000), 'frequency', 10000, 2000000)
    if os.path.lexists(root / 'preflash.bin'):
        raise ValueError('This debug job already contains a backup; submit a new job instead of retrying')
    gdb_path = _gdb_path()
    started = time.monotonic()
    deadline = started + timeout
    report.update({'actions': actions, 'timeout': timeout, 'frequency': frequency})

    def notify(phase, message):
        if progress is not None:
            progress({'type': 'progress', 'phase': phase, 'message': message})

    notify('validate', 'Chip profile, matching ARM ELF, binary and structured actions have been validated')
    # No probe backend is imported until all immutable materials are validated.
    from pyocd.gdbserver.gdbserver import GDBServer

    selected = open_session(profile, root, uid, driver, frequency, debug=True,
                            has_pack=request['has_pack'])
    with selected:
        target = selected.target
        identity = validate_live_target(target, profile)
        notify('backup', 'Backing up all configured Flash regions before halting or debugging')
        previous = backup_flash(target, profile, root, report)
        report.update({'status': 'running', 'hardware_programmed': False,
                       'identity': identity, 'flash_backup': 'preflash.bin',
                       'probe_uid': uid, 'probe_driver': driver, 'results': []})
        _write_report(root, report)
        try:
            if image_from_backup(previous, profile, len(image)) != image:
                raise RuntimeError('Actual Flash does not match this image; program the verified image first. Full backup retained')
            target.halt()
            if read_flash(target, profile) != previous:
                raise RuntimeError('Flash changed while halting; full original backup retained')
            server = None
            try:
                server = _halt_only_server_class(GDBServer)(selected, target_running=False)
                server.start()
                notify('debug', 'Running bounded local GDB actions; target will remain halted')

                def save_partial(results):
                    report['results'] = list(results)
                    _write_report(root, report)

                results = _run_gdb(gdb_path, root, server.port, actions, deadline,
                                   on_result=save_partial, before_close=target.halt)
            finally:
                primary = sys.exc_info()[1]
                cleanup_errors = []
                operations = [target.halt]
                if server is not None:
                    operations.append(lambda: _stop_server(server))
                operations.append(target.halt)
                for cleanup in operations:
                    try:
                        cleanup()
                    except BaseException as error:
                        cleanup_errors.append(str(error)[:500])
                if cleanup_errors:
                    report['cleanup_errors'] = cleanup_errors
                    if primary is None:
                        raise RuntimeError('Local debug cleanup failed: ' + cleanup_errors[0])
            notify('verify', 'Verifying all configured Flash regions and protected bytes after debugging')
            after = read_flash(target, profile)
            actual_image = image_from_backup(after, profile, len(image))
            report.update({'results': results, 'flash_unchanged': after == previous,
                           'full_readback_matches': actual_image == image,
                           'boot_journal_preserved_during_flash':
                               after == expected_flash(previous, profile, actual_image)})
            if after != previous:
                raise RuntimeError('Flash or protected bytes changed during debugging; full original backup retained')
            report.update({'status': 'debugged', 'debugged': True, 'verified': True,
                           'elapsed_seconds': round(time.monotonic() - started, 3)})
            if len(json.dumps(report).encode('utf-8')) > MAX_RESULT_BYTES:
                raise RuntimeError('Local debug report exceeded the 64-KiB result limit')
            _write_report(root, report)
        except BaseException as error:
            report.update({'status': 'failed', 'debugged': False, 'verified': False,
                           'error': str(error)[:2000],
                           'elapsed_seconds': round(time.monotonic() - started, 3)})
            _write_report(root, report)
            raise
    notify('complete', 'Local debug completed with all Flash unchanged; target remains halted')
    return report
