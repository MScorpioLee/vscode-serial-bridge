"""Bounded local HC32F002 GDB inspection with a complete Flash backup."""

import argparse
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import re
import selectors
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time

from flash_worker import (FLASH_BYTES, PROGRAM_END, MAX_MANIFEST_BYTES, HEX256,
                          _hash, _identify, _inputs, _job_directory, _read_file,
                          _write_backup)

MAX_ELF_BYTES = 16 * 1024 * 1024
MAX_RESULT_BYTES = 64 * 1024
MAX_ACTION_BYTES = 4096
MAX_GDB_OUTPUT_BYTES = 1024 * 1024
MEMORY_WINDOWS = ((0, FLASH_BYTES), (0x20000000, 0x20000800), (0x00100D90, 0x00100DBC))


def _integer(value, name, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer from {minimum} to {maximum}")
    return value


def _address(value):
    if isinstance(value, str) and re.fullmatch(r"0x[0-9a-fA-F]{1,8}", value):
        value = int(value, 16)
    return _integer(value, "address", 0, 0xFFFFFFFF)


def _actions(value, image_bytes, allow_empty, image_start=0, memory_windows=None):
    if not isinstance(value, list) or len(value) > 32 or (not value and not allow_empty):
        raise ValueError("Debug actions must be a list of 1 to 32 structured actions")
    normalized = []
    fields = {"halt": set(), "continue": {"wait_ms"}, "step": {"count", "wait_ms"},
              "next": {"count", "wait_ms"}, "breakpoint": {"address"},
              "registers": set(), "backtrace": {"limit"}, "locals": set(),
              "read_memory": {"address", "length"}}
    for item in value:
        if not isinstance(item, dict) or item.get("op") not in fields:
            raise ValueError("Unsupported structured debug action")
        op = item["op"]
        if set(item) - fields[op] - {"op"}:
            raise ValueError(f"Unsupported fields for debug action {op}")
        action = {"op": op}
        if op in {"continue", "step", "next"}:
            action["wait_ms"] = _integer(item.get("wait_ms", 1000), "wait_ms", 1, 5000)
        if op in {"step", "next"}:
            action["count"] = _integer(item.get("count", 1), "count", 1, 16)
        if op == "backtrace":
            action["limit"] = _integer(item.get("limit", 16), "limit", 1, 32)
        if op in {"breakpoint", "read_memory"}:
            address = _address(item.get("address"))
            action["address"] = address
            if op == "breakpoint":
                if address % 2 or not image_start <= address < image_start + image_bytes - 1:
                    raise ValueError("Hardware breakpoint must be an even address within the verified image")
            else:
                length = _integer(item.get("length"), "length", 1, 256)
                windows = MEMORY_WINDOWS if memory_windows is None else memory_windows
                if not any(start <= address and address + length <= end for start, end in windows):
                    raise ValueError("Debug reads are limited to Flash, RAM and identity ROM; MMIO is excluded")
                action["length"] = length
        normalized.append(action)
    return normalized


def _verify_elf(elf, image):
    # Use the small, fixed ELF32 program-header format rather than executing an
    # uploaded tool or reading auto-load scripts from a debugger symbol file.
    if len(elf) < 52:
        raise ValueError("Invalid ARM ELF header")
    header = struct.unpack_from("<16sHHIIIIIHHHHHH", elf)
    ident, kind, machine, version, entry, offset = header[:6]
    ehsize, phsize, count = header[8:11]
    if (ident[:7] != b"\x7fELF\x01\x01\x01" or kind != 2 or machine != 40 or version != 1
            or ehsize != 52 or phsize != 32 or not 1 <= count <= 128
            or offset < 52 or offset + count * 32 > len(elf)
            or not 0 <= (entry & ~1) < len(image)):
        raise ValueError("Debug symbols must be a bounded little-endian ARM ELF32 executable")
    segments = []
    for index in range(count):
        segment = struct.unpack_from("<IIIIIIII", elf, offset + index * 32)
        kind, file_offset, virtual, physical, file_bytes, memory_bytes, _, _ = segment
        if kind != 1:
            continue
        if (file_bytes > memory_bytes or file_offset + file_bytes > len(elf)
                or not (0 <= virtual < PROGRAM_END and virtual + memory_bytes <= PROGRAM_END
                        or 0x20000000 <= virtual < 0x20000800 and virtual + memory_bytes <= 0x20000800)):
            raise ValueError("ELF load segment exceeds the F002 Flash/RAM geometry")
        if not file_bytes:
            continue
        if physical + file_bytes > len(image):
            raise ValueError("ELF load segment does not fit the verified image")
        segments.append((physical, elf[file_offset:file_offset + file_bytes]))
    cursor = 0
    for physical, data in sorted(segments):
        if physical != cursor or image[physical:physical + len(data)] != data:
            raise ValueError("ELF load segments do not exactly match the verified binary image")
        cursor += len(data)
    if cursor != len(image):
        raise ValueError("ELF symbols do not cover the complete verified binary image")


def _debug_inputs(request, job_dir):
    if not isinstance(request, dict):
        raise ValueError("Debug request must be an object")
    operation = request.get("operation")
    if operation != "debug" and not (operation == "validate" and request.get("debug_materials") is True):
        raise ValueError("An explicit debug or debug-material validation operation is required")
    if "gdb_path" in request:
        raise ValueError("GDB executable paths cannot be supplied by a network request")
    # Reuse the exact firmware/manifest/device-pack policy of the flash worker.
    root, image, report = _inputs({**request, "operation": "validate"}, job_dir)
    elf = _read_file(root, "firmware.elf", MAX_ELF_BYTES)
    wanted = request.get("elf_sha256")
    if not isinstance(wanted, str) or not HEX256.fullmatch(wanted) or _hash(elf) != wanted:
        raise ValueError("elf_sha256 does not match the staged ELF file")
    manifest = json.loads(_read_file(root, "manifest.json", MAX_MANIFEST_BYTES))
    metadata = manifest.get("files", {}).get("elf")
    if not isinstance(metadata, dict) or metadata.get("sha256") != wanted:
        raise ValueError("Firmware manifest is missing matching ELF verification metadata")
    for field in ("bytes", "size"):
        if field in metadata and (type(metadata[field]) is not int or metadata[field] != len(elf)):
            raise ValueError("Firmware manifest ELF size mismatch")
    _verify_elf(elf, image)
    actions = _actions(request.get("actions", []), len(image), allow_empty=operation == "validate")
    timeout = _integer(request.get("timeout", 180), "timeout", 10, 600)
    report.update({"elf_sha256": wanted, "elf_bytes": len(elf), "actions": actions, "timeout": timeout})
    return root, image, report


def validate_debug_request(request, job_dir):
    """Validate fixed staged debug materials without importing a probe backend."""
    return _debug_inputs(request, job_dir)[2]


def _write_report(root, report):
    data = json.dumps(report, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    if len(data) > 1024 * 1024:
        raise RuntimeError("Local debug artifact report exceeded its 1-MiB limit")
    fd, name = tempfile.mkstemp(prefix=".debug-report-", dir=root)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, root / "report.json")
        directory_fd = os.open(root, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        Path(name).unlink(missing_ok=True)


def _gdb_path():
    # Environment is controlled by the local extension, never by the NAS job.
    path = Path(os.environ.get("SERIALBRIDGE_GDB_PATH",
                               "~/.local/share/serialbridge/toolchain/bin/arm-none-eabi-gdb")).expanduser()
    if not path.is_absolute():
        raise ValueError("The locally configured GDB path must be absolute")
    path = path.resolve(strict=True)
    info = path.stat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid not in {0, os.geteuid()}
            or info.st_mode & 0o022 or not os.access(path, os.X_OK)):
        raise ValueError("The locally configured ARM GDB must be an owned, non-writable executable")
    return path


class _MI:
    """Token-correlated, output-bounded GDB/MI transport; no command interpreter."""

    def __init__(self, gdb_path, root, deadline):
        self.deadline = deadline
        self.token = 0
        self.running = False
        self.buffer = b""
        self.output_bytes = 0
        self.selector = selectors.DefaultSelector()
        # Do not create a new process group: the local server owns the worker's
        # complete process group and can cancel both worker and native GDB.
        self.process = None
        try:
            self.process = subprocess.Popen(
                [str(gdb_path), "-nx", "-nh", "--quiet", "--interpreter=mi2",
                 "-iex", "set auto-load off", "-iex", "set auto-load safe-path /nonexistent",
                 "-iex", "set debuginfod enabled off", "-iex", "set may-call-functions off"],
                cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                close_fds=True, bufsize=0)
            self.selector.register(self.process.stdout, selectors.EVENT_READ)
        except BaseException:
            self.close()
            raise

    def _line(self, deadline):
        while b"\n" not in self.buffer:
            remaining = min(deadline, self.deadline) - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Local GDB action timed out")
            if not self.selector.select(remaining):
                raise TimeoutError("Local GDB action timed out")
            chunk = os.read(self.process.stdout.fileno(), 4096)
            if not chunk:
                raise RuntimeError("Local GDB exited or disconnected before completing the action")
            self.output_bytes += len(chunk)
            if self.output_bytes > MAX_GDB_OUTPUT_BYTES:
                raise RuntimeError("Local GDB output exceeded the job limit")
            self.buffer += chunk
            if len(self.buffer) > 16384 and b"\n" not in self.buffer:
                raise RuntimeError("Local GDB record exceeded the output limit")
        line, self.buffer = self.buffer.split(b"\n", 1)
        value = line.decode("utf-8", errors="replace").rstrip("\r")
        if value.startswith("*running"):
            self.running = True
        elif value.startswith("*stopped"):
            self.running = False
        return value

    @staticmethod
    def _append(records, line):
        records.append(line)
        if sum(len(value.encode("utf-8")) + 1 for value in records) > MAX_ACTION_BYTES:
            raise RuntimeError("Local GDB action output exceeded the 4096-byte limit")

    def command(self, command, seconds=10):
        self.token += 1
        token = str(self.token)
        self.process.stdin.write((token + command + "\n").encode("utf-8"))
        self.process.stdin.flush()
        records = []
        deadline = min(self.deadline, time.monotonic() + seconds)
        while True:
            line = self._line(deadline)
            if line and line != "(gdb) ":
                self._append(records, line)
            if line.startswith(token + "^"):
                result = line[len(token) + 1:].split(",", 1)[0]
                if result == "error":
                    raise RuntimeError("Local GDB rejected an action: " + line[:1000])
                if result not in {"done", "running", "connected"}:
                    raise RuntimeError("Unexpected local GDB result: " + line[:1000])
                if result == "running":
                    self.running = True
                return records

    def wait_stopped(self, deadline):
        records = []
        while self.running:
            self._append(records, self._line(deadline))
        return records

    def halt(self):
        if not self.running:
            return []
        records = self.command("-exec-interrupt --all", seconds=2)
        records += self.wait_stopped(min(self.deadline, time.monotonic() + 2))
        return records

    def close(self):
        # Closing a debugger must not run a detach/reset command on the board.
        # Terminate the owned subprocess; the owning worker then halts the target.
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=0.2)
        self.selector.close()
        if self.process is not None:
            self.process.stdin.close()
            self.process.stdout.close()


