# Serial Bridge


## 1.2.0 unified workbench

Adds LAN TCP channels: forward a Mac-reachable TCP host/port to the SSH host’s loopback listener using native OpenSSH. Independent lifecycle, no payload logs or automatic reconnect. Requires Linux/Python3 on the SSH host.

Fixes native enable/bind form events blocked by the embedded frame sandbox, and simplifies repeated headings, device scan actions and direct-host controls.

One VSIX now includes Smart Life QR authorization, homes/devices/DP debugging, full UART/CMSIS-DAP/J-Link management and adjustable multi-channel logs. Split/tab pages share one physical manager. The extension keeps the `leslie.serial-bridge` identity and existing workspace bindings.

Choose Mac-local or direct SSH-host Tuya login. Direct mode executes cloud requests and privately stores the account on NAS; the Mac displays QR/UI only. NAS Codex uses a local scoped CLI without reverse port forwarding. Requires Node.js18+ (existing VS Code Server/NVM supported) and Python3. No Home Assistant or live MQTT integration; DP status is a labelled three-second cloud snapshot.

[Chinese guide](docs/使用说明.md). Existing workspace settings and log paths are retained. Reload active windows only after ongoing device tasks finish.

Connect local serial devices and CMSIS-DAP probes on a Mac to a Linux SSH host from VS Code.

