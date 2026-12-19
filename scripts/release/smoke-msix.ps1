<#
  Smoke test of the Microsoft Store package on Windows itself (GitHub Actions runner), the MSIX
  counterpart of smoke-windows.sh. It trusts a throw-away test certificate machine-wide while it
  runs, so it is meant for a throw-away machine.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release/smoke-msix.ps1 <file.msix> [timeout seconds, default 180]

   1. signs a copy of the unsigned package with a throw-away self-signed certificate whose subject is
      the package publisher (never leaves this machine), trusts it in LocalMachine\TrustedPeople and
      installs the copy (Add-AppxPackage);
   2. checks the installed program, content\ and the execution alias;
   3. MCP through the alias (`socinus-studio.exe --mcp`, own data folder): John 3:16 and a search;
   4. starts the app twice through the alias with SOZZINI_BUDGET=1 SOZZINI_BUDGET_EXIT=1 up to the
      first readable chapter; the app log must name the Microsoft Store edition, and user.db and the
      log must sit in the package's private AppData (MSIX file system virtualisation), not in the
      real AppData;
   5. removes the package (its private AppData goes with it), the certificate and the trust.
  Data folders of an unpackaged run before (smoke-windows.sh) are moved aside and put back after.
#>
param(
  [Parameter(Mandatory = $true, Position = 0)] [string] $Msix,
  [Parameter(Position = 1)] [int] $Limit = 180
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true' -and $env:SOZZINI_MSIX_SMOKE -ne '1') {
  throw 'smoke-msix: trusts a test certificate machine-wide; runs on GitHub runners (SOZZINI_MSIX_SMOKE=1 on another throw-away machine)'
}
$Msix = (Resolve-Path $Msix).Path
$here = $PSScriptRoot
$identifier = (Get-Content -Raw (Join-Path $here '..\..\src-tauri\tauri.conf.json') | ConvertFrom-Json).identifier

function Find-SdkTool([string] $Name) {
  $bin = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $found = Get-ChildItem -Path $bin -Filter $Name -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Directory.Name -eq 'x64' } |
    Sort-Object -Descending -Property @{ Expression = { $v = $null; if ([version]::TryParse($_.Directory.Parent.Name, [ref] $v)) { $v } else { [version] '0.0' } } } |
    Select-Object -First 1
  if (-not $found) { throw "$Name not found under $bin (Windows SDK)" }
  return $found.FullName
}

# Identity and alias from the package itself.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($Msix)
try {
  $reader = New-Object IO.StreamReader ($zip.GetEntry('AppxManifest.xml').Open())
  [xml] $manifest = $reader.ReadToEnd()
  $reader.Dispose()
} finally {
  $zip.Dispose()
}
$name = $manifest.Package.Identity.Name
$publisher = $manifest.Package.Identity.Publisher
$aliasName = $manifest.SelectSingleNode("//*[local-name()='ExecutionAlias']").Alias
$exeName = $manifest.SelectSingleNode("//*[local-name()='Application']").Executable
Write-Output "smoke-msix: $(Split-Path -Leaf $Msix) - $name $($manifest.Package.Identity.Version), alias $aliasName"
if (Get-AppxPackage -Name $name) { throw "smoke-msix: $name is installed already" }

