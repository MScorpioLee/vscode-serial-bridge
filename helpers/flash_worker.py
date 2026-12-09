"""Local, fixed-policy HC32F002 programming with complete backup and verification."""

import argparse
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import re
import signal
import stat
import struct
import sys
import tempfile
import time
import zipfile

FLASH_BYTES = 0x4800
PROGRAM_END = 0x4400
JOURNAL_BYTES = 1024
MAX_PACK_BYTES = 64 * 1024 * 1024
MAX_MANIFEST_BYTES = 1024 * 1024
TARGETS = re.compile(r"hc32f002[cd]4p[bz]\Z")
HEX256 = re.compile(r"[0-9a-f]{64}\Z")
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\Z")


def _job_directory(directory):
    directory = Path(directory)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
        raise ValueError("Flash job directory must be an owned directory, not a symlink")
    return directory


def _read_file(root, name, maximum):
    fd = os.open(root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or not 0 < info.st_size <= maximum):
            raise ValueError(f"Invalid staged {name}")
        value = stream.read(maximum + 1)
    if len(value) != info.st_size or len(value) > maximum:
        raise ValueError(f"Staged {name} changed or exceeded its size limit")
    return value


def _hash(value):
    return hashlib.sha256(value).hexdigest()


def _inputs(request, directory):
    if not isinstance(request, dict):
        raise ValueError("Flash request must be an object")
    if request.get("operation") not in {"validate", "flash"}:
        raise ValueError("Unsupported flash operation")
    target = request.get("target")
    if not isinstance(target, str) or not TARGETS.fullmatch(target.lower()):
        raise ValueError("Only explicit HC32F002 C4PB/C4PZ/D4PB/D4PZ targets are supported")
    frequency = request.get("frequency", 100000)
    if type(frequency) is not int or not 10000 <= frequency <= 2000000:
        raise ValueError("SWD frequency must be an integer from 10000 to 2000000 Hz")
    for field in ("board", "profile"):
        value = request.get(field)
        if not isinstance(value, str) or not NAME.fullmatch(value):
            raise ValueError(f"Invalid explicit {field}")
    root = _job_directory(directory)
    image = _read_file(root, "image.bin", PROGRAM_END)
    pack = _read_file(root, "device.pack", MAX_PACK_BYTES)
    manifest_data = _read_file(root, "manifest.json", MAX_MANIFEST_BYTES)
    hashes = {}
    for field, data in [("image_sha256", image), ("pack_sha256", pack),
                        ("manifest_sha256", manifest_data)]:
        wanted = request.get(field)
        if not isinstance(wanted, str) or not HEX256.fullmatch(wanted) or _hash(data) != wanted:
            raise ValueError(f"{field} does not match the staged file")
        hashes[field] = wanted
    if not 192 <= len(image) <= PROGRAM_END or struct.unpack_from("<I", image)[0] != 0x20000800:
        raise ValueError("Invalid F002 image size or initial stack pointer")
    try:
        manifest = json.loads(manifest_data)
    except (ValueError, UnicodeDecodeError) as error:
        raise ValueError("Invalid firmware manifest JSON") from error
    if not isinstance(manifest, dict):
        raise ValueError("Firmware manifest must be an object")
    if manifest.get("board") != request["board"]:
        raise ValueError("Firmware board does not match the requested board")
    if "profile" in manifest and manifest["profile"] != request["profile"]:
        raise ValueError("Firmware profile does not match the requested profile")
    try:
        binary = manifest["files"]["bin"]
        if not isinstance(binary, dict) or binary.get("sha256") != hashes["image_sha256"]:
            raise ValueError("Firmware manifest binary hash mismatch")
        if "bytes" in binary and (type(binary["bytes"]) is not int or binary["bytes"] != len(image)):
            raise ValueError("Firmware manifest binary size mismatch")
    except (KeyError, TypeError) as error:
        raise ValueError("Firmware manifest is missing binary verification metadata") from error
    if "flash_program_region" in manifest and manifest["flash_program_region"] != [0, PROGRAM_END]:
        raise ValueError("Firmware manifest does not preserve the F002 journal region")
    if "boot_journal_pages" in manifest and manifest["boot_journal_pages"] != [PROGRAM_END, PROGRAM_END + 512]:
        raise ValueError("Firmware manifest journal geometry does not match F002")
    try:
        with zipfile.ZipFile(io.BytesIO(pack)) as archive:
            descriptors = [entry for entry in archive.infolist() if entry.filename.lower().endswith(".pdsc")]
            if not descriptors or any(entry.file_size > 8 * 1024 * 1024 or entry.flag_bits & 1
                                      for entry in descriptors):
                raise ValueError("Device pack has no bounded unencrypted PDSC metadata")
            for entry in descriptors:
                archive.read(entry)
    except (OSError, RuntimeError, zipfile.BadZipFile) as error:
        raise ValueError("Invalid device pack archive") from error
    report = {"validated": True, "target": target.lower(), "frequency": frequency,
              "board": request["board"], "profile": request["profile"],
              "image_bytes": len(image), **hashes}
    # These are descriptive only. Explicit target plus actual ROM/geometry is
    # authoritative; older manifests contain inconsistent PB/PZ board labels.
    for field in ("device", "open_pin", "close_pin"):
        value = manifest.get(field)
        if value is not None and isinstance(value, (str, int)) and len(str(value)) <= 200:
            report["manifest_device" if field == "device" else field] = value
    return root, image, report


