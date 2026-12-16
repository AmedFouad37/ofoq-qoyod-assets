Add-Type -AssemblyName System.Drawing

$projectDir = Split-Path -Parent $PSScriptRoot
$srcPng = Join-Path $projectDir 'public\icons\icon-512.png'
$resDir = Join-Path $projectDir 'android\app\src\main\res'

if (-not (Test-Path $srcPng)) { throw "Missing $srcPng" }
if (-not (Test-Path $resDir)) { throw "Missing $resDir (run npx cap add android first)" }

$srcImg = [System.Drawing.Image]::FromFile($srcPng)

function Save-ResizedPng {
  param([string]$outPath, [int]$size, [float]$padRatio = 0.0)
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $pad = [int]([Math]::Round($size * $padRatio))
  $drawSize = $size - ($pad * 2)
  $g.DrawImage($srcImg, $pad, $pad, $drawSize, $drawSize)
  $g.Dispose()
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $outPath) | Out-Null
  $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

$densities = @{
  'mipmap-mdpi'    = @(48, 108)
  'mipmap-hdpi'    = @(72, 162)
  'mipmap-xhdpi'   = @(96, 216)
  'mipmap-xxhdpi'  = @(144, 324)
  'mipmap-xxxhdpi' = @(192, 432)
}

foreach ($entry in $densities.GetEnumerator()) {
  $folder = Join-Path $resDir $entry.Key
  $iconPx = $entry.Value[0]
  $fgPx = $entry.Value[1]
  Save-ResizedPng (Join-Path $folder 'ic_launcher.png') $iconPx 0.0
  Save-ResizedPng (Join-Path $folder 'ic_launcher_round.png') $iconPx 0.0
  Save-ResizedPng (Join-Path $folder 'ic_launcher_foreground.png') $fgPx 0.16
}

$srcImg.Dispose()

$bgXml = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0F2942</color>
</resources>
"@
Set-Content -Path (Join-Path $resDir 'values\ic_launcher_background.xml') -Value $bgXml -Encoding UTF8

$colorsXml = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#0F2942</color>
    <color name="colorPrimaryDark">#091B2D</color>
    <color name="colorAccent">#C88A2B</color>
</resources>
"@
Set-Content -Path (Join-Path $resDir 'values\colors.xml') -Value $colorsXml -Encoding UTF8

Write-Output 'OFOQ_ANDROID_ICONS_READY'
