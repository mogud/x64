# x64 开发中的 Lin 问题

这里仅记录可以与客体系统、设备模型和模拟器自身错误区分开的 Lin 工具链问题。每条记录提供版本、最小复现、实际与预期结果，以及临时规避方法。

## X64-001 · Windows 沙箱内空程序构建无诊断退出

2026-12-31，Windows x86_64，Lin `0.23.0-dev`。同级 Lin 树当时为 `3b011d2`，无法单从源码提交判断使用的二进制。与 LinOS 的 [LIN-006](https://github.com/mogud/linos/blob/711c5db/docs/lin-issues.md#lin-006--windows-compiler-exits-silently-with-0xc0000008) 同码，本次增加了进程环境对照。

从项目根目录，在 Codex 的 Windows 受限进程和普通 Windows 进程各执行一次。`LIN_BIN` 指向待测编译器，`LIN_SYSROOT` 指向同一棵 Lin 源码树。

```powershell
Get-FileHash $env:LIN_BIN
& $env:LIN_BIN check docs/repro/empty/empty.lin
& $env:LIN_BIN build --no-cache --target wasm32-none docs/repro/empty/empty.lin -o probe.wasm
$LASTEXITCODE
& $env:LIN_BIN build --no-cache docs/repro/empty/empty.lin -o probe.exe
$LASTEXITCODE
```

| 编译器 SHA-256 | 受限进程 | 普通进程 |
| --- | --- | --- |
| `85161035BBE4D258314BFD17B7C1F0BCDE608AB48C23B60C840F41812DD11005` | 空包 check 成功，Wasm 和 native 构建均退出 `-1073741816` | 相同空包两个构建均成功 |
| `210A88D1584B945DB60E8351FFEB06F377017C2961B1302BD3834DAAE8F43013` | 相同空包两个构建均成功 | 未测 |

最初空包仅含 [empty.lin](repro/empty/empty.lin) 的内容。用该单文件也复现了 Wasm 构建的失败与成功。失败进程的输出为空，异常码为 `0xC0000008`。最初在本地选用第二个编译器，后来切到 X64-003 中的 `05009ACC…`，未改动 Lin。建议在出现问题的进程环境抓取 first-chance exception 栈，重点比对句柄的初始化与释放。目前无法认定是某次编译器源码改动直接引起。

### X64-001 补充对照

同机的 `tools/serve` 和 `tools/cross/runtime.lin` 也有环境差异。用 `210A88D1…` 编译的预览服务器在受限进程中打印监听地址后以 `0xC0000008` 退出，普通进程能提供 HTTP 200。运行时导出工具在受限进程中也报同样的退出码，普通进程成功写出 1,902,677 字节。用 `05009ACC…` 重编运行时导出工具后受限进程也成功了。沙箱另有限制本地套接字的行为，以上记录不足以断言所有退出都有相同根因。

## X64-002 · Wasm 堆上限触发时只返回 unreachable

2026-12-31，Lin `0.23.0-dev`，`wasm32-none`。分配来宾内存时在 `__lin_wasm_alloc` 得到 `RuntimeError: unreachable`，没有尺寸或堆上限提示。最小程序见 [heap.lin](repro/heap.lin)。

```powershell
lin build --target wasm32-none docs/repro/heap.lin -o heap.wasm
node -e "const x=new WebAssembly.Instance(new WebAssembly.Module(require('fs').readFileSync('heap.wasm'))).exports; x.probe()"
```

已在 Node 实测。`compiler/backend/wasm/wasm_rt.lin` 对 endPtr 做 `268435456` 的显式上限检查，包含静态区和运行时已使用的地址。它是主动的内存保护。建议提供可查询上限和可恢复的分配失败信息。x64 由宿主显式预留一段界限明确的来宾存储，低 256 MiB 保留给 Lin，不修改编译器。

## X64-003 · 相同的 Wasm 跨目标编译器源码，旧构建产物执行空 Main 时越界

2026-12-31 UTC，Windows x86_64，Node 26.1.0，Lin 均报告 `0.23.0-dev`。开发期间相邻 Lin 工作树更新到 `726a01d`。以下对照直接复用同一份 `build/cross` 源、同一份自定义运行时 IR，并禁用缓存。

| 用来生成 Wasm 的 lin.exe SHA-256 | 执行 `fun Main() {}` |
| --- | --- |
| `210A88D1584B945DB60E8351FFEB06F377017C2961B1302BD3834DAAE8F43013` | 第一次调用 `compile` 抛出 `RuntimeError: memory access out of bounds` |
| `05009ACCF1EE0A97E09366EEB2E0235E44BC1152623F95B53AF4B493763F2879` | 加入模块解析后复测成功，得到 376,854 字节、开头为 `!<arch>` 的 x86_64-custom 静态库 |

可按下面的方式在项目根目录复现。`OLD_LIN` 和 `NEW_LIN` 指向表中工具。先用新版生成一次用于对照的源和运行时。开发机上原有两份编译器保留在忽略目录 `build/tools/lin.exe` 和 `build/tools/lin-current.exe`。

```powershell
$env:LIN_BIN = $env:NEW_LIN
./tools/build.ps1 compiler
& $env:OLD_LIN build --no-cache --target wasm32-none build/cross -o build/v-old.wasm
& $env:NEW_LIN build --no-cache --target wasm32-none build/cross -o build/v-new.wasm
@'
const fs = require("node:fs")
for (const name of ["old", "new"]) {
  const wasm = new WebAssembly.Module(fs.readFileSync("build/v-" + name + ".wasm"))
  const c = new WebAssembly.Instance(wasm, {}).exports
  function put(b) {
    const n = BigInt(b.length), p = c.input(n)
    new Uint8Array(c.memory.buffer, Number(p), b.length).set(b)
    return [p, n]
  }
  try {
    const rc = c.compile(...put(Buffer.from("fun Main() {}")), ...put(fs.readFileSync("build/image/native.bin")))
    console.log(name, rc, c.size())
  } catch (e) { console.log(name, e.stack) }
}
'@ | node -
```

最初没有模块解析功能时，旧版失败在 `wasm-function[1855]:0x6ff3e7`，新版生成 376,846 字节的静态库。加入 `core`、`std` 模块解析后再次对照，旧版在 `wasm-function[2020]:0x759afe` 越界，线性内存仍为 16 MiB。新版返回 `0n`。偏移与库大小随生成源码变化。旧版另一次对照在预先扩大 128 MiB 后仍然越界。初步缩小到合法源码通过词法语法分析之后，错误输入 `#` 能正常返回 LEX012。在同样的生成器里换新版工具即可通过，Chrome 实机也已运行生成物。尚未二分到具体提交，无法据此判定是宿主编译器错编还是 Wasm 生成错误。这是旧工具链的回归样本，当前版本未再复现。