Development version **1.2.0** · [中文](README.md) · [Source](https://github.com/MScorpioLee/vscode-serial-bridge)

0.2.2 fixes stopping a channel under heavy traffic: stop commands remain readable during backpressure, unsent writes are cancelled, and exited helper processes are reaped without waiting for inherited output pipes. Bounded, batched log previews keep the controls responsive.

## New in 1.2.0

- Choose local-only access or SSH mapping. Local mode does not start SSH.
- Monitor up to four panes with independent channel bindings, filters, scrolling and saved split ratios.
- Each view keeps an explicit send target; changing a different view cannot redirect a draft.
- Read-only log subscribers are isolated from UART forwarding.

## Features and scope

- Up to 8 independent channels with separate device, host, settings, counters, and logs.
- Serial: custom baud rate, data/stop bits, parity, flow control, binary duplex transport, remote Linux PTYs, and rotating logs.
- Panel: text/HEX sending, line endings, live logs, and RX/TX counters.
- Probe: pyOCD remote-probe RPC over a loopback-only SSH reverse tunnel.
- Duplicate active devices and remote endpoints are rejected.

The verified platform combination is **macOS locally and Linux over SSH**. Windows and WSL are unverified.

## Requirements

- Local Mac: VS Code 1.95+, Python 3, and SSH key authentication that works without interactive prompts.
- Local isolated Python environment: pySerial 3.5 and pyOCD 0.46.1.
- Remote Linux: Python 3 and a writable runtime directory. Serial helpers use the Python standard library.

```sh
python3 -m venv ~/.local/share/serialbridge/venv
~/.local/share/serialbridge/venv/bin/python3 -m pip install "pyserial==3.5" "pyocd==0.46.1"
```

Dependencies stay outside the system Python environment. A probe must be discoverable by local pyOCD to use probe channels.

## Install and configure

Use a VSIX from [GitHub Releases](https://github.com/MScorpioLee/vscode-serial-bridge/releases), or build one from source below.
In the VS Code Extensions menu, choose **Install from VSIX…**, or run:

```sh
code --install-extension ./serial-bridge-1.2.0.vsix
```

These instructions do not imply Marketplace availability.
The extension runs in the **local Mac UI extension host**, including when a Remote SSH workspace is open.
Installing only on the Linux host does not give it access to your Mac USB devices or Python environment.

Create a local SSH host alias, for example `ssh-target`, and verify:

```sh
ssh -o BatchMode=yes ssh-target python3 --version
```

The panel reads host aliases from the local SSH configuration. Select the intended host and set these local VS Code user settings:

```json
{
  "serialBridge.pythonPath": "~/.local/share/serialbridge/venv/bin/python3",
  "serialBridge.remoteDirectory": "~/.local/share/serialbridge"
}
```

`pythonPath` is local to the Mac. `remoteDirectory` is on Linux and defaults to `~/.local/share/serialbridge`;
its `~` means the remote login user's home. It contains serial links, logs, and status files.
Use the complete paths returned by the panel. A system-wide `/dev` alias is not required.

## Serial channels

1. Add or select a channel and choose the serial mapping type.
2. Select a local USB serial device, SSH host, default baud rate, and optional advanced UART settings.
3. Set a virtual port name such as `ttyBoard`, then start the channel explicitly.
4. Copy the remote PTY path into the Linux program that will consume the serial stream.
5. Send text or HEX from the panel, or open the remote log to observe device output.

Use one consuming reader per PTY; competing readers can split the byte stream.
Use log files for additional observers. Consumers should check the status file's connection state and heartbeat freshness.
Remote logs rotate; the panel keeps at most 200,000 characters per channel and is not a complete capture archive.
Under heavy load the panel may skip queued previews and show a notice; serial forwarding and remote logging use separate paths.
Clicking stop immediately disables new sends and cancels queued bytes that have not been written to the device.

### Temporary remote baud control

The saved default baud and read-only current baud are separate. Enable **Allow temporary remote switching** before starting if needed; old configurations remain disabled. This feature requires no flow control, while ordinary hardware/software flow-control mappings remain available. NAS tools use `python3 <runtime>/serialctl.py --status <channel-status.json> status`, `set-baud 921600`, or `restore`. Overrides never replace the saved default; reconnect opens at the default. No extra TCP listener is exposed.

Pause the producer and coordinate the board/bootloader protocol, then wait for a successful ACK before continuing. Switching drains accepted queues, waits for driver confirmation and a conservative transmission interval; this does not measure physical TX-line idleness. New sends pause while RX/logging continue. Timeouts, uncertain rollback and disconnection stop the channel without replay. A readable `status` returns exit 0 even offline: inspect `connected` and `fresh`. Set/restore return nonzero when offline, stale, busy or rejected. Stop attempts to restore the default, but offline state retains the last confirmed rate. PTY `stty` alone cannot change the actual Mac UART rate.

## CMSIS-DAP probe channels

1. Add a channel, choose the CMSIS-DAP type, and select the probe UID and SSH host.
2. Choose a remote loopback port, default `5555`; each probe on the same host needs a separate port.
3. Start the transport and copy its endpoint, for example `remote:127.0.0.1:5555`.
4. Configure the target device and flashing/debugging workflow in a compatible remote pyOCD client.

This forwards **CMSIS-DAP probe RPC**. It is neither CDC UART nor whole-device USB forwarding.
A DAPLink device's CDC serial interface and debug-probe interface require separate channel types.

Transport setup checks protocol hello and cached probe identity. It does not connect to, halt, reset, or flash the target MCU.
A connected transport is not proof that a particular chip can be flashed or debugged.
Target definitions, support packs, flash algorithms, and subsequent target operations belong to the downstream tools.

## Architecture and lifecycle

```text
Mac VS Code UI → channel manager
  ├─ pySerial → local UART ↔ SSH ↔ Linux PTY / logs / status
  └─ pyOCD probe server ↔ SSH reverse loopback tunnel ↔ remote pyOCD client
```

- The local serial helper is the sole owner of its physical UART.
- Probe listeners and SSH reverse forwarding bind only to loopback addresses.
- An application heartbeat timeout of 8 seconds terminates the channel.
- No automatic device opening, reconnection, queued-data replay, or unsolicited sends.
- Stopping cleans up resources owned by that channel; wait for the stopping state to finish.
- Settings are saved, running connections are not. Per-channel session tokens reject stale UI commands.

## Troubleshooting

- **No device:** check the USB connection, local Python path and dependencies, then refresh. Serial and probe discovery are separate.
- **Busy device:** close the other serial or probe owner before starting again.
- **SSH failure:** verify noninteractive SSH, remote Python, and runtime-directory permissions.
- **Probe port busy:** select another remote loopback port.
- **Transport works, target does not:** check the downstream target configuration, support pack, and wiring separately.

## Build from source

Node.js/npm and the Python dependencies above are required.

```sh
git clone https://github.com/MScorpioLee/vscode-serial-bridge.git
cd vscode-serial-bridge
npm test
~/.local/share/serialbridge/venv/bin/python3 -m unittest discover -s tests -p 'test_*.py'
npm run package
```

Protocol and simulated PTY tests do not establish real-target flashing compatibility.
When reporting issues, include versions and sanitized errors; remove USB UIDs, host addresses, and application data.

## License

**MIT License**; see the repository's `LICENSE`. Third-party dependencies retain their own licenses.

## J-Link / 0.3.0

J-Link channels use the pyOCD J-Link backend over the same authenticated SSH transport. Select a probe by its USB serial number. Default remote endpoint: `remote:127.0.0.1:19020`. This is a pyOCD RPC endpoint, not a native SEGGER IP endpoint, serial port, or GDB server. Remote programming/debugging requires a compatible pyOCD client and correct target support. The bridge verifies cached identity and unopened state without connecting the target.

Install `pylink-square` and the official SEGGER J-Link Software and Documentation Pack separately on the Mac. SEGGER components are not bundled; their own license terms apply. Local server flags explicitly include `serve_local_only=true` and `jlink.power=false`.

## Generic Cortex-M local programming and debugging (0.6.0)

Choose **Generic local Cortex-M** with a complete CMSIS-DAP/J-Link UID, SSH host and loopback port (default5566). The NAS sends immutable firmware, or an ELF and a batch of debug actions, to the Mac. SWD, GDB and the GDB server all run on the Mac; results return through the same SSH channel and CLI without exposing another debug port. Existing local-flash configurations remain compatible. Each NAS project selects an explicit pyOCD Cortex-M target, memory/protection ranges and identity comparisons with `--chip-config`, plus an optional official `--pack`. The existing HC32F002 C4/D4 PB/PZ preset remains compatible. This does not imply support for arbitrary architectures or every chip.

Generic use appends `--chip-config <profile.json> --project <project> --image <firmware.bin> --manifest <manifest.json> [--pack <device.pack>] [--elf <firmware.elf>] --check`. Choose `--program` explicitly to write, or `--debug --actions <actions.json>` to inspect. A nonempty `source_sha256` manifest remains mandatory. The runner checks live identity, memory maps and every erase sector, durably backs up all configured flash, and verifies the full expected image including all outside/protected bytes. Reports include `backup_regions` for discontiguous backup offsets. Packs are not installed automatically and targets are never force-unlocked. Generic mode ignores automatic user scripts and disables pack debug connection sequences. Chips requiring vendor sequences for attach need separate adaptation; the legacy F002 preset is unchanged. The [STM32F103C8 nonzero-flash example](examples/stm32f103c8/README.md) is a source-backed template, not a physical-board validation claim. C8 is not a built-in target in the current pyOCD environment: supply an official STM32F1 CMSIS-Pack containing the exact target. Material `--check` does not prove that the runtime target is installed.

The following commands describe the retained **F002 preset**:

The panel copies `python3 <client> --status <status>`. Append `--project <project> --device hc32f002c4pb --board pcb20261130 --profile sleep38k4_lpuart --check` for validation without opening the probe; replace `--check` with `--program` to write the chip explicitly. Expected inputs are a bin and source-SHA256 manifest under `output/1.2.0/pcb20261130/sleep38k4_lpuart/` plus `vendor/packs/HDSC.HC32F002.1.1.1.pack`. Optional `--image`, `--manifest` and `--pack` paths do not bypass validation.

For debugging, append `--project <project> --device hc32f002c4pb --board pcb20261130 --profile sleep38k4_lpuart --debug --actions <actions.json> --elf <firmware.elf>` to the same entry command. When omitted, the ELF defaults to the selected bin's basename with an `.elf` extension. `--check --elf <firmware.elf>` validates debug materials without hardware access. Batches support halt, bounded continue, step, next, hardware breakpoints, registers, backtraces, locals and restricted memory reads; arbitrary GDB or shell commands are not accepted. Before debugging, the runner backs up flash and requires the current chip image to match the supplied image/ELF. A mismatch is rejected: explicitly program first if a firmware change is intended. Each batch ends halted, with no automatic reset or resume.

The actions file is a JSON array with at most 32 entries, for example `[{"op":"halt"},{"op":"registers"},{"op":"backtrace","limit":16}]`. Continue accepts `wait_ms` from 1 to 5000 milliseconds. Memory reads are restricted to this target’s flash, RAM and ROM identity ranges; unknown fields, arbitrary peripheral access and raw GDB commands are rejected.

The runner checks artifact hashes and ROM identity, saves all18KiB of flash before programming, uses sector erase, reads back the complete programmed image, and compares the retained boot journal. Only success resets the target. The NAS also requires a complete, matching backup before returning success. Remote results are retained under the runtime directory's `flash-results/`; Mac jobs remain under `~/.local/share/serialbridge/flash-jobs/`. `--fetch <job-id>` only retrieves retained results, never repeats programming.

Stop, disconnect and deadline paths cancel the job with bounded process cleanup, retain backups and never retry programming automatically. A disconnected job can leave partial firmware and requires recovery judgment. A physical probe is exclusive across new-version windows, RPC, programming and debugging modes. Default job timeout is180s (10–600); default SWD is100kHz (10kHz–2MHz configurable, hardware dependent). Starting the service never programs or debugs a target automatically. Transport validation is not a physical programming, debugging or speed test.

For existing RPC clients, `helpers/pyocd_guard.py --patch-file <pyocd/utility/sockets.py> --backup-dir <private-backups>` explicitly backs up and patches only the known pyOCD0.46.1 read method. It fixes EOF loops and adds a20s read deadline without replay. Restart already loaded clients; arbitrary project environments are not modified automatically.

Local debug requires an independently installed Arm GDB at `~/.local/share/serialbridge/toolchain/bin/arm-none-eabi-gdb`, or a local `SERIALBRIDGE_GDB_PATH` environment override. The Mac service never accepts an executable path from the NAS. Use the official [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads) for the Mac architecture; GDB is not included in the VSIX.
