# Build private application copies. The sibling LinOS tree and disks stay untouched.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$os = if ($env:LINOS_DIR) { $env:LINOS_DIR } else { '..\linos' }
$os = (Resolve-Path -LiteralPath $os).Path
$user = $os.Replace('\','/') + '/user/'
function Write-Source([string]$path,[string]$source) {
    [IO.File]::WriteAllText((Join-Path $PWD $path),$source,[Text.UTF8Encoding]::new($false))
}

foreach ($name in 'studio','browser') {
    $dir = "build\$name"
    $null = New-Item -ItemType Directory -Force -Path "$dir\src"
    Copy-Item -Path "$os\apps\$name\src\*.lin" -Destination "$dir\src"
    Copy-Item -LiteralPath "guest\$name.lin" -Destination "$dir\src\x64.lin"
    $project = [IO.File]::ReadAllText("$os\apps\$name\lin.toml")
    Write-Source "$dir\lin.toml" $project.Replace('../../user/',$user)
}

$path = 'build\studio\src\run.lin'
$run = [IO.File]::ReadAllText((Resolve-Path $path).Path)
if (!$run.Contains('match build.Output()')) { throw 'Studio build entry has changed.' }
Write-Source $path $run.Replace('match build.Output()','match BuildForBrowser(build,root,a.path,target)')

$path = 'build\browser\src\main.lin'
$main = [IO.File]::ReadAllText((Resolve-Path $path).Path)
if (!$main.Contains('DecodeImageBytes(iResp.body.AsSlice())')) { throw 'Browser image hook has changed.' }
Write-Source $path $main.Replace('DecodeImageBytes(', 'BrowserImage(').Replace("`tDecodeImageBytes", '')

$null = New-Item -ItemType Directory -Force -Path 'build\codec\src'
Copy-Item -LiteralPath tools\codec\main.lin -Destination build\codec\src\main.lin
Write-Source 'build\codec\lin.toml' @"
[package]
name = "x64codec"
version = "0.1.0"
entry = "src"
unsafe = true

[dependencies]
draw = { path = "${user}draw" }
"@
