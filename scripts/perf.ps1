# Measures CPU and memory of Yuki including its WebView2 child processes.
# Usage: powershell -File scripts\perf.ps1 [-Seconds 30] [-Label "idle 3D"]
param([int]$Seconds = 30, [string]$Label = "sample", [switch]$Detail)

function Get-Tree([int]$rootId) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
  $ids = @($rootId); $frontier = @($rootId)
  while ($frontier.Count) {
    $next = @($all | Where-Object { $frontier -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId })
    $ids += $next; $frontier = $next
  }
  $ids | Select-Object -Unique
}

$root = Get-Process yuki -ErrorAction Stop | Sort-Object StartTime | Select-Object -First 1
$ids = Get-Tree $root.Id
$procs = $ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }
$before = @{}; foreach ($p in $procs) { $before[$p.Id] = $p.TotalProcessorTime.TotalMilliseconds }
$t0 = Get-Date
Start-Sleep -Seconds $Seconds
$procs = $ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }
# only processes alive for the whole window count (a restarted renderer would otherwise skew the sum)
$procs = @($procs | Where-Object { $before.ContainsKey($_.Id) })
$cpu0 = ($procs | ForEach-Object { $before[$_.Id] } | Measure-Object -Sum).Sum
$cpu1 = ($procs | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds } | Measure-Object -Sum).Sum
$elapsed = ((Get-Date) - $t0).TotalMilliseconds
$cores = [Environment]::ProcessorCount
$cpuPct = 100 * ($cpu1 - $cpu0) / ($elapsed * $cores)
$ws = ($procs | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB
$priv = ($procs | Measure-Object -Property PrivateMemorySize64 -Sum).Sum / 1MB
$names = ($procs | Group-Object ProcessName | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ", "
if ($Detail) { foreach ($p in $procs) { "   {0,-16} pid {1,6}: {2,6:N2}% of one core" -f $p.ProcessName, $p.Id, (100 * ($p.TotalProcessorTime.TotalMilliseconds - $before[$p.Id]) / ((Get-Date) - $t0).TotalMilliseconds) } }
"{0,-28} CPU {1,5:N2}% of machine ({2:N2}% of one core) | working set {3,6:N0} MB | private {4,6:N0} MB | {5}" -f $Label, $cpuPct, ($cpuPct * $cores), $ws, $priv, $names
