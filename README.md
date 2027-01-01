# x64

**[在浏览器里启动 LinOS →](https://mogud.github.io/x64/)** · [运行原理](docs/architecture.md) · [本机实测](docs/architecture.md#本机实测) · [Lin 问题与复现](docs/lin-issues.md)

用 [Lin](https://github.com/linlang-dev/lin) 编写的 x86-64 模拟器。在浏览器里启动 [LinOS](https://github.com/mogud/linos)，编辑并运行 Lin 程序，打开终端或用 LinScope 跑一份真正的 RISC-V 固件。

[![Chrome 中的 LinOS 桌面。左侧的编辑器已运行 Hello, LinOS!，右侧的 LinScope 正在显示波形与频谱。](docs/assets/linos.png)](https://mogud.github.io/x64/)

## 在线体验

用桌面版 Chrome 或 Edge 打开 [在线演示](https://mogud.github.io/x64/)，点击桌面即可输入。启动时只加载模拟器和桌面镜像，编译器、浏览器和 LinScope 的资源按需下载。

- **按 F5 运行。** 默认打开 `/work/hello_self/src/main.lin`。改一下输出，或试试下面的代码。出错时可按 F8 跳到诊断位置。
- **点 LinScope。** 按 `1`、`2`、`3` 切换正弦波、方波和三角波。按 F9 暂停，按 Esc 退出。
- **按 F1 打开终端。** 试试 `help`、`pwd` 和 `cat /work/hello_self/src/main.lin`。顶栏的浏览器可离线打开镜像中的 [LinOS 主页](docs/assets/browser.png)。
- **按 Shift+Esc 释放键盘。** 浏览器拦截了组合键时，用页面下方的快捷键按钮。点右上角的运行状态可查看吞吐量、画面更新、磁盘状态和串口。

```lin
import core.math

fun Main() {
    Println("Hello, LinOS!")
    Println(math.AbsI64(-64))
}
```

用 Ctrl+S 保存文件，等本地磁盘显示「已保存」再关闭页面。修改按站点和基础镜像的 SHA-256 隔离，存放在浏览器的 IndexedDB。更换端口、浏览器或镜像后，原有文件不会自动迁移。同一镜像的第二个标签页使用临时会话，关闭后丢弃该页的修改。

## 从源码构建

已在 Windows、PowerShell 7、Lin `0.23.0-dev` 上验证。浏览器运行不需要 QEMU、WSL、Node 或服务器端编译。构建默认使用下面的同级仓库和本机字体。

| 输入 | 用途与配置 |
| --- | --- |
| `../lin` | 包含 `compiler`、`core`、`std`、`runtime` 的源码树。默认使用其中的 `.lin/bin/lin.exe`，可用 `LIN_SYSROOT`、`LIN_BIN` 指定匹配的源码和编译器。 |
| `../linos` | 已构建的 EFI、PAL、应用、桌面资源、`art.exe` 和 `mkfat32.exe`。可用 `LINOS_DIR` 指定。 |
| `../rv32`、`../scope` | LinOS 构建 `RV32.A` 与 `SCOPE.ELF` 时使用。若 x64 能找到 `RV32_DIR` 或同级 rv32 源码，还会生成嵌套执行加速模块。 |
| `../font/testdata/NotoSans-Regular.ttf` | 界面字体。`X64_UI_FONT`、`X64_BOLD_FONT` 可指定其他字体，粗体默认复用常规字体。 |
| Windows 字体目录 | 等宽和中文字体默认取 `CascadiaMono.ttf`、`NotoSansSC-VF.ttf`，可用 `X64_MONO_FONT`、`X64_CJK_FONT` 覆盖。 |

如果还没有 LinOS 的构建产物，先在 LinOS 根目录依次执行 `./tools/build.ps1 kernel`、`./tools/build.ps1 user`、`./tools/build.ps1 extras`。已有完整构建可跳过。x64 重新生成一块干净的 128 MiB FAT32 磁盘，不读取 LinOS 的个人磁盘或其中的 `/work`。

```powershell
# 在 x64 目录执行
./tools/build.ps1 all
./tools/build.ps1 test
./tools/build.ps1 serve
```

打开 [127.0.0.1:8640](http://127.0.0.1:8640/)。预览服务只监听本机，直接双击 HTML 无法加载 Worker 和磁盘。已有 `dist/` 时只需执行 `./tools/build.ps1 serve`。

也可用 `just build-all`、`just test` 和 `just serve` 执行相同任务。`test` 额外使用 Node.js，实测 26.1.0，无 npm 依赖。若 Node 不在 PATH，可设置 `X64_NODE`。用 `./tools/build.ps1 serve -Port 8641` 更换端口。

| 任务 | 生成或验证的内容 |
| --- | --- |
| `all` | 重建编译器、镜像、模拟器和页面。首次构建或切换 Lin 版本时使用。 |
| `build` | 只重编模拟器、控制面板并复制页面。 |
| `image` | 更新应用和基础镜像。已有的交叉编译器会复用。 |
| `compiler` | 重建浏览器编译器及其运行时。随后执行 `image` 更新页面资源。 |
| `test` | 运行 Lin 单元测试、镜像和编译器检查、RV32 对照以及 x86 解释器与 JIT 的逐字节启动对照。 |

默认构建使用 Lin 编译器内部接口，已验证的源码版本为 Lin `726a01d`、LinOS `711c5db`、rv32 `01f12e7`。同样显示 `0.23.0-dev` 的编译器产物可能有差异，详见 [X64-003](docs/lin-issues.md)。

## 执行模式

| 模式 | 行为 |
| --- | --- |
| [默认](https://mogud.github.io/x64/) | 将热点 x86 指令翻译成 Wasm。按需启用编译、PNG 解码和 RV32 加速。 |
| [关闭应用加速](https://mogud.github.io/x64/?assist=0) | 保留 x86 JIT，F5 调用 LinOS 磁盘里的 `/apps/lin.a`。PNG 和 RV32 也在客机内运行。`?compiler=guest` 是同一开关。 |
| [解释执行](https://mogud.github.io/x64/?jit=0) | 关闭 x86 JIT，可与 `assist=0` 组合。用于排查指令差异，启动明显更慢。 |

要比较原始应用二进制，可设置 `$env:X64_STOCK = '1'` 后执行 `./tools/build.ps1 all`。清除该环境变量再执行 `all` 恢复默认。两种镜像都使用原始 LinOS 内核。

## 范围

目前支持 LinOS 所需的单核 x86-64 长模式指令和设备。内存为 512 MiB，分辨率为 1280 × 800。没有网卡、多核、完整 PC 固件或通用系统镜像兼容性。CPU、JIT、设备、像素转换和应用加速均由 Lin 实现。页面保留了连接 DOM、Canvas、Worker、Wasm 和 IndexedDB 的 JavaScript 模块。

## GitHub Pages

[演示站](https://mogud.github.io/x64/) 从 [`gh-pages` 分支](https://github.com/mogud/x64/tree/gh-pages)的根目录发布。`main` 只维护源码和文档。更新 `main` 不会自动替换在线镜像。

在上面的构建环境中，将 [Cascadia Mono](https://github.com/google/fonts/blob/99c71a05dd6b9e1224bd42d3ecef52ad91f72f65/ofl/cascadiamono/CascadiaMono%5Bwght%5D.ttf) 保存为 `build/pages-fonts/CascadiaMono.ttf`，执行 `./tools/build.ps1 pages`。它会校验[许可声明](site/notices.txt)中所列字体的 SHA-256、创建干净的示例磁盘、替换来宾诊断中的宿主路径，并对发布镜像运行完整测试。`build/pages/` 是待发布的静态文件，和本地预览用的 `dist/` 分开。