def _run_gdb(gdb_path, root, port, actions, deadline, on_result=None, before_close=None):
    """Run normalized actions against an owned, localhost-only GDB server."""
    mi = _MI(gdb_path, root, deadline)
    results = []
    try:
        mi.command("-gdb-set mi-async on")
        mi.command("-gdb-set pagination off")
        mi.command("-gdb-set print raw-values on")
        mi.command("-gdb-set may-write-memory off")
        mi.command("-gdb-set may-write-registers off")
        mi.command("-file-exec-and-symbols " + json.dumps(str(root / "firmware.elf")))
        mi.command(f"-target-select remote 127.0.0.1:{int(port)}")
        for action in actions:
            op = action["op"]
            records, interrupted = [], False
            if op == "halt":
                records = mi.halt()
            elif op in {"continue", "step", "next"}:
                for _ in range(action.get("count", 1)):
                    records += mi.command({"continue": "-exec-continue", "step": "-exec-step",
                                           "next": "-exec-next"}[op])
                    try:
                        records += mi.wait_stopped(min(deadline, time.monotonic() + action["wait_ms"] / 1000))
                    except TimeoutError:
                        records += mi.halt()
                        interrupted = True
                        break
            elif op == "breakpoint":
                records = mi.command(f"-break-insert -h *0x{action['address']:x}")
            elif op == "registers":
                records = mi.command("-data-list-register-values x")
            elif op == "backtrace":
                records = mi.command(f"-stack-list-frames 0 {action['limit'] - 1}")
            elif op == "locals":
                records = mi.command("-stack-list-locals --simple-values")
            elif op == "read_memory":
                records = mi.command(f"-data-read-memory-bytes 0x{action['address']:x} {action['length']}")
            else:
                raise ValueError("Unsupported normalized debug action")
            if len(json.dumps(records).encode("utf-8")) > MAX_ACTION_BYTES:
                raise RuntimeError("Local GDB action output exceeded its report limit")
            result = {"op": op, "records": records}
            if op in {"continue", "step", "next"}:
                result["interrupted"] = interrupted
            results.append(result)
            if len(json.dumps(results).encode("utf-8")) > MAX_RESULT_BYTES - 8192:
                raise RuntimeError("Local GDB results exceeded the report limit")
            if on_result is not None:
                on_result(results)
        mi.halt()
        mi.command("-break-delete")
        return results
    finally:
        primary = sys.exc_info()[1]
        cleanup_error = None
        try:
            if before_close is not None:
                before_close()
        except BaseException as error:
            cleanup_error = error
        try:
            mi.close()
        except BaseException as error:
            cleanup_error = cleanup_error or error
        if cleanup_error is not None and primary is None:
            raise cleanup_error


