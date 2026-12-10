# Serial Bridge


## 1.2.0 统一工作台

新增局域网TCP类型：以Mac可达的IP/DNS和目标端口为源，经SSH转发到远端127.0.0.1:端口；支持与串口/探针独立启停，不记录应用载荷，不自动重连。远端需要Linux、Python3和SSH反向转发。

修复内嵌页面阻止串口启用/日志绑定表单提交的问题，并精简重复标题、设备刷新和远端主机控件。

现在一个 VSIX 包含涂鸦二维码登录、家庭/设备/DP 调试、完整 UART/CMSIS-DAP/J-Link 管理和可调整的多通道日志。工作台支持并排或标签切换，继续沿用 `leslie.serial-bridge` 身份和原工作区绑定。

涂鸦登录可选 Mac 或直接 SSH 主机：远端模式的云请求与会话存储都在 NAS，Mac 只显示二维码/界面；NAS Codex 调用本机受限 CLI，无反向端口映射。需要 Node.js 18+（支持已有 VS Code Server/NVM runtime）和 Python 3。MQTT 未启用，DP 为约 3 秒云快照，无 HA 依赖。

完整说明：[使用说明](docs/使用说明.md)。旧独立涂鸦插件可在当前任务结束后禁用；原串口工作区绑定和日志路径保留。新工作区不自动导入其他工作区通道。

在 Mac 的 VS Code 中直接使用本机串口与探针，或把它们映射给 Linux SSH 主机。

