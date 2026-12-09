# Third-party runtime dependencies

Serial Bridge is licensed under MIT. Python dependencies are installed separately and are not bundled in the VSIX:

- pySerial 3.5 — BSD-3-Clause. [License](https://github.com/pyserial/pyserial/blob/v3.5/LICENSE.txt)
- pyOCD 0.46.1 — Apache-2.0. [License](https://github.com/pyocd/pyOCD/blob/v0.46.1/LICENSE)
- pyOCD's transitive dependencies retain their respective licenses; see the installed distributions and upstream projects.

The VSIX is built with Microsoft `vsce` (MIT); the build tool is not bundled in the extension. [License](https://github.com/microsoft/vscode-vsce/blob/main/LICENSE)

The extension communicates with OpenSSH and Python installations supplied by the host environment. It does not bundle firmware, vendor device packs, a flash algorithm or USB drivers.

J-Link support uses pylink-square (Apache-2.0, https://github.com/square/pylink) and an independently installed SEGGER J-Link library. SEGGER software is not bundled or relicensed by this project; use remains subject to SEGGER terms.

`helpers/pyocd_guard.py` includes a comparison template derived from pyOCD
`utility/sockets.py` (Copyright (c) 2006–2020, 2025 Arm Limited; Copyright (c) 2021
Chris Reed), under Apache-2.0. The bounded read replacement is marked in patched
copies; original bytes and ownership/mode metadata are retained before patching.

Local debugging uses an independently installed Arm GNU Toolchain GDB (GPLv3+).
The toolchain and its dependencies are not bundled in the extension or public source export.
Official downloads, license and source information: https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads .

The unified workbench bundles qrcode 1.5.4 (MIT) and its production dependencies with their upstream licenses. Experimental MQTT tests use mqtt (MIT) as a development dependency only; the MQTT module and dependency are excluded from the production VSIX. Tuya runtime code in tuya/ is part of this MIT-licensed project; no official IDE signing keys, login caches or user sessions are bundled.