def _stop_server(server):
    server.stop(wait=False)
    server.join(timeout=3)
    if server.is_alive():
        raise RuntimeError("Local GDB server failed to stop; the debug job has been cancelled")


def _halt_only_server_class(base):
    class HaltOnlyGDBServer(base):
        def notify_client_detached(self, client):
            # pyOCD 0.46.1 normally resumes after its last GDB client detaches,
            # independently of resume_on_disconnect. Keep its bookkeeping but
            # never invoke that implicit resume, even briefly on EOF/quit.
            with self.lock, self.client_sessions_lock:
                was_attached = client.is_attached_to_target
                client.is_attached_to_target = False
                client._awaiting_vstopped = False
                self._release_active_run_client(client)
                if client in self.client_sessions and not client.is_socket_connected:
                    self.client_sessions.remove(client)
                if was_attached and not any(c.is_attached_to_target for c in self.client_sessions):
                    self.thread_provider = None
                    self.did_init_thread_providers = False
                    self.first_run_after_reset_or_flash = True
                    self.target.halt()
                    self._is_halted = True
                if not self.client_sessions and not self.persist:
                    self.shutdown_event.set()
    return HaltOnlyGDBServer


def run_debug(request, job_dir, uid, driver, progress=None):
    """Inspect exactly one identified board, never program, reset or auto-resume it."""
    if not isinstance(request, dict) or request.get("operation") != "debug":
        raise ValueError("run_debug requires an explicit debug operation")
    root, image, report = _debug_inputs(request, job_dir)
    if driver not in {"cmsisdap", "jlink"}:
        raise ValueError("Unsupported local probe driver")
    pattern = r"[1-9][0-9]{0,19}" if driver == "jlink" else r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"
    if not isinstance(uid, str) or not re.fullmatch(pattern, uid):
        raise ValueError("Invalid exact local probe identity")
    if os.path.lexists(root / "preflash.bin"):
        raise ValueError("This debug job already contains a backup; submit a new job instead of retrying")
    gdb_path = _gdb_path()
    started = time.monotonic()
    deadline = started + report["timeout"]
    def notify(phase, message):
        if progress is not None:
            progress({"type": "progress", "phase": phase, "message": message})
    notify("validate", "Firmware, matching ARM ELF symbols, pack and structured actions have been validated")
    from pyocd.core.session import Session
    from pyocd.probe.aggregator import DebugProbeAggregator
    from pyocd.gdbserver.gdbserver import GDBServer
    probe = DebugProbeAggregator.get_probe_with_id(f"{driver}:{uid}")
    actual = getattr(probe, "unique_id", None)
    if not isinstance(actual, str) or (actual.lower() != uid.lower() if driver == "cmsisdap" else actual != uid):
        raise RuntimeError("Selected local probe identity does not match the complete requested UID")
    options = {"no_config": True, "pack": [str(root / "device.pack")],
               "target_override": report["target"], "connect_mode": "attach", "auto_unlock": False,
               "frequency": report["frequency"], "resume_on_disconnect": False,
               "pack.debug_sequences.enable": True, "serve_local_only": True, "gdbserver_port": 0,
               "persist": True, "soft_bkpt_as_hard": True, "enable_semihosting": False,
               "semihost_use_syscalls": False, "enable_swv": False, "vector_catch": "none",
               "stdio_mode": "off"}
    if driver == "jlink":
        options["jlink.power"] = False
    selected = Session(probe, options=options)
    selected.target._svd_location = None
    with selected:
        target = selected.target
        identity = _identify(target, report["target"])
        notify("backup", "Backing up the complete 18432-byte Flash before halting or debugging")
        previous = bytes(target.read_memory_block8(0, FLASH_BYTES))
        _write_backup(root, previous)
        report.update({"status": "running", "hardware_programmed": False, "identity": identity,
                       "flash_backup": "preflash.bin", "backup_sha256": _hash(previous),
                       "probe_uid": uid, "probe_driver": driver, "results": []})
        _write_report(root, report)
        try:
            if previous[:len(image)] != image:
                raise RuntimeError("Actual Flash does not match this image; program the verified image first. Full backup retained")
            target.halt()
            # An initially running firmware may have updated Flash between the
            # required pre-halt backup and halt. Do not debug a changed image or
            # journal without preserving and reporting that distinction.
            if bytes(target.read_memory_block8(0, FLASH_BYTES)) != previous:
                raise RuntimeError("Flash or boot journal changed while halting; full original backup retained")
            server = None
            try:
                server = _halt_only_server_class(GDBServer)(selected, target_running=False)
                server.start()
                notify("debug", "Running bounded local GDB actions; target will remain halted")
                def save_partial(results):
                    report["results"] = list(results)
                    _write_report(root, report)
                results = _run_gdb(gdb_path, root, server.port, report["actions"], deadline,
                                   on_result=save_partial, before_close=target.halt)
            finally:
                # Halt before a potentially slow join so cancellation cannot
                # leave the board running while the supervisor reaps workers.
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
                    report["cleanup_errors"] = cleanup_errors
                    if primary is None:
                        raise RuntimeError("Local debug cleanup failed: " + cleanup_errors[0])
            notify("verify", "Verifying the complete Flash and boot journal after debugging")
            after = bytes(target.read_memory_block8(0, FLASH_BYTES))
            report.update({"results": results, "flash_unchanged": after == previous,
                           "full_readback_matches": after[:len(image)] == image,
                           "boot_journal_preserved_during_flash": after[PROGRAM_END:] == previous[PROGRAM_END:]})
            if after != previous:
                raise RuntimeError("Flash or boot journal changed during debugging; full original backup retained")
            report.update({"status": "debugged", "debugged": True, "verified": True,
                           "elapsed_seconds": round(time.monotonic() - started, 3)})
            if len(json.dumps(report).encode("utf-8")) > MAX_RESULT_BYTES:
                raise RuntimeError("Local debug report exceeded the 64-KiB result limit")
            _write_report(root, report)
        except BaseException as error:
            report.update({"status": "failed", "verified": False, "debugged": False,
                           "error": str(error)[:2000], "elapsed_seconds": round(time.monotonic() - started, 3)})
            _write_report(root, report)
            raise
    notify("complete", "Local debug actions completed with unchanged Flash and journal; target remains halted")
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--request", type=Path, required=True)
    parser.add_argument("--job-dir", type=Path, required=True)
    parser.add_argument("--uid", required=True)
    parser.add_argument("--driver", choices=["cmsisdap", "jlink"], required=True)
    parser.add_argument("--probe-lock-fd", type=int)
    args = parser.parse_args(argv)
    if args.probe_lock_fd is not None:
        if args.probe_lock_fd < 3:
            parser.error("Invalid inherited probe lock")
        os.set_inheritable(args.probe_lock_fd, False)
    os.umask(0o077)
    output = sys.stdout
    def emit(event):
        print(json.dumps(event, ensure_ascii=True, separators=(",", ":")), file=output, flush=True)
    def interrupted(*_):
        raise InterruptedError("Local debug job cancelled; target will not be reset or resumed; inspect the retained backup")
    signal.signal(signal.SIGTERM, interrupted)
    root = None
    try:
        root = _job_directory(args.job_dir)
        if args.request != root / "request.json":
            raise ValueError("Request must be the staged job request.json")
        request = json.loads(_read_file(root, "request.json", MAX_MANIFEST_BYTES))
        with redirect_stdout(sys.stderr):
            if isinstance(request, dict) and request.get("operation") == "validate":
                result = validate_debug_request(request, root)
            else:
                result = run_debug(request, root, args.uid, args.driver, progress=emit)
        emit({"type": "result", "result": result})
        return 0
    except (Exception, KeyboardInterrupt) as error:
        backup = root / "preflash.bin" if root is not None else None
        retained = backup is not None and backup.is_file() and not backup.is_symlink()
        emit({"type": "error", "message": str(error)[:2000], "backup_retained": retained})
        return 130 if isinstance(error, (InterruptedError, KeyboardInterrupt)) else 1


if __name__ == "__main__":
    raise SystemExit(main())
