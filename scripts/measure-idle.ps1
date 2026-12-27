param([ValidateRange(5,600)][int]$Seconds=30)
$ErrorActionPreference='Stop'
$root=Get-Process ai-usage-monitor-tauri
if(@($root).Count -ne 1){throw 'Une seule instance doit être en cours.'}
$all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId
$ids=@($root.Id)
do {
    $children=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids})
    $ids+=@($children|ForEach-Object {$_.ProcessId})
} while ($children.Count)
$processes=Get-Process -Id $ids
$cpu=($processes|Measure-Object -Property CPU -Sum).Sum
$clock=[Diagnostics.Stopwatch]::StartNew()
$memory=for($i=0;$i -lt $Seconds;$i++){
    Start-Sleep -Seconds 1
    foreach($p in $processes){$p.Refresh();if($p.HasExited){throw "Échantillon interrompu par la fermeture d’un processus."}}
    ($processes|Measure-Object -Property PrivateMemorySize64 -Sum).Sum / 1MB
}
$elapsed=$clock.Elapsed.TotalSeconds
[pscustomobject]@{
    Version=$root.ProductVersion
    ProcessCount=$ids.Count
    Seconds=[math]::Round($elapsed,2)
    PrivateMiB=[math]::Round(($memory|Measure-Object -Average).Average,1)
    PercentOneCore=[math]::Round(100*(($processes|Measure-Object CPU -Sum).Sum-$cpu)/$elapsed,3)
} | Format-List
