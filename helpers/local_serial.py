#!/usr/bin/env python3
"""POSIX serial owner. stdout is exclusively the documented NDJSON protocol.

pySerial configures the UART; nonblocking POSIX writes let each tx acknowledge
exactly the prefix the driver accepted, even if a later write fails. One select
loop services input, RX, TX and output concurrently, with bounded queues.
"""
import argparse
import base64
import binascii
import codecs
from collections import deque
import errno
import fcntl
import json
import os
from pathlib import Path
import re
import select
import signal
import sys
import termios
import time

MAX_PENDING = 4 * 1024 * 1024
MAX_OUTPUT = 4 * 1024 * 1024
MAX_LINE = 6 * 1024 * 1024
CHUNK = 16384


def frame(message):
    return (json.dumps(message, separators=(",", ":"), ensure_ascii=True) + "\n").encode("ascii")


class ProtocolArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def arguments(argv):
    parser = ProtocolArgumentParser(description=__doc__)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--port")
    parser.add_argument("--baud", type=int, default=460800)
    parser.add_argument("--data-bits", type=int, choices=[5, 6, 7, 8], default=8)
    parser.add_argument("--stop-bits", type=float, choices=[1, 1.5, 2], default=1)
    parser.add_argument("--parity", choices=["none", "even", "odd", "mark", "space"], default="none")
    parser.add_argument("--flow-control", choices=["none", "hardware", "software"], default="none")
    parser.add_argument("--allow-remote-baud", action="store_true")
    parser.add_argument("--local-log", type=Path)
    args = parser.parse_args(argv)
    if not args.list:
        if not args.port or "\x00" in args.port:
            raise ValueError("--port is required and must be a valid device path")
        if not 0 < args.baud <= 2147483647:
            raise ValueError("baud must be a positive 32-bit integer")
        if args.allow_remote_baud and not 50 <= args.baud <= 4_000_000:
            raise ValueError("Remote baud control requires a default from 50 to 4000000")
        if args.local_log is not None and (args.allow_remote_baud or not args.local_log.is_absolute()):
            raise ValueError("A local log requires an absolute path and disables remote baud control")
    return args


def list_devices():
    from serial.tools import list_ports
    result = []
    for port in list_ports.comports():
        product = port.product or port.description or port.name or "Serial port"
        chip = {(0x1A86, 0x7523): "CH340", (0x1A86, 0x5523): "CH341",
                (0x10C4, 0xEA60): "CP210x"}.get((port.vid, port.pid))
        if chip is None:
            match = re.search(r"CH34[0-9]|CH91[0-9][0-9]|CP210[0-9X]?|FT232", product, re.I)
            chip = match.group(0).upper() if match else "USB Serial" if port.vid is not None else "Serial"
        name = chip if product.lower() in ["usb serial", "usb2.0-serial", "n/a"] else f"{chip} · {product}"
        result.append({"device": port.device, "name": name, "label": f"串口 · {name}", "product": product, "chip": chip,
                       "vid": port.vid, "pid": port.pid, "serial_number": port.serial_number})
    return sorted(result, key=lambda item: (item["device"].casefold(), item["device"]))


