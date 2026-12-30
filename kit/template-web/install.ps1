<#
.SYNOPSIS
  {name}'s installer, from the hub's app kit (web template): a plan by default, -Apply to do it. Safe to run again.

.DESCRIPTION
  Each step says what it does, whether it is already done, and how to do it. The kit's steps prepare the data
  bucket Claude reads and writes (kit.json "bucket", out of git), check Node.js and pnpm, the kit's shared web code
  in vendor\hub-web-kit, install the dependencies at the lockfile, draw the PWA icons in web\icons from
  web\manifest.webmanifest once (tools\make-icons.mjs; pnpm icons draws them again), and make the Web Push keys once
  (src\node\push-keys.ts: the public key into push.json, the private one into the brain's secrets store,
  <BRAIN_HOME>\secrets\<push.json secret>, never printed); add the app's own steps to $steps.

  -Alone installs it for a computer without the hub: pnpm is installed when it is missing, and Windows gets an icon on
  the desktop and a folder in the Start menu (open, update, stop: tools\app.mjs). Its notifications stay off: their
  private key is on the computer that made it. tools\app.mjs link joins it to a hub later, its data where it is.

.PARAMETER Apply
  Run the steps that are not done. Without it, only the plan is printed.

.PARAMETER Alone
  For a computer without the hub: see above.

.PARAMETER Place
  With -Alone, where the app lives (tools\app.mjs place): here, network (this computer, reached from your private
  network), cloudflare or server. -At is its https address, -Name yours, for your account the first time.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Apply
  .\install.ps1 -Alone -Apply
  .\install.ps1 -Alone -Place cloudflare -At https://app.example.org -Name Alice -Apply