def validate_request(request, job_dir):
    """Validate fixed staged files and policy without importing/opening a probe."""
    return _inputs(request, job_dir)[2]


def _identify(target, device):
    raw = bytes(target.read_memory_block8(0x00100D90, 32))
    product = raw.split(b"\0", 1)[0].decode("ascii", errors="replace")
    flash = target.read32(0x00100DB0)
    ram = target.read32(0x00100DB4)
    sectors = target.read32(0x00100DB8)
    pins, sector_bytes = sectors >> 16, sectors & 0xFFFF
    expected_pins = 24 if "d4" in device else 20
    if (not product.startswith("HC32F002") or flash != FLASH_BYTES or ram != 0x800
            or pins != expected_pins or sector_bytes != 512):
        raise RuntimeError(f"Wrong target identity: {product!r}, flash={flash}, ram={ram}, "
                           f"pins={pins}, sector={sector_bytes}; no programming performed")
    return {"product": product, "flash_bytes": flash, "ram_bytes": ram,
            "pins": pins, "sector_bytes": sector_bytes}


def _write_backup(root, data):
    if len(data) != FLASH_BYTES:
        raise RuntimeError("Incomplete full Flash backup; no programming performed")
    fd, temporary = tempfile.mkstemp(prefix=".preflash-", dir=root)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        # Publish without replacing an existing backup, including a symlink.
        os.link(temporary, root / "preflash.bin")
        directory_fd = os.open(root, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        Path(temporary).unlink(missing_ok=True)


def run_flash(request, job_dir, uid, driver, progress=None):
    """Perform one explicit operation. Never auto-retry a failed flash."""
    if not isinstance(request, dict) or request.get("operation") != "flash":
        raise ValueError("run_flash requires an explicit flash operation")
    root, image, report = _inputs(request, job_dir)
    if driver not in {"cmsisdap", "jlink"}:
        raise ValueError("Unsupported local probe driver")
    uid_pattern = r"[1-9][0-9]{0,19}" if driver == "jlink" else r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"
    if not isinstance(uid, str) or not re.fullmatch(uid_pattern, uid):
        raise ValueError("Invalid exact local probe identity")
    if os.path.lexists(root / "preflash.bin"):
        raise ValueError("This job already contains a backup; submit a new job instead of retrying")
    started = time.monotonic()
    def notify(phase, message):
        if progress is not None:
            progress({"type": "progress", "phase": phase, "message": message})

    notify("validate", "Image, device pack, board and profile have been validated")
    # Import only after explicit flash authorization and all local validation.
    from pyocd.core.session import Session
    from pyocd.flash.loader import FlashLoader
    from pyocd.probe.aggregator import DebugProbeAggregator
    options = {"no_config": True, "pack": [str(root / "device.pack")],
               "target_override": report["target"], "connect_mode": "attach",
               "auto_unlock": False, "frequency": report["frequency"],
               "resume_on_disconnect": False, "pack.debug_sequences.enable": True}
    if driver == "jlink":
        options["jlink.power"] = False
    # ConnectHelper permits partial, case-insensitive selection. Never use
    # that fallback for an operation that can program a target. Some CMSIS
    # backends require the original USB serial's casing for the exact lookup.
    probe = DebugProbeAggregator.get_probe_with_id(f"{driver}:{uid}")
    if probe is None:
        raise RuntimeError("Requested local F002 debug probe is unavailable")
    actual_uid = getattr(probe, "unique_id", None)
    matches = (isinstance(actual_uid, str)
               and (actual_uid.lower() == uid.lower() if driver == "cmsisdap" else actual_uid == uid))
    if not matches:
        raise RuntimeError("Selected local probe identity does not match the complete requested UID")
    notify("connect", "Opening the selected local debug probe")
    selected = Session(probe, options=options)
    selected.target._svd_location = None
    with selected:
        target = selected.target
        identity = _identify(target, report["target"])
        notify("backup", "Backing up the complete 18432-byte Flash before reset/programming")
        previous = bytes(target.read_memory_block8(0, identity["flash_bytes"]))
        _write_backup(root, previous)
        target.reset_and_halt()
        journal = bytes(target.read_memory_block8(PROGRAM_END, JOURNAL_BYTES))
        if len(journal) != JOURNAL_BYTES:
            raise RuntimeError("Incomplete journal read; no programming performed")
        notify("program", "Programming image sectors while preserving the journal")
        loader = FlashLoader(selected, chip_erase="sector", smart_flash=False)
        loader.add_data(0, image)
        loader.commit()
        notify("verify", "Reading back the full image and verifying the journal")
        actual = bytes(target.read_memory_block8(0, len(image)))
        if actual != image:
            raise RuntimeError("Full image readback mismatch")
        if bytes(target.read_memory_block8(PROGRAM_END, JOURNAL_BYTES)) != journal:
            raise RuntimeError("Boot journal changed during programming")
        # A failed or disconnected write must not execute a partial image.
        target.reset()
        report.update({"verified": True, "identity": identity, "sha256": report["image_sha256"],
                       "flash_backup": "preflash.bin", "backup_sha256": _hash(previous),
                       "full_readback_matches": True, "boot_journal_preserved_during_flash": True,
                       "probe_uid": uid, "probe_driver": driver,
                       "elapsed_seconds": round(time.monotonic() - started, 3)})
    notify("complete", "Full image and preserved journal verified")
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
        raise InterruptedError("Local flash job cancelled; inspect backup and target before retrying")
    signal.signal(signal.SIGTERM, interrupted)
    root = None
    try:
        root = _job_directory(args.job_dir)
        if args.request != root / "request.json":
            raise ValueError("Request must be the staged job request.json")
        request = json.loads(_read_file(root, "request.json", MAX_MANIFEST_BYTES))
        # pyOCD and vendor code may print progress bars. Keep stdout a JSON-only
        # protocol while preserving their diagnostics on stderr.
        with redirect_stdout(sys.stderr):
            if isinstance(request, dict) and request.get("operation") == "validate":
                result = validate_request(request, root)
            else:
                result = run_flash(request, root, args.uid, args.driver, progress=emit)
        emit({"type": "result", "result": result})
        return 0
    except (Exception, KeyboardInterrupt) as error:
        backup = root / "preflash.bin" if root is not None else None
        retained = backup is not None and backup.is_file() and not backup.is_symlink()
        emit({"type": "error", "message": str(error)[:2000], "backup_retained": retained})
        return 130 if isinstance(error, (InterruptedError, KeyboardInterrupt)) else 1


if __name__ == "__main__":
    raise SystemExit(main())
