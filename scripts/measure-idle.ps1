param([ValidateRange(5,600)][int]$Seconds=30, [int]$RootId)
$ErrorActionPreference='Stop'
$root=if($RootId){Get-Process -Id $RootId}else{Get-Process ai-usage-monitor-tauri}
if(@($root).Count -ne 1){throw 'Une seule instance doit être en cours.'}
$previous=@{}
$cpu=0
$changes=0
$clock=[Diagnostics.Stopwatch]::StartNew()
$memory=for($i=0;$i -le $Seconds;$i++){
    $delay=1000*$i-$clock.ElapsedMilliseconds
    if($delay -gt 0){Start-Sleep -Milliseconds $delay}
    $all=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess,CreatingProcessID,WorkingSetPrivate,PrivateBytes,PercentProcessorTime
    if($root.HasExited){throw 'La fenêtre de test a quitté.'}
    $ids=@($root.Id)
    do {
        $children=@(foreach($p in $all){if($p.CreatingProcessID -in $ids -and $p.IDProcess -notin $ids){$p.IDProcess}})
        $ids+=$children
    } while($children.Count)
    $current=@{}
    $private=$resident=0L
    foreach($p in $all){
        if($p.IDProcess -notin $ids){continue}
        $private+=$p.PrivateBytes
        $resident+=$p.WorkingSetPrivate
        $key=[int]$p.IDProcess
        $current[$key]=[long]$p.PercentProcessorTime
        if($previous.ContainsKey($key)){$cpu+=[math]::Max(0L,($current[$key]-$previous[$key]))}
        elseif($i){$changes++}
    }
    if(!$current.ContainsKey($root.Id)){throw 'Compteurs du processus principal indisponibles.'}
    # L'initialisation des compteurs Windows peut prendre plusieurs secondes.
    if(!$i){$clock.Restart()}
    else {
        $changes+=@($previous.Keys | Where-Object { !$current.ContainsKey($_) }).Count
        [pscustomobject]@{Private=$private/1MB; Resident=$resident/1MB}
    }
    $previous=$current
}
$elapsed=$clock.Elapsed.TotalSeconds
[pscustomobject]@{
    Version=$root.ProductVersion
    ProcessCount=$ids.Count
    ProcessChanges=$changes
    Seconds=[math]::Round($elapsed,2)
    PrivateMiB=[math]::Round(($memory|Measure-Object Private -Average).Average,2)
    ResidentMiB=[math]::Round(($memory|Measure-Object Resident -Average).Average,2)
    PercentOneCore=[math]::Round(100*$cpu/1e7/$elapsed,3)
}