#>
param([switch]$Apply, [switch]$Alone, [ValidateSet('here', 'network', 'cloudflare', 'server')][string]$Place = 'here', [string]$At, [string]$Name)
$ErrorActionPreference = 'Stop'
if ($Place -ne 'here' -and -not $Alone) { throw '-Place goes with -Alone: the hub opens its own apps here' }
if ($Place -ne 'here' -and -not $At) { throw "-Place $Place needs its address: -At https://<a name of its own>" }
$root = $PSScriptRoot
if ($Alone -and -not (Test-Path -LiteralPath (Join-Path $root 'tools\app.mjs'))) { throw 'no page to open here (a service): run .\install.ps1 -Apply, without -Alone' }
$kit = Get-Content -LiteralPath (Join-Path $root 'kit.json') -Raw | ConvertFrom-Json
$bucket = Join-Path $root $kit.bucket
$lock = Join-Path $root 'pnpm-lock.yaml'
$stamp = Join-Path $root 'node_modules\.hub-lock.sha256'
$webIgnore = @('node_modules/', 'dist/', '.wrangler/', 'reports/', 'coverage/', '.dev.vars')
function Get-WebIgnoreMissing([string]$file) {
    # The web lines the .gitignore lacks (an exact line, its spaces trimmed).
    $have = if (Test-Path -LiteralPath $file) { @(Get-Content -LiteralPath $file | ForEach-Object { $_.Trim() }) } else { @() }
    return @($webIgnore | Where-Object { $_ -notin $have })
}
function Test-KitInstalled {
    # pnpm lays the kit (vendor\hub-web-kit, a file: dependency) in node_modules, and the lockfile says nothing of what it
    # holds: a pull that changes the kit alone leaves the former one there, and the bundle or the server fails on it.
    $from = Join-Path $root 'vendor\hub-web-kit'; $to = Join-Path $root 'node_modules\@hub\web-kit'
    if (-not (Test-Path -LiteralPath (Join-Path $from 'package.json'))) { return $true }
    foreach ($f in @(Get-Item -LiteralPath (Join-Path $from 'package.json')) + @(Get-ChildItem -LiteralPath (Join-Path $from 'src') -Recurse -File)) {
        $copy = Join-Path $to $f.FullName.Substring($from.Length + 1)
        if (-not (Test-Path -LiteralPath $copy) -or (Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $f.FullName).Hash) { return $false }
    }
    return $true
}
$bundle = Join-Path $root 'dist\server.js'
$bundleInputs = @('src', 'vendor\hub-web-kit', 'tools\build-server.mjs', 'package.json', 'pnpm-lock.yaml')
function Test-BundleFresh {
    # The bundle is there and no input (the manifest's launcher.build.inputs) was written after it.
    if (-not (Test-Path -LiteralPath $bundle)) { return $false }
    $built = (Get-Item -LiteralPath $bundle).LastWriteTimeUtc
    foreach ($i in $bundleInputs) {
        $p = Join-Path $root $i
        if (-not (Test-Path -LiteralPath $p)) { continue }
        # A file's own path lists the file itself.
        if (@(Get-ChildItem -LiteralPath $p -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -gt $built }).Count -gt 0) { return $false }
    }
    return $true
}
function Get-PnpmVersion { return ((Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).packageManager -replace '^pnpm@', '') }
function Get-AloneIcons {
    # The icons of an app without the hub (-Alone): on the desktop, and a folder of the Start menu. conhost --headless
    # runs node without a console window; the update keeps its window, to be read.
    $name = (Get-Content -LiteralPath (Join-Path $root 'web\manifest.webmanifest') -Raw -Encoding UTF8 | ConvertFrom-Json).name
    $node = (Get-Command node).Source
    $app = Join-Path $root 'tools\app.mjs'
    $menu = Join-Path ([Environment]::GetFolderPath('Programs')) $name
    $quiet = "$env:SystemRoot\System32\conhost.exe"
    $update = 'Mettre ' + [char]0xE0 + ' jour'
    return @(
        @{ file = Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk"; exe = $quiet; line = "--headless `"$node`" `"$app`" open --icon" }
        @{ file = Join-Path $menu "$name.lnk"; exe = $quiet; line = "--headless `"$node`" `"$app`" open --icon" }
        @{ file = Join-Path $menu "$update.lnk"; exe = "$env:SystemRoot\System32\cmd.exe"; line = "/d /s /c `"`"$node`" `"$app`" update --apply & pause`"" }
        @{ file = Join-Path $menu ('Arr' + [char]0xEA + 'ter.lnk'); exe = $quiet; line = "--headless `"$node`" `"$app`" stop --icon" })
}
$pushFile = Join-Path $root 'push.json'
function Get-PushConfig {
    if (Test-Path -LiteralPath $pushFile) { return (Get-Content -LiteralPath $pushFile -Raw | ConvertFrom-Json) }
    return $null
}
function Get-PushSecretFile {
    # The private key's file (ADR-038), as @hub/web-kit/push/node reads it: the path in BRAIN_SECRET_<NAME>
    # when set, else <BRAIN_HOME>\secrets\<name>, BRAIN_HOME defaulting to ~\.brain (the brain's secrets store).
    $cfg = Get-PushConfig
    # No name given: the app's own. A public key with no name was made under the one every app shared: it stays there.
    $name = if ($cfg -and $cfg.secret) { [string]$cfg.secret } elseif ($cfg -and $cfg.publicKey) { 'hub-app-vapid' } else { "hub-$($kit.app)-vapid" }
    $override = [Environment]::GetEnvironmentVariable('BRAIN_SECRET_' + $name.ToUpperInvariant().Replace('-', '_'))
    if ($override) { return $override }
    $brainHome = if ($env:BRAIN_HOME) { $env:BRAIN_HOME } else { Join-Path $HOME '.brain' }
    return (Join-Path (Join-Path $brainHome 'secrets') $name)
}

$steps = @(
    @{ name = 'bucket'; what = "the data bucket $($kit.bucket): inbox, outbox, done"
       done = { @('inbox', 'outbox', 'done') | ForEach-Object { Test-Path -LiteralPath (Join-Path $bucket $_) } | Where-Object { -not $_ } | Measure-Object | ForEach-Object { $_.Count -eq 0 } }
       run = { foreach ($d in 'inbox', 'outbox', 'done') { New-Item -ItemType Directory -Force -Path (Join-Path $bucket $d) | Out-Null } } },
    @{ name = 'gitignore'; what = 'data/ kept out of git (personal data, the bucket)'
       done = { (Test-Path -LiteralPath (Join-Path $root '.gitignore')) -and (Select-String -LiteralPath (Join-Path $root '.gitignore') -Pattern '^data/\s*$' -Quiet) }
       run = { Add-Content -LiteralPath (Join-Path $root '.gitignore') -Value "`n# the hub kit's data bucket and personal data stay out of git`ndata/" } },
    # The .gitignore is the brain's (brain init writes it, KF-5); the web layer adds the lines it needs, each once.
    @{ name = 'gitignore-web'; what = 'the build and tool outputs kept out of git (node_modules/, dist/, .wrangler/, reports/, coverage/, .dev.vars)'
       done = { $gi = Join-Path $root '.gitignore'; (Test-Path -LiteralPath $gi) -and -not (Get-WebIgnoreMissing $gi) }
       run = { $gi = Join-Path $root '.gitignore'; Add-Content -LiteralPath $gi -Value ("`n# the web app's build and tool outputs`n" + ((Get-WebIgnoreMissing $gi) -join "`n")) } },
    @{ name = 'node'; what = 'Node.js 24 or later, on the PATH'
       done = { if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $false } else { [int]((& node --version).TrimStart('v').Split('.')[0]) -ge 24 } }
       run = { throw 'install Node.js 24 or later (Windows: winget install OpenJS.NodeJS.LTS; else https://nodejs.org), open a new window, then run this again' } },
    @{ name = 'pnpm'; what = $(if ($Alone) { "pnpm on the PATH (npm install --global pnpm@$(Get-PnpmVersion))" } else { 'pnpm on the PATH (the hub''s install.ps1 installs it machine-wide, ADR-002)' })
       done = { [bool](Get-Command pnpm -ErrorAction SilentlyContinue) }
       run = { if ($Alone) { & npm install --global "pnpm@$(Get-PnpmVersion)"; if ($LASTEXITCODE) { throw "npm could not install pnpm ($LASTEXITCODE)" }; return }
               throw 'run the hub''s install.ps1 -Apply (machines\<HOST>.json tools.pnpm.version), then run this again' } },
    @{ name = 'web-kit'; what = 'the kit''s shared web code in vendor\hub-web-kit (@hub/web-kit), committed with the app'
       done = { Test-Path -LiteralPath (Join-Path $root 'vendor\hub-web-kit\package.json') }
       run = { throw "in the hub: .\hub.ps1 kit-update $($kit.app) -Apply (it copies kit\web here), then run this again" } },
    @{ name = 'deps'; what = 'the dependencies at pnpm-lock.yaml (pnpm install --frozen-lockfile; the first install writes the lockfile, to commit); again after a pull that changed it, or the kit'
       done = { (Test-Path -LiteralPath $lock) -and (Test-Path -LiteralPath $stamp) -and ((Get-Content -LiteralPath $stamp -Raw).Trim() -eq (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash) -and (Test-KitInstalled) }
       run = { Push-Location $root
               try {
                   # A kit laid and never committed (kit.json files): the lockfile was made here, its package.json may have moved.
                   if ($kit.files -eq 'installed') { & pnpm install --no-frozen-lockfile }
                   elseif (Test-Path -LiteralPath $lock) { & pnpm install --frozen-lockfile } else { & pnpm install }
                   if ($LASTEXITCODE) { throw "pnpm install failed ($LASTEXITCODE)" }
                   Set-Content -LiteralPath $stamp -Value (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash -Encoding ascii
               } finally { Pop-Location } } },
    # The hub's launch runs the bundle (node dist\server.js, ADR-029) and rebuilds it itself when a source
    # is newer; this step builds it once the dependencies are in, so the first launch has nothing to build.
    @{ name = 'build'; what = 'the server bundle dist\server.js (pnpm build: esbuild, so node starts plain JavaScript); again when a source is newer'
       done = { Test-BundleFresh }
       run = { Push-Location $root
               try { & pnpm build; if ($LASTEXITCODE) { throw "pnpm build failed ($LASTEXITCODE)" } } finally { Pop-Location } } },
    # The app's colours, before its icons, which take them: from its id, while it still wears the kit's own.
    @{ name = 'look'; what = 'colours of its own in web\look.css, drawn from its id (pnpm look --colour "#rrggbb" gives it one from its subject)'
       done = { $css = Join-Path $root 'web\look.css'; -not (Test-Path -LiteralPath $css) -or -not (Select-String -LiteralPath $css -SimpleMatch 'light-dark(#1b64be, #6aabf1)' -Quiet) }
       run = { & node (Join-Path $root 'vendor\hub-web-kit\src\look\look.mjs') $root --auto; if ($LASTEXITCODE) { throw "look failed ($LASTEXITCODE)" } } },
    # The PWA's icons (ADR-028): drawn once from the manifest; an app's own drawing is never redrawn here.
    @{ name = 'icons'; what = 'the PWA icons in web\icons (node tools\make-icons.mjs: the initial on the manifest''s theme_color, app.ico for the hub''s shortcut)'
       done = { Test-Path -LiteralPath (Join-Path $root 'web\icons\icon-512.png') }
       run = { & node (Join-Path $root 'tools\make-icons.mjs'); if ($LASTEXITCODE) { throw "make-icons failed ($LASTEXITCODE)" } } },
    # Web Push (ADR-038): the app's VAPID pair, made once. The private key is written by the tool straight
    # into the brain's secrets store: never printed, never in git, never typed. A new pair is pnpm push-keys --apply
    # --replace (every device subscribes again).
    @{ name = 'push'; what = "the Web Push keys (VAPID): the public one into push.json, the private one into the brain's secrets store ($(Get-PushSecretFile)), never printed (pnpm push-keys)"
       done = { $cfg = Get-PushConfig; [bool]($cfg -and $cfg.publicKey) -and (Test-Path -LiteralPath (Get-PushSecretFile)) }
       note = { $cfg = Get-PushConfig; if ($cfg -and $cfg.publicKey -and -not $cfg.subject) { 'push.json has no subject: set a contact of yours (mailto:<address> or https://<origin>); the push services ask for it before they deliver' } }
       run = { Push-Location $root
               try { & pnpm exec tsx src\node\push-keys.ts --apply; if ($LASTEXITCODE) { throw "push-keys failed ($LASTEXITCODE)" } } finally { Pop-Location } } }
    # The app's own steps go here (a build, a shortcut), each with name, what, done and run.
)
# A service (template service) has neither a page nor notifications: each step goes with the tool it runs.
if (-not (Test-Path -LiteralPath (Join-Path $root 'tools\make-icons.mjs'))) { $steps = @($steps | Where-Object { $_.name -ne 'icons' }) }
if (-not (Test-Path -LiteralPath (Join-Path $root 'src\node\push-keys.ts'))) { $steps = @($steps | Where-Object { $_.name -ne 'push' }) }
if ($Alone) {
    $steps = @($steps | Where-Object { $_.name -ne 'push' })
    if ($env:OS -eq 'Windows_NT') {
        $steps += @{ name = 'icons-alone'; what = 'the icons without the hub: on the desktop, and in the Start menu (open, update, stop)'
            done = { $shell = New-Object -ComObject WScript.Shell
                     (Get-Command node -ErrorAction SilentlyContinue) -and @(Get-AloneIcons | Where-Object { -not (Test-Path -LiteralPath $_.file) -or $shell.CreateShortcut($_.file).Arguments -ne $_.line }).Count -eq 0 }
            run = { $shell = New-Object -ComObject WScript.Shell
                    foreach ($i in Get-AloneIcons) {
                        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $i.file) | Out-Null
                        $l = $shell.CreateShortcut($i.file)
                        $l.TargetPath = $i.exe; $l.Arguments = $i.line; $l.WorkingDirectory = $root
                        $l.IconLocation = "$(Join-Path $root 'web\icons\app.ico'),0"; $l.Save()
                    } } }
        # The app's line in Windows' list of apps, written by the kit's own code, which takes it off too.
        $steps += @{ name = 'windows-list'; what = 'the app in Windows'' list of apps (Settings), where Uninstall takes it off and keeps its data'
            done = { if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $false } else { $null = & node --no-warnings (Join-Path $root 'tools\app.mjs') register; $LASTEXITCODE -eq 0 } }
            run = { & node --no-warnings (Join-Path $root 'tools\app.mjs') register --apply; if ($LASTEXITCODE) { throw "the app could not be listed ($LASTEXITCODE)" } } }
    }
}

$todo = 0
foreach ($s in $steps) {
    $isDone = [bool](& $s.done)
    Write-Output ("[{0}] {1,-10} {2}" -f $(if ($isDone) { 'done' } else { 'todo' }), $s.name, $s.what)
    if (-not $isDone) {
        $todo++
        if ($Apply) { & $s.run; Write-Output "       -> done" }
    }
    # A step's note on what it found done (its own run says the same itself).
    if ($s.note -and $isDone) { $n = & $s.note; if ($n) { Write-Output "       note: $n" } }
}
if (-not $Apply -and $todo -gt 0) { Write-Output "$todo step(s) to do: run .\install.ps1$(if ($Alone) { ' -Alone' }) -Apply" }
elseif ($Alone -and $Place -eq 'here') { Write-Output 'open it: its icon, or node tools/app.mjs open. To have it on your network, Cloudflare or a server: node tools/app.mjs place' }
if ($Place -ne 'here' -and ($Apply -or $todo -eq 0)) {
    # The app is ready: its own command says or does the rest.
    $ask = @((Join-Path $root 'tools\app.mjs'), 'place', $Place, '--at', $At)
    if ($Name) { $ask += @('--name', $Name) }
    if ($Apply) { $ask += '--apply' }
    & node @ask
    exit $LASTEXITCODE
}
