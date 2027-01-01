# Stage the local Lin compiler in the ignored build tree. Only the
# in-memory, single-thread x86-64 ELF archive path is used by the browser.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$sys = if ($env:LIN_SYSROOT) { $env:LIN_SYSROOT } else { '..\lin' }
$src = (Resolve-Path -LiteralPath "$sys\compiler").Path
$target = (Join-Path $PWD.Path 'build\cross')
$utf8 = [Text.UTF8Encoding]::new($false)
function Extract-Source([string]$body, [string]$start, [string]$stop) {
    $a = if ($start) { $body.IndexOf($start,[StringComparison]::Ordinal) } else { 0 }
    $b = if ($stop -and $a -ge 0) { $body.IndexOf($stop,$a,[StringComparison]::Ordinal) } else { $body.Length }
    if ($a -lt 0 -or $b -le $a) { throw "Cannot find compiler source range $start .. $stop" }
    $body.Substring($a,$b-$a)
}
function Write-CrossFile([string]$name, [string]$body) {
    $dest = Join-Path $target $name
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest)
    [IO.File]::WriteAllText($dest,$body,$utf8)
}
foreach ($part in 'diag','target','syntax','sem','ir','tools\host','tools\fmt','manifest','dwarf','backend\natcore','backend\natcore\fsio','backend\x64','backend\linker') {
    foreach ($f in Get-ChildItem -LiteralPath "$src\$part" -File -Filter '*.lin') {
        $file = "$part\$($f.Name)"
        if ($f.Name -like '*_test.lin' -or $f.Name -in @('x64_lmod.lin','x64_obj_cache.lin','pdb.lin',
              'linker_pe64.lin','lmod_ir.lin','obj_cache.lin')) { continue }
        $body = [IO.File]::ReadAllText($f.FullName).Replace([string][char]13,'')
        if ($part -in 'backend\x64','backend\linker' -or $f.Name -in 'liveness.lin','cfg_liveness.lin','natcore_shared.lin') {
            $body = $body.Replace('@file:When(BuildTarget.HAS_THREADS)','')
        }
        switch ($f.Name) {
            'natcore_shared.lin' {
                $body = "import diag\nimport dwarf\nimport ir\nimport target\nimport syntax\n".Replace('\n',[string][char]10) +
                    (Extract-Source $body 'pub const IMAGE_BASE' '@Extern("lin_list_append_bytes")') +
                    "pub fun NatListAppendBytes(dst: List[U8], src: *U8, n: I64) { unsafe { var i=0; for i<n { dst.Push(src[i]); i+=1 } } }" +
                    (Extract-Source $body 'pub fun NatListAppendBytes(' 'pub fun ResolveRuntimeRootDir(').Substring('pub fun NatListAppendBytes(dst: List[U8], src: *U8, n: I64)'.Length) +
                    (Extract-Source $body 'pub struct NatLinkInput' '')
            }
            'linker_elf64.lin' {
                $body = "import backend.natcore" + [char]10 + (Extract-Source $body 'enum Elf64Arch' 'fun Elf64ExeImageBase') +
                       (Extract-Source $body 'pub fun ReadU32LE(' '')
            }
            'lmod_obj.lin' { $body = Extract-Source $body 'pub const RELOC_SEC_TEXT' 'pub struct NatLmodExternMeta' }
            'bare_utils.lin' { $body = "import ir" + [char]10 + (Extract-Source $body 'pub struct NatSoftFloatCastPlan' '') }
            'linker_macho64.lin' { $body = "import backend.natcore" + [char]10 + (Extract-Source $body 'pub fun EmitBE32(' 'pub fun EmitFixedStr16(') }
            'linker_static.lin' { $body = Extract-Source $body '' 'pub fun LinkELF64Arm64StaticLib(' }
            'x64_rt_stubs.lin' { $body = (Extract-Source $body '' 'fun EmitHotBaselineTables(').Replace('import hot','') + '}' }
            'x64_regalloc.lin' { $body = $body.Replace('import std.fs','') }
            'x64_driver.lin' {
                $body = "import ir\nimport target\nimport backend.natcore\n".Replace('\n',[string][char]10) +
                    (Extract-Source $body 'def NatLinker {' 'var emitNs: I64') +
                    'for fn in prog.funcs {
                        if self.hasReach && !self.reachFuncs.Has(fn.name) { continue }
                        self.EmitIrFunc(fn,prog)
                    }
                }
                ' + (Extract-Source $body 'fun EmitStackMapTables(' '/// Compiles Lin AST')
            }
        }
        Write-CrossFile $file $body
    }
}
Copy-Item -LiteralPath "$src\lin.toml" -Destination "$target\lin.toml"
Copy-Item -LiteralPath tools\cross\archive.lin -Destination "$target\backend\x64\archive.lin"
Copy-Item -LiteralPath tools\cross\main.lin -Destination "$target\main.lin"

Copy-Item -LiteralPath "$src\tools\gen.lin" -Destination "$target\tools\gen.lin"
Copy-Item -LiteralPath tools\cross\modules.lin -Destination "$target\modules.lin"
$lib = if ($env:X64_GUEST_SYSROOT) { $env:X64_GUEST_SYSROOT } else { $sys }
$lib = (Resolve-Path -LiteralPath $lib).Path
foreach ($pkg in 'core','std') {
    Get-ChildItem -LiteralPath "$lib\$pkg" -Directory | Where-Object { !$_.Name.StartsWith('.') -and $_.Name -ne 'prelude' } | ForEach-Object {
        $folder = "$target\sources\$pkg\$($_.Name)"
        $null = New-Item -ItemType Directory -Path $folder -Force
        Get-ChildItem -LiteralPath $_.FullName -File -Filter '*.lin' | Where-Object { $_.Name -notlike '*_test.lin' } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination $folder
        }
    }
}