研发版本 **1.2.0** · [English](README.en.md) · [源代码](https://github.com/MScorpioLee/vscode-serial-bridge)

0.2.2 修复频繁收发时停止映射可能卡住的问题：拥塞时仍处理停止指令，停止时取消尚未发送的数据，并正确回收已退出的辅助进程。日志预览合并刷新并限制积压，避免大量日志影响按钮响应。

## 1.2.0 新增

- 连接方式可选「本机直连」或「SSH 映射」；本机模式不建立 SSH。
- 串口多通道监视器支持单窗、左右双窗、上下双窗和四宫格，拖动分隔线并保存布局。
- 各窗独立选择通道、筛选、跟随和清空显示；侧栏与编辑页各自保留明确的发送目标。
- 共享只读日志 API 可供涂鸦联调插件订阅，观察者异常不停止物理串口。
- CMSIS-DAP / J-Link 保持独立探针类型；它们附带的 CDC/UART 使用串口类型。

## 能做什么

- 最多管理 8 个独立通道，分别选择设备、SSH 主机和远端端点。
- 串口支持自定义波特率、数据位、停止位、校验和流控。
- 远端生成 Linux PTY，支持二进制双向收发、轮转日志和连接状态文件。
- 面板提供文本/HEX 发送、换行设置、实时日志和 RX/TX 计数。
- CMSIS-DAP 通过 pyOCD 远程探针协议和 SSH 反向通道接入。
- 各通道独立启动、停止和计数；阻止重复占用同一设备或远端端点。

目前验证范围是 **Mac 本机 + Linux SSH 主机**。尚未验证 Windows 或 WSL，不承诺这些环境可用。

## 安装

需要本机 VS Code 1.95 或更新版本、Python 3，；使用 SSH 映射时还需要能通过密钥免交互登录的 SSH 主机。
Linux 端需要 Python 3；串口辅助程序仅使用 Python 标准库。

### 1. 准备本机独立环境

```sh
python3 -m venv ~/.local/share/serialbridge/venv
~/.local/share/serialbridge/venv/bin/python3 -m pip install "pyserial==3.5" "pyocd==0.46.1"
```

依赖安装在独立环境中，不需要向系统 Python 安装包。
只使用串口时不需要启动 pyOCD 服务；使用探针时需要本机 USB 探针可被 pyOCD 识别。

### 2. 安装 VSIX

发布的安装包放在 [GitHub Releases](https://github.com/MScorpioLee/vscode-serial-bridge/releases)。
开发期间也可以按照下文从源码打包。
在 VS Code 扩展面板菜单中选择 **Install from VSIX…**，或运行：

```sh
code --install-extension ./serial-bridge-1.2.0.vsix
```

此说明使用 VSIX 安装流程，不代表扩展已经上架 Marketplace。
扩展运行在 **Mac 本机的 UI 扩展宿主**，即使当前打开的是 Remote SSH 工作区。
不要只把它安装到 Linux 远端；USB 设备和本机 Python 必须由 Mac 访问。

### 3. 检查 SSH 和设置

在本机 SSH 配置中准备一个主机别名，例如 `ssh-target`，然后确认：

```sh
ssh -o BatchMode=yes ssh-target python3 --version
```

面板会读取本机 SSH 主机别名，选择要连接的主机。
在本机 VS Code 用户设置中配置：

```json
{
  "serialBridge.pythonPath": "~/.local/share/serialbridge/venv/bin/python3",
  "serialBridge.remoteDirectory": "~/.local/share/serialbridge"
}
```

`pythonPath` 是 Mac 的解释器路径；`remoteDirectory` 是 Linux 主机上的运行目录。
后者默认 `~/.local/share/serialbridge`，用于保存串口链接、日志和状态文件；`~` 指远端登录用户的主目录。
连接后以面板返回的完整路径为准，不要求创建 `/dev` 下的系统级别名。

## 使用串口

1. 打开 Serial Bridge 面板，新增或选择一个通道，将类型设为“串口映射”。
2. 选择本机 USB 串口、SSH 主机和默认波特率；展开高级选项设置其余 UART 参数。
3. 设置虚拟串口名，例如 `ttyBoard`，点击“绑定并启动”。
4. 复制面板中的远端端口路径，交给 Linux 端需要读写串口的程序。
5. 通过面板发送文本或 HEX；也可打开远端日志查看设备输出。

同一个 PTY 应由一个消费程序读取；多个程序同时读取可能分走数据。
需要多个观察者时使用日志文件。消费程序应检查状态文件中的连接状态和心跳时间。
日志有大小限制并轮转；面板仅缓存每通道最近 200,000 个字符，不适合作为完整采集存档。
高负载时面板会略过积压的预览并显示提示；这不改变串口转发和远端日志记录。
点击停止后立即禁止新发送，尚未写入设备的排队数据会被取消。

### 远端临时切换波特率

面板保存「默认波特率」，并单独显示只读「当前波特率」。需要时勾选「允许远端临时切换」再启动；旧配置默认关闭，仅无流控可启用，普通硬/软件流控映射仍可使用。NAS 工具调用 `python3 <运行目录>/serialctl.py --status <通道状态文件> status`、`set-baud 921600` 或 `restore`，临时值不覆盖默认值，重新连接从默认值开始。不新增 TCP 监听。

调用工具须暂停发送方、协调板端或 bootloader，等待成功 ACK 后再继续。切速先排空已接受队列、等待驱动确认及保守发送时间，不代表实测物理 TX 线空闲；切换期间阻止新发送，接收/日志继续。超时、不确定回滚或断线会停止通道，不自动重放。`status` 成功读取时退出 0，仍需看 `connected/fresh`；`set-baud/restore` 离线、忙、过期或失败时退出非零。停止时仅尽力恢复默认速率，离线记录最后确认值；仅 PTY `stty` 不会改变真实串口。

## 使用 CMSIS-DAP

1. 新增通道，选择“CMSIS-DAP 探针”，再选择探针 UID 和 SSH 主机。
2. 设置远端回环端口，默认 `5555`；同一主机的多个探针需要不同端口。
3. 点击“建立探针通道”，复制端点，例如 `remote:127.0.0.1:5555`。
4. 在远端使用兼容的 pyOCD 客户端，配置目标芯片、工具链及调试/烧录流程。

这是 **CMSIS-DAP 调试探针 RPC**，不是 CDC UART，也不是整台 USB 设备透传。
同一块 DAPLink 设备上的 CDC 串口与调试探针是不同接口，需要分别建立对应类型的通道。

“通道已连接”只表示传输及探针身份核对完成。建立通道仅执行协议 hello、读取缓存身份等检查；
不会连接目标芯片、暂停/复位 MCU 或烧录。目标型号、支持包、Flash 算法及操作由下游工具配置。
本项目不把探针通道验证当作具体芯片烧录或调试已通过。

## 架构与连接行为

```text
Mac VS Code UI → 通道管理器
  ├─ pySerial → 本机 UART ↔ SSH ↔ Linux PTY / 日志 / 状态
  └─ pyOCD 探针服务 ↔ SSH 反向回环通道 ↔ 远端 pyOCD 客户端
```

- 本机串口辅助程序是物理串口的唯一所有者。
- 探针服务和 SSH 转发仅绑定回环地址，不开放公共监听端口。
- 应用层心跳超过 8 秒失联即结束通道；断线后不重放旧数据。
- 打开面板、重载扩展或恢复设置不会自动打开设备，也不会自动重连或发送。
- 通道停止或辅助进程退出后会清理其拥有的资源；界面显示停止中时等待清理完成。
- 保存的是通道设置，不是运行中的连接；各通道消息使用身份令牌避免旧界面消息误发到新设备。

## 常见问题

- **设备列表为空**：检查 USB 连接、本机 Python 路径和依赖，再点击刷新。串口与探针分开枚举。
- **设备被占用**：关闭持有同一串口或探针接口的其他程序，再手动启动通道。
- **SSH 失败**：先确认上面的免交互 SSH 命令可运行，并检查远端 Python 和目录写入权限。
- **探针端口冲突**：为该 SSH 主机选择其他回环端口，再重新启动。
- **探针已连接但芯片不可用**：检查下游工具的目标配置、支持包和硬件接线；通道本身不验证这些条件。

## 从源码构建

需要 Node.js/npm，以及安装了上述 Python 依赖的解释器。

```sh
git clone https://github.com/MScorpioLee/vscode-serial-bridge.git
cd vscode-serial-bridge
npm test
~/.local/share/serialbridge/venv/bin/python3 -m unittest discover -s tests -p 'test_*.py'
npm run package
```

测试覆盖协议、配置、隔离和模拟 PTY；它们不等同于真实目标芯片的烧录验证。
报告问题时请提供系统版本、扩展版本和经脱敏的错误信息，移除 USB UID、主机地址及业务数据。

## 许可

本项目使用 **MIT License**，详见仓库的 `LICENSE`。第三方依赖遵循各自许可证。

## J-Link / 0.3.0

J-Link channels use the pyOCD J-Link backend over the same authenticated SSH transport. Select a probe by its USB serial number. Default remote endpoint: `remote:127.0.0.1:19020`. This is a pyOCD RPC endpoint, not a native SEGGER IP endpoint, serial port, or GDB server. Remote programming/debugging requires a compatible pyOCD client and correct target support. The bridge verifies cached identity and unopened state without connecting the target.

Install `pylink-square` and the official SEGGER J-Link Software and Documentation Pack separately on the Mac. SEGGER components are not bundled; their own license terms apply. Local server flags explicitly include `serve_local_only=true` and `jlink.power=false`.

## 本机通用 Cortex-M：烧录与调试（0.6.0）

新增通道选择“本机通用 Cortex-M”，选择 CMSIS-DAP/J-Link 的完整 UID、SSH 主机和远端回环端口（默认5566）。NAS 将固件或 ELF 与批量调试命令传到 Mac，SWD、GDB 和 GDB Server 均在 Mac 本机执行，备份、报告和结果返回 NAS。烧录与调试复用同一通道和 CLI，无需额外开放调试端口；已有本机烧录配置继续兼容。每个 NAS 项目通过 `--chip-config <JSON文件>` 选择 pyOCD Cortex-M target、内存/保护范围及身份检查，通过可选 `--pack` 指定官方设备包；F002 C4/D4 PB/PZ 保留原有预设。不是任意架构或所有芯片的兼容性承诺。

通用调用为 `python3 <client> --status <status> --chip-config <配置> --project <项目> --image <bin> --manifest <清单> [--pack <设备包>] [--elf <ELF>] --check`；明确写板改为 `--program`，调试改为 `--debug --actions <动作JSON>`。源码清单 `source_sha256` 仍必需且非空，ELF 必须匹配固件。配置有非空身份检查，烧录前核对实际 target 内存映射和擦除扇区，备份全部配置 Flash；完整读回比较镜像及所有外围/保护字节。`backup_regions` 给出多区域备份索引。设备包不自动安装、不自动解锁。通用模式忽略自动用户脚本并禁用设备包调试连接序列；依赖厂商序列才能 attach 的芯片需另行适配。旧 F002 预设保持原样。[STM32F103C8 的非零 Flash 示例](examples/stm32f103c8/README.md)是带官方资料依据的模板，未实板验收；C8 不是当前 pyOCD 的内建 target，必须另配含目标的官方 STM32F1 CMSIS-Pack。`--check` 只检查材料和边界，不证明 runtime target 已安装。

以下 `--device/--board/--profile` 命令属于保留的 **F002 预设**：

面板“复制调用命令”返回 `python3 <client> --status <status>`。追加 `--project <项目目录> --device hc32f002c4pb --board pcb20261130 --profile sleep38k4_lpuart --check` 仅校验；将 `--check` 改为 `--program` 才烧录。项目需包含 `output/1.2.0/pcb20261130/sleep38k4_lpuart/manifest.json`、其对应 bin 和 `vendor/packs/HDSC.HC32F002.1.1.1.pack`，清单需记录源码 SHA256。可显式指定 `--image`、`--manifest`、`--pack`，仍必须通过清单校验。

调试使用同一调用入口，追加 `--project <项目目录> --device hc32f002c4pb --board pcb20261130 --profile sleep38k4_lpuart --debug --actions <JSON文件> --elf <ELF路径>`。ELF 省略时默认取所选 bin 的同名 `.elf`；可先用 `--check --elf <ELF路径>` 离线检查调试材料。批量操作支持暂停、限时运行、单步、硬件断点、寄存器、调用栈、局部变量及受限内存读取。接口不接收任意 GDB/shell 命令。调试前备份并核对芯片现有程序与 image/ELF，不符则拒绝；需明确先烧录后再调试，不会自动刷写。每批次结束默认保持暂停，不自动复位或恢复运行。

动作 JSON 顶层为数组，最多 32 项，例如 `[{"op":"halt"},{"op":"registers"},{"op":"backtrace","limit":16}]`。`continue` 的 `wait_ms` 为 1–5000 毫秒；内存读取限定为当前芯片的 Flash、RAM 和 ROM 身份区。未知字段、任意外设读写或原始 GDB 命令均拒绝。

先核对源码和固件哈希、芯片 ROM 身份；写入前完整备份18KiB Flash，随后仅擦写程序所需扇区，完整读回程序并比较启动日志区。只有校验成功才复位；NAS确认备份完整且哈希一致后才退出0。结果存于远端运行目录的 `flash-results/<id>`，Mac保留 `~/.local/share/serialbridge/flash-jobs/<job-id>`。`--fetch <job-id>` 可只取回已有结果，不会重烧。

停止、SSH/USB断线或总时限到达会取消任务，保留已有备份，不自动重试。中断时芯片可能只有部分固件，需人工判断恢复；新版本不同窗口及 RPC/烧录/调试模式对同一探针互斥。`--timeout` 默认180秒（10–600），SWD默认100kHz（可配置10kHz–2MHz，实际取决于硬件）；本机模式改善网络往返开销，并不证明高频或实体烧录已通过。建立通道及 `--check` 都不打开目标，也不会自动开始调试。

旧 RPC 用户可显式运行 `helpers/pyocd_guard.py --patch-file <pyocd/utility/sockets.py> --backup-dir <私有备份目录>`，只接受已知 pyOCD 0.46.1 源码，备份后修复 EOF 卡死及增加20秒读期限。已加载该模块的旧客户端需重新启动；插件不会修改任意项目环境。

本机调试需另行安装匹配 Mac 架构的 [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)，GDB 不随 VSIX 分发。固定路径为 `~/.local/share/serialbridge/toolchain/bin/arm-none-eabi-gdb`，也支持 Mac 本机的 `SERIALBRIDGE_GDB_PATH` 环境变量；NAS 请求不能指定本地可执行程序。
