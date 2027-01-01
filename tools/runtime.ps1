$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$sys = if ($env:LIN_SYSROOT) { $env:LIN_SYSROOT } else { '..\lin' }
$src = (Resolve-Path -LiteralPath "$sys\compiler").Path
$root = Join-Path $PWD.Path 'build\rt'
$null = New-Item -ItemType Directory -Force -Path $root
Get-ChildItem -LiteralPath $src -Recurse -File -Filter '*.lin' | Where-Object {
    $_.DirectoryName -ne $src -and $_.Name -notlike '*_test.lin' -and
    $_.FullName.Substring($src.Length) -notmatch '\\(\.lin|build|testdata|e2e)\\'
} | ForEach-Object {
    $dst = Join-Path $root $_.FullName.Substring($src.Length+1)
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force
    Copy-Item -LiteralPath $_.FullName -Destination $dst
}
Copy-Item -LiteralPath "$src\lin.toml" -Destination $root
Copy-Item -LiteralPath tools\cross\runtime.lin -Destination "$root\main.lin"