def open_serial(args):
    import serial

    class NoResetSerial(serial.Serial):
        # pySerial 3.5's open() otherwise forces its initial DTR/RTS state. Do not
        # pulse or force either line; hardware RTS flow, if requested, is kernel-owned.
        # A USB driver may itself change modem lines on open; software cannot promise
        # that every adapter preserves electrical state across open/close.
        def _reconfigure_port(self, force_update=False):
            # Acquire before touching termios; super() takes this same lock again.
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # Darwin stores a standard placeholder in termios for IOSSIOSPEED
            # rates. Any tcsetattr after pySerial applies the custom rate would
            # overwrite it, so HUPCL must be cleared before that final operation.
            attrs = termios.tcgetattr(self.fd)
            if attrs[2] & termios.HUPCL:
                attrs[2] &= ~termios.HUPCL
                termios.tcsetattr(self.fd, termios.TCSANOW, attrs)
            super()._reconfigure_port(force_update=force_update)

        def _update_dtr_state(self):
            pass

        def _update_rts_state(self):
            pass

    port = NoResetSerial(port=None, baudrate=args.baud, bytesize=args.data_bits,
                         stopbits=args.stop_bits,
                         parity={"none": "N", "even": "E", "odd": "O", "mark": "M", "space": "S"}[args.parity],
                         xonxoff=args.flow_control == "software",
                         rtscts=args.flow_control == "hardware", dsrdtr=False,
                         timeout=0, write_timeout=0, exclusive=True)
    port.port = args.port
    exclusive = False
    try:
        port.open()
        # flock covers cooperating owners; TIOCEXCL also rejects other tty opens.
        fcntl.ioctl(port.fileno(), termios.TIOCEXCL)
        exclusive = True
        return port
    except Exception as error:
        if port.is_open and exclusive:
            try:
                fcntl.ioctl(port.fileno(), termios.TIOCNXCL)
            except OSError:
                pass
        try:
            port.close()
        except OSError:
            pass
        raise RuntimeError(f"Cannot open/configure serial port at {args.baud} baud: {error}") from error


class LocalLog:
    def __init__(self, path):
        from local_runtime import private_directory
        from remote_bridge import LOG_LIMIT, RingLog

        private_directory(path.parent)
        self.path = path
        self.file = RingLog(path, LOG_LIMIT)
        self.decoder = codecs.getincrementaldecoder('utf-8')('replace')

    def append(self, data):
        self.file.write(self.decoder.decode(data).encode('utf-8'))

    def close(self):
        try:
            self.file.write(self.decoder.decode(b'', final=True).encode('utf-8'))
        finally:
            self.file.close()


