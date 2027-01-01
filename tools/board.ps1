# Optional RV32-in-x64 acceleration. Build both ends against the same
# machine module. The original CPU is retained inside the guest app.
param([Parameter(Mandatory)][string]$Source)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$src = (Resolve-Path -LiteralPath $Source).Path
$utf8 = [Text.UTF8Encoding]::new($false)

foreach ($name in 'rv32','board') {
    $dir = Join-Path $PWD "build\$name"
    $null = New-Item -Type Directory -Force -Path "$dir\src\machine"
    Copy-Item -LiteralPath "$src\lin.toml" -Destination $dir
    Copy-Item -Path "$src\src\machine\*.lin" -Destination "$dir\src\machine"
    Copy-Item -LiteralPath guest\rv32_wire.lin -Destination "$dir\src\machine"
}
Copy-Item -LiteralPath tools\board\main.lin -Destination build\board\src
Copy-Item -LiteralPath tools\board\slice.lin -Destination build\board\src\machine
Copy-Item -LiteralPath tools\board\reference.lin -Destination build\board\src\machine
Copy-Item -LiteralPath "$src\src\main.lin" -Destination build\rv32\src
$null = New-Item -Type Directory -Force -Path build\rv32\src\host
Copy-Item -Path "$src\src\host\*.lin" -Destination build\rv32\src\host
Copy-Item -LiteralPath guest\rv32.lin -Destination build\rv32\src\machine
function Set-BoardHook([string]$name, [string]$from, [string]$to) {
    $path = Join-Path $PWD "build\rv32\src\machine\$name.lin"
    $body = [IO.File]::ReadAllText($path)
    if (!$body.Contains($from)) { throw "RV32 source changed in $name.lin. Check the board interface." }
    [IO.File]::WriteAllText($path, $body.Replace($from, $to), $utf8)
}
Set-BoardHook 'cpu' 'pub fun Run(b: ^Board, budget: I64)' 'fun LocalRun(b: ^Board, budget: I64)'
Set-BoardHook 'board' 'alloc.TryAlloc[U8](RAM_BYTES + 32 * 8)' 'alloc.TryAlloc[U8](JOB_SIZE)'
