# Thin local build orchestration. The FAT builder and disk packer are Lin programs.
param(
    [ValidateSet('build','image','all','serve','test','compiler')]
    [string] $Task = 'all',
    [int] $Port = 8640
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$project = $PWD.Path
$osRoot = if ($env:LINOS_DIR) { $env:LINOS_DIR } else { '..\linos' }
$tree = if ($env:LIN_SYSROOT) { $env:LIN_SYSROOT } else { '..\lin' }
$lin = if ($env:LIN_BIN) { $env:LIN_BIN } elseif (Test-Path "$tree\.lin\bin\lin.exe") {
    (Resolve-Path -LiteralPath "$tree\.lin\bin\lin.exe").Path
} else { 'lin' }
if (Test-Path "$tree\core") { $env:LIN_SYSROOT = (Resolve-Path -LiteralPath $tree).Path }
$null = New-Item -Type Directory -Force -Path 'build\tools','build\image','dist'

function Invoke-Compiler {
    & $lin @args
    if ($LASTEXITCODE) { throw "Lin failed ($LASTEXITCODE) $args" }
}

function Compress-Asset([string]$inputPath, [string]$outputPath) {
    $src = [IO.File]::OpenRead((Resolve-Path -LiteralPath $inputPath).Path)
    try {
        $file = [IO.File]::Create((Join-Path $project $outputPath))
        try {
            $gzip = [IO.Compression.GZipStream]::new($file,[IO.Compression.CompressionLevel]::Optimal)
            try { $src.CopyTo($gzip) } finally { $gzip.Dispose() }
        } finally { $file.Dispose() }
    } finally { $src.Dispose() }
    $size = (Get-Item -LiteralPath $outputPath).Length
    Write-Host ("{0,-28} {1,7:N2} MiB" -f $outputPath, ($size/1MB))
}

function New-CrossCompiler {
    & tools/runtime.ps1
    Invoke-Compiler build build/rt -o build/tools/runtime.exe
    & build/tools/runtime.exe "$env:LIN_SYSROOT/runtime" build/image/native.bin
    if ($LASTEXITCODE) { throw 'Cannot generate custom runtime IR.' }
    & tools/cross.ps1
    Invoke-Compiler build --target wasm32-none build/cross -o build/image/cross.bin
}

function New-DesktopImage {
    $os = (Resolve-Path -LiteralPath $osRoot).Path
    $rv32 = if ($env:RV32_DIR) { $env:RV32_DIR } else { '..\rv32' }
    $board = $env:X64_STOCK -ne '1' -and (Test-Path -LiteralPath "$rv32\src\machine\cpu.lin")
    $apps = "$os\build\desktop\APPS"
    $boot = "$os\build\desktop\EFI\BOOT\BOOTX64.EFI"
    $art = "$os\build\art"
    $fonts = "$env:WINDIR\Fonts"
    $regular = if ($env:X64_UI_FONT) { $env:X64_UI_FONT } else { '..\font\testdata\NotoSans-Regular.ttf' }
    $bold = if ($env:X64_BOLD_FONT) { $env:X64_BOLD_FONT } else { $regular }
    $mono = if ($env:X64_MONO_FONT) { $env:X64_MONO_FONT } else { "$fonts\CascadiaMono.ttf" }
    $cjk = if ($env:X64_CJK_FONT) { $env:X64_CJK_FONT } else { "$fonts\NotoSansSC-VF.ttf" }
    $sys = if ($env:X64_GUEST_SYSROOT) { $env:X64_GUEST_SYSROOT } else { $tree }
    $sys = (Resolve-Path -LiteralPath $sys).Path
    $programs = @('hello.a','fault.a','fs_test.a','proc_test.a','thread_test.a','net_test.a',
                   'browser.a','fetch.a','studio.a','scope.elf','rv32.a','lin.a')
    foreach ($file in @($boot,"$apps\PAL.A",$regular,$bold,$mono,$cjk,"$art\labels.txt",
             "$os\build\tools\art.exe","$os\build\tools\mkfat32.exe") + @($programs | ForEach-Object { "$apps\$_" })) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing image input $file. See README.md." }
    }
    Invoke-Compiler build tools/pack -o build/tools/pack.exe
    if ($env:X64_STOCK -ne '1') {
        & tools/guest.ps1
        Invoke-Compiler build --target wasm32-none build/codec -o build/image/codec.bin
        Invoke-Compiler build --target x86_64-custom --static -P pal_fs=true -P pal_process=true -P pal_net=true build/browser -o build/browser.a
        Invoke-Compiler build --target x86_64-custom --static -P pal_fs=true -P pal_process=true build/studio -o build/studio.a
        if ($board) {
            & tools/board.ps1 -Source $rv32
            Invoke-Compiler build --target wasm32-none build/board -o build/image/board.bin
            Invoke-Compiler build --target x86_64-custom --static -P pal_fs=true -P pal_process=true build/rv32 -o build/rv32.a
        }
    }

    # No previous image argument, no mounts, no import from a user's /work.
    $stage = Join-Path $project ('build\staging-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -Type Directory -Path $stage
    try {
        foreach ($name in 'apps','fonts','work\hello_self\src','examples\hello_self\src') {
            $null = New-Item -Type Directory -Path "$stage\$name" -Force
        }
        & "$os\build\tools\art.exe" "$stage\fonts\ui.bin" $regular $bold $mono $cjk "$art\labels.txt"
        if ($LASTEXITCODE) { throw 'Font atlas failed' }
        if (!$env:X64_CJK_FONT -and $env:X64_STOCK -ne '1') {
            & build/tools/pack.exe labels "$stage\fonts\ui.bin"
            if ($LASTEXITCODE) { throw 'Cannot adjust label coverage' }
        }
        foreach ($name in 'day.rgb','night.rgb') {
            Copy-Item -LiteralPath "$art\$name" -Destination "$stage\fonts"
        }
        Copy-Item -LiteralPath $cjk -Destination "$stage\fonts\cjk.ttf"
        foreach ($name in $programs) {
            Copy-Item -LiteralPath "$apps\$name" -Destination "$stage\apps\$name"
        }
        if ($env:X64_STOCK -ne '1') {
            Copy-Item -LiteralPath build\browser.a -Destination "$stage\apps\browser.a"
            Copy-Item -LiteralPath build\studio.a -Destination "$stage\apps\studio.a"
        }
        if ($board) { Copy-Item -LiteralPath build\rv32.a -Destination "$stage\apps\rv32.a" }
        foreach ($part in 'core','std','runtime') {
            Get-ChildItem -LiteralPath "$sys\$part" -File -Recurse | Where-Object {
                ($_.Extension -eq '.lin' -or $_.Name -eq 'lin.toml') -and
                $_.Name -notlike '*_test.lin' -and $_.FullName.Substring($sys.Length) -notmatch '\\(\.git|\.lin|build)\\'
            } | ForEach-Object {
                $dest = Join-Path "$stage\sysroot" $_.FullName.Substring($sys.Length+1)
                $null = New-Item -Type Directory -Force -Path (Split-Path -Parent $dest)
                Copy-Item -LiteralPath $_.FullName -Destination $dest
            }
        }
        foreach ($dir in 'work','examples') {
            foreach ($path in 'lin.toml','src\main.lin') {
                Copy-Item -LiteralPath "$os\examples\hello_self\$path" -Destination "$stage\$dir\hello_self\$path"
            }
        }
        Copy-Item -LiteralPath "$os\examples\hello_self\src\main.lin" -Destination "$stage\work\hello_self.lin"
        Set-Content -LiteralPath "$stage\readme.txt" -Encoding Ascii -Value 'Welcome to LinOS on x64. Your projects live in /work. Press F1 for the terminal.'
        $null = New-Item -ItemType Directory -Path "$stage\site"
        foreach ($name in 'index.html','en.html','style.css','mark.svg') {
            Copy-Item -LiteralPath "$os\site\$name" -Destination "$stage\site"
        }
        Copy-Item -LiteralPath "$os\site\assets" -Destination "$stage\site" -Recurse
        & "$os\build\tools\mkfat32.exe" build/image/disk.img 128 $stage
        if ($LASTEXITCODE) { throw 'FAT32 build failed' }
        & build/tools/pack.exe build/image build/image/disk.img $boot "$apps\PAL.A" "$stage\apps\lin.a" "$stage\fonts\cjk.ttf" "$stage\apps\browser.a"
        if ($LASTEXITCODE) { throw 'Image packing failed' }
    } finally {
        $resolved = (Resolve-Path -LiteralPath $stage).Path
        if ($resolved -eq $stage -and (Split-Path -Parent $resolved) -eq (Join-Path $project 'build') -and
            (Split-Path -Leaf $resolved) -match '^staging-[0-9a-f]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }

    $assets = [ordered]@{}
    $parts = @('desktop','compiler','typeface','browser')
    if ($env:X64_STOCK -ne '1') { $parts += @('cross','native','codec') }
    if ($board) { $parts += 'board' }
    foreach ($name in $parts) {
        $src = "build/image/$name.bin"
        $dst = "dist/$name.bin.gz"
        Compress-Asset $src $dst
        $assets[$name] = [ordered]@{
            bytes = (Get-Item -LiteralPath $src).Length
            download = (Get-Item -LiteralPath $dst).Length
            sha256 = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    }
    $id = (Get-FileHash -LiteralPath build/image/disk.img -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest = [ordered]@{ disk = $id; assets = $assets }
    [IO.File]::WriteAllText((Join-Path $project 'dist/image.json'),($manifest | ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
}

if ($Task -eq 'compiler' -or ($Task -eq 'all' -and $env:X64_STOCK -ne '1')) { New-CrossCompiler }
if ($Task -in 'image','all') {
    if ($env:X64_STOCK -ne '1' -and (!(Test-Path build/image/cross.bin) -or !(Test-Path build/image/native.bin))) {
        New-CrossCompiler
    }
    New-DesktopImage
}
if ($Task -in 'build','all','test') {
    Invoke-Compiler build --target wasm32-none . -o build/x64.wasm
    Invoke-Compiler build --target wasm32-none -P browser=true . -o dist/x64.wasm
    Invoke-Compiler build --target wasm32-none panel -o dist/panel.wasm
    Copy-Item -Path site\* -Destination dist -Force
}

if ($Task -eq 'test') {
    Invoke-Compiler test .
    if (!(Test-Path dist/image.json)) { throw 'Run the all task once before the boot comparison.' }
    $node = if ($env:X64_NODE) { $env:X64_NODE } else { 'node' }
    $manifest = Get-Content -LiteralPath dist/image.json -Raw | ConvertFrom-Json
    if ($manifest.assets.board) {
        Invoke-Compiler build --target wasm32-none -P verify=true build/board -o build/board-reference.wasm
    }
    & $node tools/verify.mjs "$osRoot\build\desktop\APPS\SCOPE.ELF"
    if ($LASTEXITCODE) { throw 'Wasm verification failed' }
}

if ($Task -eq 'serve') {
    if (!(Test-Path dist/image.json) -or !(Test-Path dist/x64.wasm)) { throw 'Run the all task first.' }
    Invoke-Compiler build tools/serve -o build/tools/serve.exe
    & build/tools/serve.exe $Port
    if ($LASTEXITCODE) { throw "Cannot serve on port $Port" }
}
