param([Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$RootId)

# One process tree per sampler. The caller owns the browser and sends
# "measure" or "quit" over stdin. Keep stdout strictly JSON Lines.
$ErrorActionPreference = 'Stop'
$rootBirth = (Get-Process -Id $RootId).StartTime.ToFileTimeUtc()
$category = [System.Diagnostics.PerformanceCounterCategory]::new('Process')
$ticksPerMs = [System.Diagnostics.Stopwatch]::Frequency / 1000.0

# Resolve PerfProc counters before timing the first request. ReadCategory
# captures parentage, memory and CPU in a single snapshot, without CIM polling.
$initial = $category.ReadCategory()
foreach ($key in 'ID Process','Creating Process ID','Elapsed Time','Private Bytes','Working Set - Private','% Processor Time') {
    if (!$initial[$key]) { throw "Missing Windows Process counter: $key" }
}
$initial = $null

while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -eq 'quit') { break }
    if ($line -ne 'measure') { continue }
    $start = [System.Diagnostics.Stopwatch]::GetTimestamp()
    $snapshot = $category.ReadCategory()
    $end = [System.Diagnostics.Stopwatch]::GetTimestamp()
    $parents = $snapshot['Creating Process ID']
    # The raw Elapsed Time field is the process creation FILETIME.
    $births = $snapshot['Elapsed Time']
    $instances = @{}
    $children = @{}
    foreach ($item in $snapshot['ID Process'].Values) {
        $id = [int]$item.RawValue
        if ($id -le 0) { continue }
        $name = $item.InstanceName
        $instances[$id] = $name
        $parentId = [int]$parents[$name].RawValue
        if (!$children.ContainsKey($parentId)) {
            $children[$parentId] = [Collections.Generic.List[int]]::new()
        }
        $children[$parentId].Add($id)
    }

    $queue = [Collections.Generic.Queue[int]]::new()
    if ($instances.ContainsKey($RootId) -and $births[$instances[$RootId]].RawValue -eq $rootBirth) {
        $queue.Enqueue($RootId)
    }
    $rows = @(while ($queue.Count) {
        $id = $queue.Dequeue()
        $name = $instances[$id]
        # A PID reused after its former children started is not their parent.
        foreach ($childId in $children[$id]) {
            if ($births[$instances[$childId]].RawValue -ge $births[$name].RawValue) {
                $queue.Enqueue($childId)
            }
        }
        [PSCustomObject]@{
            pid = $id
            privateBytes = $snapshot['Private Bytes'][$name].RawValue
            ramBytes = $snapshot['Working Set - Private'][$name].RawValue
            # Raw CPU time is cumulative kernel + user time in 100 ns units.
            cpuMs = $snapshot['% Processor Time'][$name].RawValue / 10000.0
        }
    })
    $sample = @{rows = $rows; timeMs = ($start + $end) / (2 * $ticksPerMs)}
    [Console]::WriteLine((ConvertTo-Json -InputObject $sample -Depth 3 -Compress))
}