$work = Join-Path ([IO.Path]::GetTempPath()) ('smoke-msix-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$real = @((Join-Path $env:APPDATA $identifier), (Join-Path $env:LOCALAPPDATA $identifier))
$moved = @()
$cert = $null
$failure = $null
$trusted = $null
$pkg = $null

function Stop-PackageProcesses {
  if ($pkg) { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($pkg.InstallLocation, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue }
}

# One start through the alias up to the first readable chapter; returns ms from setup to chapter.
function Start-Gui([int] $Run) {
  $out = Join-Path $work "gui-$Run.out"
  $err = Join-Path $work "gui-$Run.err"
  $env:SOZZINI_BUDGET = '1'
  $env:SOZZINI_BUDGET_EXIT = '1'
  try {
    $p = Start-Process -FilePath $aliasPath -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -NoNewWindow
  } finally {
    Remove-Item Env:SOZZINI_BUDGET, Env:SOZZINI_BUDGET_EXIT -ErrorAction SilentlyContinue
  }
  if (-not $p.WaitForExit($Limit * 1000)) {
    Write-Host "smoke-msix: still running after ${Limit}s - stopping it"
    Stop-PackageProcesses
  }
  # Write-Host: only the returned number is the function's output.
  $stages = @(Get-Content $out -ErrorAction SilentlyContinue | Where-Object { $_ -like 'STARTUP|*' })
  $stages | ForEach-Object { Write-Host "  $_" }
  $ready = $stages | Where-Object { $_ -like 'STARTUP|chapter-ready|*' } | Select-Object -First 1
  $setup = $stages | Where-Object { $_ -like 'STARTUP|setup-start|*' } | Select-Object -First 1
  if (-not $ready) {
    # App output only outside GitHub Actions (public logs).
    if ($env:GITHUB_ACTIONS -ne 'true') { Get-Content $out, $err -ErrorAction SilentlyContinue | Select-Object -Last 40 | ForEach-Object { Write-Host $_ } }
    throw "smoke-msix: FAILED - start $Run reached no chapter-ready stage"
  }
  if (-not $setup) { return -1 }
  return [long] $ready.Split('|')[2] - [long] $setup.Split('|')[2]
}

try {
  foreach ($dir in $real) {
    if (Test-Path $dir) {
      if (Test-Path "$dir.before-msix-smoke") { throw "smoke-msix: $dir.before-msix-smoke exists (an earlier run did not finish)" }
      Rename-Item $dir "$dir.before-msix-smoke"
      $moved += $dir
    }
  }

  Write-Output 'smoke-msix: test-signed copy (throw-away certificate, subject = package publisher)'
  $cert = New-SelfSignedCertificate -Type Custom -Subject $publisher -KeyUsage DigitalSignature -FriendlyName 'Socinus Studio MSIX smoke test (throw-away)' `
    -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddDays(1) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  $copy = Join-Path $work 'signed.msix'
  Copy-Item $Msix $copy
  & (Find-SdkTool 'signtool.exe') sign /q /fd SHA256 /sha1 $cert.Thumbprint /s My $copy
  if ($LASTEXITCODE -ne 0) { throw "smoke-msix: signtool failed ($LASTEXITCODE)" }
  $cer = Join-Path $work 'smoke.cer'
  Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  $trusted = Import-Certificate -FilePath $cer -CertStoreLocation 'Cert:\LocalMachine\TrustedPeople'

  Write-Output 'smoke-msix: install (Add-AppxPackage)'
  Add-AppxPackage -Path $copy
  $pkg = Get-AppxPackage -Name $name
  if (-not $pkg) { throw 'smoke-msix: FAILED - package not installed' }
  $exe = Join-Path $pkg.InstallLocation $exeName
  $content = Join-Path $pkg.InstallLocation 'content'
  if (-not (Test-Path $exe) -or -not (Test-Path (Join-Path $content 'bible.szdb'))) { throw "smoke-msix: FAILED - $exeName or content\ missing in the package" }
  Write-Output "smoke-msix: installed $($pkg.PackageFullName) ($((Get-ChildItem $content).Count) content files)"
  $aliasPath = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\$aliasName"
  for ($i = 0; $i -lt 30 -and -not (Test-Path $aliasPath); $i++) { Start-Sleep -Seconds 1 }
  if (-not (Test-Path $aliasPath)) { throw "smoke-msix: FAILED - execution alias $aliasPath missing" }

  # The python name may be the Microsoft Store stub on Windows.
  $py = 'python'
  Write-Output 'smoke-msix: MCP through the alias (--mcp) - bible_passage + search_works'
  $mcpData = Join-Path $work 'mcp-data'
  New-Item -ItemType Directory -Path $mcpData | Out-Null
  Set-Content -Path (Join-Path $mcpData 'mcp.json') -Value '{"enabled":true}' -Encoding ascii
  $env:SOZZINI_DATA_DIR = $mcpData
  try {
    & $py -I (Join-Path $here 'mcp_probe.py') $aliasPath
    if ($LASTEXITCODE -ne 0) { throw "smoke-msix: FAILED - MCP probe ($LASTEXITCODE)" }
  } finally {
    Remove-Item Env:SOZZINI_DATA_DIR -ErrorAction SilentlyContinue
  }

  Write-Output 'smoke-msix: GUI through the alias - startup stages up to the first readable chapter'
  $ms = Start-Gui 1
  Write-Output "smoke-msix: first start OK - chapter readable $ms ms after setup start"

  # MSIX file system virtualisation: new files under AppData land in the package's private copy.
  $private = Join-Path $env:LOCALAPPDATA "Packages\$($pkg.PackageFamilyName)\LocalCache"
  $userDb = Join-Path $private "Roaming\$identifier\user.db"
  $logFile = Join-Path $private "Local\$identifier\logs\socinus-studio.log"
  if (-not (Test-Path $userDb)) { throw "smoke-msix: FAILED - user.db not in the package's private AppData ($userDb)" }
  if (-not (Test-Path $logFile)) { throw "smoke-msix: FAILED - app log not in the package's private AppData ($logFile)" }
  # The user data and the log must not reach the real AppData (where an unpackaged install keeps its own).
  foreach ($dir in $real[0], (Join-Path $real[1] 'logs')) { if (Test-Path $dir) { throw "smoke-msix: FAILED - the packaged app wrote to the real $dir" } }
  if (Test-Path $real[1]) { Write-Output "smoke-msix: note - $($real[1]) exists in the real AppData: $((Get-ChildItem $real[1]).Name -join ', ')" }
  if (-not (Select-String -Path $logFile -SimpleMatch 'Microsoft Store edition' -Quiet)) { throw 'smoke-msix: FAILED - the log does not name the Microsoft Store edition' }
  Write-Output 'smoke-msix: Microsoft Store edition; user.db and log in the package''s private AppData (LocalCache\Roaming, LocalCache\Local)'

  $ms = Start-Gui 2
  Write-Output "smoke-msix: second start (existing user.db) OK - chapter readable $ms ms after setup start"
} catch {
  # One line the public CI log shows (release-tests.mjs publicLines keeps `smoke-msix:` lines).
  $failure = $_.Exception.Message -replace '\s+', ' '
  if ($failure -notlike 'smoke-msix:*') { $failure = "smoke-msix: FAILED - $failure" }
  Write-Output $failure
} finally {
  # Every step on its own: one failure must not leave the trust or the moved data behind.
  try { Stop-PackageProcesses } catch { Write-Output "smoke-msix: cleanup: $_" }
  if ($pkg) {
    try {
      Remove-AppxPackage -Package $pkg.PackageFullName
      $left = Join-Path $env:LOCALAPPDATA "Packages\$($pkg.PackageFamilyName)\LocalCache\Roaming\$identifier"
      if (Test-Path $left) { Write-Output 'smoke-msix: warning - private AppData still there after the removal' }
      else { Write-Output 'smoke-msix: package removed, its private AppData with it' }
    } catch { Write-Output "smoke-msix: cleanup: $_" }
  }
  if ($trusted) { Remove-Item -Path "Cert:\LocalMachine\TrustedPeople\$($trusted.Thumbprint)" -ErrorAction SilentlyContinue }
  if ($cert) { Remove-Item -Path "Cert:\CurrentUser\My\$($cert.Thumbprint)" -ErrorAction SilentlyContinue }
  foreach ($dir in $moved) {
    try {
      if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
      Rename-Item "$dir.before-msix-smoke" (Split-Path -Leaf $dir)
    } catch { Write-Output "smoke-msix: cleanup: $_" }
  }
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
if ($failure) { exit 1 }
Write-Output 'smoke-msix: OK - package installed, MCP and GUI from the package, data in its private AppData, removed again'
