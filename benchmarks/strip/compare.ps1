#Requires -Version 7.4
param([ValidateRange(1,10)][int]$Rounds=3, [ValidateRange(5,60)][int]$Seconds=15)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/../..").Path
$revision='cd69aad3c697b6241ca3e2bcae12cf91f8bb2939'
$rune=Join-Path $root release/rune-source
$target=Join-Path $root release/strip-target
$manifest=Join-Path $PSScriptRoot Cargo.toml
New-Item -ItemType Directory -Force $target | Out-Null
if (!(Test-Path $rune)) {
    git clone --revision=$revision --depth 1 https://github.com/anomalyco/rune.git $rune
    if ($LASTEXITCODE) {throw 'Clonage de Rune impossible. Vérifier la prise en charge de git clone --revision.'}
    # Éviter la découverte des tests JavaScript de Rune par node --test.
    git -C $rune sparse-checkout set --no-cone '/*' '!*.test.mjs'
    if ($LASTEXITCODE) {throw 'Échec de la sélection des fichiers Rune.'}
}
if ((git -C $rune rev-parse HEAD) -ne $revision -or (git -C $rune status --porcelain)) {
    throw 'La copie locale de Rune diffère de la révision prévue.'
}
$rustupHome=$env:RUSTUP_HOME
try {
    $local=Join-Path $root release/benchmark-rustup
    if (Test-Path "$local/toolchains/1.99.1-x86_64-pc-windows-msvc") {$env:RUSTUP_HOME=$local}
    $buildLog=Join-Path $target build.log
    cargo +1.99.1 build --locked --release --manifest-path $manifest --target-dir $target -j 3 *> $buildLog
    if ($LASTEXITCODE) {throw "Compilation des bandeaux impossible. Voir $buildLog"}
} finally {
    $env:RUSTUP_HOME=$rustupHome
}
Add-Type -AssemblyName System.Windows.Forms
if (-not ('StripWindows' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class StripWindows {
    delegate bool Callback(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    public static int Displays(int processId) {
        var screens = new HashSet<IntPtr>();
        EnumWindows((hwnd, _) => {
            GetWindowThreadProcessId(hwnd, out uint id);
            if (id == processId && IsWindowVisible(hwnd)) {
                var screen = MonitorFromWindow(hwnd, 0);
                if (screen != IntPtr.Zero) screens.Add(screen);
            }
            return true;
        }, IntPtr.Zero);
        return screens.Count;
    }
}
'@
}
$expected=[Windows.Forms.Screen]::AllScreens.Count
if (!$expected) {throw 'Aucun écran actif.'}

for($round=1; $round -le $Rounds; $round++) {
    $order=if($round%2){'win32','rune'}else{'rune','win32'}
    foreach($engine in $order) {
        $exe=Join-Path $target "release/strip-$engine.exe"
        $log=Join-Path $target "$engine-$round.log"
        $process=Start-Process -FilePath $exe -RedirectStandardError $log -WindowStyle Hidden -PassThru
        try {
            Start-Sleep -Seconds 11
            $pattern=if($engine -eq 'rune'){'^surface .*CpuPainter \(Win32 layered, ULW_ALPHA\)'}else{'^surface GDI'}
            $count=@(Select-String -Path $log -Pattern $pattern).Count
            $visible=[StripWindows]::Displays($process.Id)
            if ($process.HasExited -or $count -ne $expected -or $visible -ne $expected) {
                throw "$engine a initialisé $count bandeau(x), visibles sur $visible des $expected écrans. Voir $log"
            }
            $stats=& "$root/scripts/measure-idle.ps1" -RootId $process.Id -Seconds $Seconds
            if($stats.ProcessChanges){throw "Arbre de processus instable pour $engine"}
            [pscustomobject]@{
                Round=$round; Engine=$engine; Screens=$count; Seconds=$stats.Seconds
                ResidentMiB=$stats.ResidentMiB; PrivateMiB=$stats.PrivateMiB
                PercentOneCore=$stats.PercentOneCore
            }
        } finally {
            if (!$process.HasExited){$process.Kill(); $process.WaitForExit()}
            $process.Dispose()
        }
    }
}
