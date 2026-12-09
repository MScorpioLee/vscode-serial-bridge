# STM32F103C8 通用配置模板

这是非零 Flash 基址的配置示例，未连接或烧录 STM32 实板。它展示通用 Cortex-M 接口，不能据此宣称任意 STM32、兼容芯片或其他架构已验证。

`chip-profile.json` 采用 STM32F103C8 的 64 KiB Flash（`0x08000000` 起）、20 KiB SRAM（`0x20000000` 起）。容量和地址依据 ST [DS5319 数据手册](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf)，见器件特性及 Memory mapping 章节。官方设备包可从 [Arm Keil 的 STM32F103C8 页面](https://www.keil.arm.com/devices/stmicroelectronics-stm32f103c8/features/) 查到；本机 pyOCD 0.46.1 的 STM32F1 内建 target 只有 `stm32f103rc`，没有此模板使用的 `stm32f103c8`，因此本模板**必须另配**含 C8 的官方 STM32F1 CMSIS-Pack，并确认其中实际 target 名称与 JSON 完全一致。自行取得所需 pack 并固定到项目，不会自动安装。

两个身份读操作依据 ST [RM0008](https://www.st.com/resource/en/reference_manual/rm0008-stm32f103xx-advanced-armbased-32bit-mcus-stmicroelectronics.pdf)：Device electronic signature / Flash size register 位于 `0x1FFFF7E0`，16 位值以 KiB 计，此模板要求 64；Debug support / DBGMCU_IDCODE 位于 `0xE0042000`，低 12 位 `0x410` 对应 medium-density 器件。这个 family ID 不能单独确认封装、全部外设或芯片真伪；需要核对实物料号、所用 pack 与实际内存映射。身份读地址不会变成任意调试内存读取窗口。通用模式忽略自动用户脚本并禁用设备包中的调试连接序列；如果所选 target 必须依赖厂商序列才能 attach，本模式会保持不支持，不能通过放开备份前复位/写 Flash 来绕过。

最后 1 KiB（`0x0800FC00..0x0800FFFF`）被此示例保留。这是项目策略，不是 ST 强制的日志布局。固件及链接脚本需保留这一区域；程序镜像不可超出前 63 KiB。其他项目应先确定自己的启动程序、校准数据、日志与保护范围，再编辑配置。实际擦除扇区也必须完整落在备份与可编程范围内，不能跨入保护区。

`manifest.template.json` 是故意不能通过校验的占位模板。复制为项目构建清单后，将占位哈希和 `bytes` 替换为本次构建的真实 SHA256 与字节数。`files.bin` 始终必需；使用 ELF 检查或调试时，`files.elf` 也必需且必须对应同一 bin。`source_sha256` 不得为空：列出项目内相对路径及当前源码哈希，至少覆盖构建所用源码和链接脚本。NAS 会核对这些文件；路径不可越出 `--project`，不用历史清单替代当前构建。若只烧录而不传 ELF，可删除 `files.elf`。

在 NAS 项目准备好配置、真实产物、清单及官方设备包后，先使用面板复制的入口检查：

```sh
python3 '<面板生成的flash.py路径>' --status '<面板生成的状态路径>' \
  --chip-config '<项目绝对路径>/chip-profile.json' --project '<项目绝对路径>' \
  --image '<当前bin路径>' --manifest '<当前manifest.json路径>' \
  --pack '<官方STM32F1xx_DFP.pack路径>' --elf '<匹配的ELF路径>' --check
```

`--check` 只核对材料与配置边界，不打开目标，也不证明 pack target 已在运行环境可用或实板已经验证。只有明确需要写板时才改为 `--program`；调试使用 `--debug --actions '<动作JSON路径>'`，并提供匹配 ELF。若当前芯片程序不匹配，调试会拒绝，不自动刷写。`--device` 可省略；如填写，必须与配置中的 `target` 完全一致。pyOCD 或该 pack 不支持所选 target 时会报错，不能用放宽身份检查来绕过。

备份覆盖配置中的全部 Flash，并附带 `backup_regions` 的地址、长度及文件偏移索引。成功前会比较全部配置 Flash；只允许镜像字节发生预期变化，保护区和其余字节都必须保持。配置的备份区域不能遗漏需要保留的数据。完整接口与动作限制见 [项目调用说明](../../README.md)。