class Bridge:
    def __init__(self, port, default_baud=None, allow_remote_baud=False, local_log=None):
        self.port = port
        self.local_log = local_log
        self.fd = port.fileno()
        self.running = True
        self.exit_code = 0
        self.drain_deadline = None
        self.drain_output = False
        self.incoming = bytearray()
        self.pending = deque()
        self.pending_size = 0
        self.output = deque()
        self.output_size = 0
        observed = getattr(port, "baudrate", None)
        self.default_baud = observed if default_baud is None else default_baud
        self.current_baud = observed if type(observed) is int else self.default_baud
        if allow_remote_baud and (type(self.current_baud) is not int or not 50 <= self.current_baud <= 4_000_000
                                  or type(self.default_baud) is not int or not 50 <= self.default_baud <= 4_000_000):
            raise ValueError("Remote baud control requires a valid saved/default rate")
        if type(allow_remote_baud) is not bool:
            raise ValueError("Remote baud permission must be boolean")
        self.allow_remote_baud = allow_remote_baud
        self.baud_request = None
        self.wire_idle_at = 0.0
        self.driver_empty_since = None
        self.restore_attempted = False
        self.baud_activity = False
        self.baud_uncertain = False
        self.completed_baud_ids = deque(maxlen=128)

    def emit(self, event):
        data = frame(event)
        self.output.append(memoryview(data))
        self.output_size += len(data)

    def stop(self, *, drain_output=False):
        self.running = False
        self.drain_output = drain_output
        if self.drain_deadline is None:
            self.drain_deadline = time.monotonic() + 2

    def fail(self, error):
        if self.exit_code:
            return
        self.exit_code = 1
        message = str(error) or type(error).__name__
        if self.pending_size:
            message += f"; {self.pending_size} queued bytes were not written"
        self.emit({"type": "error", "message": message})
        print(message, file=sys.stderr, flush=True)
        self.stop(drain_output=True)

    def _baud_result(self, identifier, ok, message=None):
        event = {"type": "baud_result", "id": identifier, "ok": ok, "baud": self.current_baud}
        if message:
            event["message"] = str(message)[:1000]
        self.emit(event)

    def _flow_control_active(self):
        return any(bool(getattr(self.port, name, False)) for name in ("rtscts", "xonxoff", "dsrdtr"))

    def request_baud(self, command):
        if set(command) - {"type", "id", "baud", "timeout_ms"}:
            raise ValueError("Unsupported baud control fields")
        identifier, baud, timeout = command.get("id"), command.get("baud"), command.get("timeout_ms", 5000)
        if not isinstance(identifier, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", identifier):
            raise ValueError("Baud control id must be a safe ASCII identifier of 1 to 100 characters")
        if type(baud) is not int or not 50 <= baud <= 4_000_000:
            raise ValueError("Baud control requires an integer from 50 to 4000000")
        if type(timeout) is not int or not 1 <= timeout <= 5000:
            raise ValueError("Baud control timeout must be an integer from 1 to 5000 ms")
        if self.baud_request is not None or identifier in self.completed_baud_ids:
            raise ValueError("Baud control is already pending or its id has already completed")
        if not self.allow_remote_baud:
            self._baud_result(identifier, False, "Remote baud changes are disabled for this channel")
            return
        if self._flow_control_active():
            self._baud_result(identifier, False, "Remote baud changes require UART flow control to be disabled")
            return
        self.baud_activity = True
        self.baud_request = {"id": identifier, "baud": baud, "previous": self.current_baud,
                             "deadline": time.monotonic() + timeout / 1000}
        self.driver_empty_since = None

    def _configure_baud(self, baud):
        if not getattr(self.port, "is_open", True):
            raise OSError("Serial port closed before baud configuration")
        # pySerial 3.5 always invokes the open driver's _reconfigure_port here,
        # even when its cached property already has this value after a failure.
        # A cached value alone must never be treated as rollback confirmation.
        self.port.baudrate = baud
        if not getattr(self.port, "is_open", True) or self.port.baudrate != baud:
            raise OSError("Driver did not confirm the requested serial baud")

    def service_baud(self):
        request = self.baud_request
        if request is None or not self.running:
            return
        now = time.monotonic()
        if now >= request["deadline"]:
            self.baud_request = None
            self._baud_result(request["id"], False, "UART drain deadline expired; channel is stopping")
            self.fail("UART drain timed out before changing baud; queued bytes are cancelled")
            return
        if self.pending:
            self.driver_empty_since = None
            return
        try:
            waiting = self.port.out_waiting
            if type(waiting) is not int or waiting < 0:
                raise OSError("Driver cannot report bounded serial output drain")
        except Exception as error:
            self.baud_request = None
            self._baud_result(request["id"], False, "UART drain failed; channel is stopping: " + str(error))
            self.fail(error)
            return
        if waiting:
            self.driver_empty_since = None
            return
        if self.driver_empty_since is None:
            self.driver_empty_since = now
        # A USB driver's queue count may not include every FIFO byte. For an
        # unthrottled UART, retain the conservative old-rate wire-time estimate
        # and at least 20 ms plus two old-rate characters after first empty.
        guard = .020 + 2 * self._character_bits() / self.current_baud
        if now < max(self.wire_idle_at, self.driver_empty_since) + guard:
            return
        self.baud_request = None
        self.completed_baud_ids.append(request["id"])
        self.baud_uncertain = True
        try:
            self._configure_baud(request["baud"])
        except Exception as error:
            try:
                self._configure_baud(request["previous"])
            except Exception as rollback_error:
                self._baud_result(request["id"], False, "Serial baud is uncertain; rollback failed; channel is stopping: " + str(rollback_error))
                self.fail("Baud configuration failed and rollback could not be confirmed: " + str(error))
                return
            self.current_baud = request["previous"]
            self.baud_uncertain = False
            self._baud_result(request["id"], False, "Driver rejected baud; previous baud reapplied: " + str(error))
            return
        self.current_baud = request["baud"]
        self.baud_uncertain = False
        self.wire_idle_at = now
        self._baud_result(request["id"], True)

    def _character_bits(self):
        size = getattr(self.port, "bytesize", 8)
        stop = getattr(self.port, "stopbits", 1)
        parity = getattr(self.port, "parity", "N")
        if type(size) is not int or not 5 <= size <= 8:
            size = 8
        if type(stop) not in (int, float) or stop not in (1, 1.5, 2):
            stop = 1
        return 1 + size + (0 if parity in ("N", "none", None) else 1) + stop

    def restore_default(self):
        if self.restore_attempted:
            return
        self.restore_attempted = True
        self.pending.clear()
        self.pending_size = 0
        needs_restore = (self.allow_remote_baud and
                         (self.baud_uncertain or self.current_baud != self.default_baud
                          or self.baud_request is not None))
        needs_purge = self.allow_remote_baud and (self.baud_activity or needs_restore)
        self.baud_request = None
        if not needs_purge:
            return
        # Stop/EOF never waits for queued bytes to transmit at an obsolete baud.
        # Purge the driver's TX queue before restoring the saved rate. Neither
        # operation reopens the port or touches DTR/RTS.
        try:
            self.port.reset_output_buffer()
        except Exception as error:
            # If purge cannot be confirmed, changing speed could transmit old
            # queued bytes at the restored rate. Close instead; next open always
            # starts with the saved default.
            print("UART output purge during shutdown failed; default restore skipped: " + str(error), file=sys.stderr, flush=True)
            return
        if not needs_restore:
            return
        try:
            self._configure_baud(self.default_baud)
            self.current_baud = self.default_baud
            self.baud_uncertain = False
        except Exception as error:
            print("UART default baud restore during shutdown failed: " + str(error), file=sys.stderr, flush=True)

    def command(self, command):
        if not isinstance(command, dict):
            raise ValueError("protocol message must be an object")
        if command.get("type") == "stop":
            self.stop()
            return
        if command.get("type") == "state":
            return
        if command.get("type") == "set_baud":
            self.request_baud(command)
            return
        if command.get("type") != "write":
            raise ValueError("unsupported protocol message type")
        if self.baud_request is not None:
            raise ValueError("New UART writes are rejected while a baud change is pending")
        identifier = command.get("id")
        if not isinstance(identifier, str) or len(identifier) > 256:
            raise ValueError("write id must be a string of at most 256 characters")
        encoded = command.get("data")
        if not isinstance(encoded, str):
            raise ValueError("write data must be base64 text")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError("invalid base64 write data") from error
        if not data:
            raise ValueError("write data must not be empty")
        if len(data) > MAX_PENDING - self.pending_size:
            raise ValueError("serial write queue limit exceeded (4 MiB)")
        self.pending.append((memoryview(data), identifier))
        self.pending_size += len(data)

    def read_commands(self):
        chunk = os.read(sys.stdin.fileno(), 65536)
        if not chunk:
            if self.incoming:
                raise ValueError("stdin ended in an incomplete protocol frame")
            self.stop()
            return
        self.incoming.extend(chunk)
        while self.running:
            newline = self.incoming.find(b"\n")
            if newline < 0:
                if len(self.incoming) > MAX_LINE:
                    raise ValueError("protocol frame limit exceeded (6 MiB)")
                return
            if newline > MAX_LINE:
                raise ValueError("protocol frame limit exceeded (6 MiB)")
            line = bytes(self.incoming[:newline])
            del self.incoming[:newline + 1]
            self.command(json.loads(line))

    def read_serial(self):
        data = os.read(self.fd, CHUNK)
        if not data:
            raise OSError("serial device disconnected")
        if self.local_log is not None:
            self.local_log.append(data)
        self.emit({"type": "rx", "data": base64.b64encode(data).decode("ascii")})

    def write_serial(self):
        data, identifier = self.pending[0]
        count = os.write(self.fd, data[:CHUNK])
        if not count:
            raise OSError("serial write accepted zero bytes")
        self.pending_size -= count
        if type(self.current_baud) is int and self.current_baud > 0:
            self.wire_idle_at = max(self.wire_idle_at, time.monotonic()) + count * self._character_bits() / self.current_baud
        self.emit({"type": "tx", "data": base64.b64encode(data[:count]).decode("ascii"), "id": identifier})
        if count == len(data):
            self.pending.popleft()
        else:
            self.pending[0] = (data[count:], identifier)

    def write_output(self):
        data = self.output[0]
        count = os.write(sys.stdout.fileno(), data)
        if not count:
            raise BrokenPipeError("protocol output closed")
        self.output_size -= count
        if count == len(data):
            self.output.popleft()
        else:
            self.output[0] = data[count:]

    def run(self):
        os.set_blocking(sys.stdin.fileno(), False)
        os.set_blocking(sys.stdout.fileno(), False)
        ready = {"type": "ready"}
        if type(self.current_baud) is int:
            ready.update({"baud": self.current_baud, "default_baud": self.default_baud,
                          "allow_remote_baud": self.allow_remote_baud})
        if self.local_log is not None:
            ready['log'] = str(self.local_log.path)
        self.emit(ready)
        signal.signal(signal.SIGTERM, lambda *_: self.stop())
        signal.signal(signal.SIGINT, lambda *_: self.stop())
        try:
            return self._run_loop()
        finally:
            self.restore_default()

    def _run_loop(self):
        while True:
            if self.running:
                self.service_baud()
            if not self.running:
                # Stop/failure must cancel UART driver bytes and restore before
                # waiting for a blocked diagnostic output reader to drain.
                self.restore_default()
                # Clean queues here, rather than in a signal handler that could
                # interrupt an in-progress queue write.
                self.pending.clear()
                self.pending_size = 0
                if not self.drain_output:
                    self.output.clear()
                    self.output_size = 0
                if not self.output:
                    return self.exit_code
                if time.monotonic() > self.drain_deadline:
                    print("protocol output did not drain before shutdown", file=sys.stderr, flush=True)
                    return 1
            # Backpressure pauses UART traffic, but each loop must still read a
            # bounded batch of commands so stop cannot be trapped behind output.
            capacity = self.output_size < MAX_OUTPUT - 4 * CHUNK
            reads = [sys.stdin.fileno()] if self.running else []
            if self.running and capacity:
                reads.append(self.fd)
            writes = [sys.stdout.fileno()] if self.output else []
            if self.running and capacity and self.pending:
                writes.append(self.fd)
            try:
                readable, writable, _ = select.select(reads, writes, [], .01 if self.baud_request is not None else .1)
                if sys.stdout.fileno() in writable:
                    self.write_output()
                if self.running and sys.stdin.fileno() in readable:
                    self.read_commands()
                if self.running and self.fd in readable:
                    self.read_serial()
                if self.running and self.fd in writable and self.pending:
                    self.write_serial()
            except (BrokenPipeError, ConnectionResetError):
                print("protocol output disconnected", file=sys.stderr, flush=True)
                return 1
            except OSError as error:
                if error.errno not in [errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR]:
                    self.fail(error)
            except (ValueError, TypeError, OverflowError, RecursionError) as error:
                self.fail(error)


def main(argv=None):
    port = None
    local_log = None
    try:
        args = arguments(argv)
        if args.list:
            print(json.dumps(list_devices(), ensure_ascii=True))
            return 0
        port = open_serial(args)
        if args.local_log is not None:
            local_log = LocalLog(args.local_log)
        return Bridge(port, default_baud=args.baud, allow_remote_baud=args.allow_remote_baud, local_log=local_log).run()
    except Exception as error:
        message = str(error) or type(error).__name__
        try:
            sys.stdout.buffer.write(frame({"type": "error", "message": message}))
            sys.stdout.buffer.flush()
        except (BrokenPipeError, OSError):
            pass
        print(message, file=sys.stderr, flush=True)
        return 1
    finally:
        if port is not None:
            try:
                fcntl.ioctl(port.fileno(), termios.TIOCNXCL)
            except OSError:
                pass
            port.close()
        if local_log is not None:
            local_log.close()


if __name__ == "__main__":
    raise SystemExit(main())
