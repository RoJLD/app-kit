<#
.SYNOPSIS
  {name}'s installer, from the hub's app kit: a plan by default, -Apply to do it. Safe to run again.

.DESCRIPTION
  Each step says what it does, whether it is already done, and how to do it. The kit's steps prepare the data
  bucket Claude reads and writes (kit.json "bucket", out of git); add the app's own steps to $steps.

.PARAMETER Apply
  Run the steps that are not done. Without it, only the plan is printed.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Apply
#>
param([switch]$Apply)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$kit = Get-Content -LiteralPath (Join-Path $root 'kit.json') -Raw | ConvertFrom-Json
$bucket = Join-Path $root $kit.bucket

$steps = @(
    @{ name = 'bucket'; what = "the data bucket $($kit.bucket): inbox, outbox, done"
       done = { @('inbox', 'outbox', 'done') | ForEach-Object { Test-Path -LiteralPath (Join-Path $bucket $_) } | Where-Object { -not $_ } | Measure-Object | ForEach-Object { $_.Count -eq 0 } }
       run = { foreach ($d in 'inbox', 'outbox', 'done') { New-Item -ItemType Directory -Force -Path (Join-Path $bucket $d) | Out-Null } } },
    @{ name = 'gitignore'; what = 'data/ kept out of git (personal data, the bucket)'
       done = { (Test-Path -LiteralPath (Join-Path $root '.gitignore')) -and (Select-String -LiteralPath (Join-Path $root '.gitignore') -Pattern '^data/\s*$' -Quiet) }
       run = { Add-Content -LiteralPath (Join-Path $root '.gitignore') -Value "`n# the hub kit's data bucket and personal data stay out of git`ndata/" } }
    # The app's own steps go here (dependencies, a build, a shortcut), each with name, what, done and run.
)

$todo = 0
foreach ($s in $steps) {
    $isDone = [bool](& $s.done)
    Write-Output ("[{0}] {1,-10} {2}" -f $(if ($isDone) { 'done' } else { 'todo' }), $s.name, $s.what)
    if (-not $isDone) {
        $todo++
        if ($Apply) { & $s.run; Write-Output "       -> done" }
    }
}
if (-not $Apply -and $todo -gt 0) { Write-Output "$todo step(s) to do: run .\install.ps1 -Apply" }
