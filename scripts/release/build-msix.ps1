<#
  Packs the Microsoft Store edition into an MSIX package (scripts/release/build-msix.sh,
  docs/BUILD-INSTALLERS.md "Microsoft Store package"). Windows only: needs the Windows SDK
  (makeappx.exe, makepri.exe) and Windows PowerShell 5.1 or later.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release/build-msix.ps1 `
      -Layout <dir> -Icon <src-tauri/icons/icon.png> -Out <file.msix>

  <dir> holds the program as the NSIS setup installs it (sozzini-studio.exe, WebView2Loader.dll if
  the build has one, content\) and AppxManifest.xml (scripts/release/msix.mjs). The script draws the
  visual assets from the app icon into <dir>\Assets (plated and unplated target sizes for the
  taskbar and Start, scale variants for tiles and the Store logo), indexes them into
  <dir>\resources.pri and packs <dir>. The package stays unsigned: the Microsoft Store signs what
  it is given (local installs need a test-signed copy, scripts/release/smoke-msix.ps1).
#>
param(
  [Parameter(Mandatory = $true)] [string] $Layout,
  [Parameter(Mandatory = $true)] [string] $Icon,
  [Parameter(Mandatory = $true)] [string] $Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

# The newest x64 build of a Windows SDK tool.
function Find-SdkTool([string] $Name) {
  $bin = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $found = Get-ChildItem -Path $bin -Filter $Name -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.Directory.Name -eq 'x64' } |
    Sort-Object -Descending -Property @{ Expression = { $v = $null; if ([version]::TryParse($_.Directory.Parent.Name, [ref] $v)) { $v } else { [version] '0.0' } } } |
    Select-Object -First 1
  if (-not $found) { throw "$Name not found under $bin (Windows SDK)" }
  return $found.FullName
}

# Runs an SDK tool; its line per packed file is left out (the content files are known).
function Invoke-Tool([string] $Exe, [string[]] $Arguments) {
  & $Exe @Arguments | Where-Object { $_ -notmatch 'as a payload file|^\s*$' }
  if ($LASTEXITCODE -ne 0) { throw "$([IO.Path]::GetFileName($Exe)) failed with exit code $LASTEXITCODE" }
}

$Layout = (Resolve-Path $Layout).Path
foreach ($f in 'AppxManifest.xml', 'sozzini-studio.exe', 'content\bible.szdb') {
  if (-not (Test-Path (Join-Path $Layout $f))) { throw "$f missing in $Layout" }
}
$work = Join-Path ([IO.Path]::GetTempPath()) ("msix-" + [guid]::NewGuid().ToString('N'))
# The resource index covers the images only (never the 1 GB of content): its root holds Assets\ alone.
$priRoot = Join-Path $work 'root'
$assets = Join-Path $priRoot 'Assets'
New-Item -ItemType Directory -Path $assets -Force | Out-Null

$source = [System.Drawing.Image]::FromFile((Resolve-Path $Icon).Path)
$attrs = New-Object System.Drawing.Imaging.ImageAttributes
$attrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)

# One PNG of $Width x $Height with the icon centred, its side $Fill of the shorter edge.
function Save-Image([string] $File, [int] $Width, [int] $Height, [double] $Fill) {
  $bmp = New-Object System.Drawing.Bitmap $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $side = [int] [math]::Round([math]::Min($Width, $Height) * $Fill)
    $rect = New-Object System.Drawing.Rectangle ([int] (($Width - $side) / 2)), ([int] (($Height - $side) / 2)), $side, $side
    $g.DrawImage($source, $rect, 0, 0, $source.Width, $source.Height, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  } finally {
    $g.Dispose()
  }
  $bmp.Save((Join-Path $assets $File), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# Name in the manifest, base size, share of the icon. icon.png has its own transparent margin, so
# the app list icon uses all of it; tiles show it smaller, as Start does with other apps.
$images = @(
  @{ Name = 'Square44x44Logo'; W = 44; H = 44; Fill = 1.0 },
  @{ Name = 'Square150x150Logo'; W = 150; H = 150; Fill = 0.66 },
  @{ Name = 'Wide310x150Logo'; W = 310; H = 150; Fill = 0.66 },
  @{ Name = 'SmallTile'; W = 71; H = 71; Fill = 0.8 },
  @{ Name = 'LargeTile'; W = 310; H = 310; Fill = 0.5 },
  @{ Name = 'StoreLogo'; W = 50; H = 50; Fill = 1.0 }
)
foreach ($img in $images) {
  foreach ($scale in 100, 125, 150, 200, 400) {
    $f = $scale / 100
    Save-Image "$($img.Name).scale-$scale.png" ([int] [math]::Round($img.W * $f)) ([int] [math]::Round($img.H * $f)) $img.Fill
  }
}
# Taskbar, Start list, title bar and Alt+Tab ask for exact pixel sizes; unplated: no accent plate.
foreach ($size in 16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256) {
  Save-Image "Square44x44Logo.targetsize-$size.png" $size $size 1.0
  Save-Image "Square44x44Logo.targetsize-${size}_altform-unplated.png" $size $size 1.0
  Save-Image "Square44x44Logo.targetsize-${size}_altform-lightunplated.png" $size $size 1.0
}
$source.Dispose()
Write-Output "build-msix: $((Get-ChildItem $assets).Count) images from $(Split-Path -Leaf $Icon)"

# Resource index: maps Assets\<name>.png of the manifest to the qualified files above.
$makepri = Find-SdkTool 'makepri.exe'
$config = Join-Path $work 'priconfig.xml'
Invoke-Tool $makepri @('createconfig', '/cf', $config, '/dq', 'en-US', '/pv', '10.0.0', '/o')
Invoke-Tool $makepri @('new', '/pr', $priRoot, '/cf', $config, '/mn', (Join-Path $Layout 'AppxManifest.xml'), '/of', (Join-Path $work 'resources.pri'), '/o')

$target = Join-Path $Layout 'Assets'
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
Copy-Item -Recurse $assets $target
Copy-Item -Force (Join-Path $work 'resources.pri') (Join-Path $Layout 'resources.pri')

$makeappx = Find-SdkTool 'makeappx.exe'
if (Test-Path $Out) { Remove-Item -Force $Out }
Invoke-Tool $makeappx @('pack', '/d', $Layout, '/p', $Out, '/o')
Remove-Item -Recurse -Force $work
Write-Output "build-msix: $Out ($([math]::Round((Get-Item $Out).Length / 1MB)) MB)"
