Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath {
  param([float]$x, [float]$y, [float]$w, [float]$h, [float]$r)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

$iconsDir = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force -Path $iconsDir | Out-Null

function Render-OfoqLogo {
  param([int]$size, [bool]$rounded = $true)
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $size / 512.0
  $bgPath = $null
  if ($rounded) {
    $bgPath = New-RoundedRectPath (10 * $s) (10 * $s) (492 * $s) (492 * $s) (104 * $s)
    $g.SetClip($bgPath)
  }

  # Deep architectural navy gradient
  $gradRect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $gradRect,
    [System.Drawing.Color]::FromArgb(255, 15, 41, 66),
    [System.Drawing.Color]::FromArgb(255, 25, 63, 99),
    45.0
  )
  $g.FillRectangle($bgBrush, 0, 0, $size, $size)

  # Subtle gold horizon glow arc
  $goldColor = [System.Drawing.Color]::FromArgb(255, 200, 138, 43)
  $goldLight = [System.Drawing.Color]::FromArgb(255, 238, 194, 114)
  $whiteColor = [System.Drawing.Color]::FromArgb(245, 255, 255, 255)

  $arcPen = New-Object System.Drawing.Pen($goldColor, [float]([Math]::Max(2.0, 14 * $s)))
  $arcPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $arcPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($arcPen, (86 * $s), (112 * $s), (340 * $s), (340 * $s), 205, 130)

  # Geometric architectural towers (Ofoq Al-Binaa)
  $goldBrush = New-Object System.Drawing.SolidBrush($goldColor)
  $goldLightBrush = New-Object System.Drawing.SolidBrush($goldLight)
  $whiteBrush = New-Object System.Drawing.SolidBrush($whiteColor)

  # Left tower
  $g.FillRectangle($whiteBrush, [float](132 * $s), [float](238 * $s), [float](62 * $s), [float](146 * $s))
  # Center tall spire tower (angled roof)
  $centerPts = @(
    [System.Drawing.PointF]::new(212 * $s, 384 * $s),
    [System.Drawing.PointF]::new(212 * $s, 178 * $s),
    [System.Drawing.PointF]::new(256 * $s, 134 * $s),
    [System.Drawing.PointF]::new(300 * $s, 178 * $s),
    [System.Drawing.PointF]::new(300 * $s, 384 * $s)
  )
  $g.FillPolygon($goldLightBrush, $centerPts)

  # Right tower
  $g.FillRectangle($whiteBrush, [float](318 * $s), [float](210 * $s), [float](62 * $s), [float](174 * $s))

  # Window stripes in navy for architectural clarity
  $winBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 15, 41, 66))
  foreach ($wy in @(206, 240, 274, 308, 342)) {
    $g.FillRectangle($winBrush, [float](234 * $s), [float]($wy * $s), [float](44 * $s), [float](14 * $s))
  }
  foreach ($wy in @(264, 298, 332)) {
    $g.FillRectangle($winBrush, [float](148 * $s), [float]($wy * $s), [float](30 * $s), [float](12 * $s))
  }
  foreach ($wy in @(236, 270, 304, 338)) {
    $g.FillRectangle($winBrush, [float](334 * $s), [float]($wy * $s), [float](30 * $s), [float](12 * $s))
  }

  # Horizon base bar
  $g.FillRectangle($goldBrush, [float](96 * $s), [float](384 * $s), [float](320 * $s), [float](18 * $s))

  if ($rounded -and $bgPath) {
    $g.ResetClip()
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 200, 138, 43), [float]([Math]::Max(1.5, 10 * $s)))
    $g.DrawPath($borderPen, $bgPath)
    $borderPen.Dispose()
    $bgPath.Dispose()
  }

  $bgBrush.Dispose(); $arcPen.Dispose(); $goldBrush.Dispose(); $goldLightBrush.Dispose(); $whiteBrush.Dispose(); $winBrush.Dispose(); $g.Dispose()
  return $bmp
}

function Save-MultiSizeIco {
  param([string]$icoPath, [int[]]$sizes)
  $pngStreams = @()
  foreach ($sz in $sizes) {
    $bmp = Render-OfoqLogo $sz $true
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngStreams += ,@($sz, $ms.ToArray())
    $ms.Dispose(); $bmp.Dispose()
  }
  $fs = [System.IO.File]::Create($icoPath)
  $bw = New-Object System.IO.BinaryWriter($fs)
  $bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$pngStreams.Count)
  $offset = 6 + (16 * $pngStreams.Count)
  foreach ($entry in $pngStreams) {
    $sz = $entry[0]; $bytes = $entry[1]
    $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
    $bw.Write($dim); $bw.Write($dim); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$bytes.Length); $bw.Write([uint32]$offset)
    $offset += $bytes.Length
  }
  foreach ($entry in $pngStreams) { $bw.Write([byte[]]$entry[1]) }
  $bw.Flush(); $bw.Dispose(); $fs.Dispose()
}

$logoBmp = Render-OfoqLogo 512 $false
$logoBmp.Save((Join-Path $iconsDir 'logo.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$logoBmp.Dispose()

foreach ($sz in @(512, 192, 180)) {
  $bmp = Render-OfoqLogo $sz $true
  $bmp.Save((Join-Path $iconsDir "icon-$sz.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Save-MultiSizeIco (Join-Path $iconsDir 'qoyod-app.ico') @(256, 128, 64, 48, 32, 16)
Write-Output 'OFOQ_ICONS_GENERATED_OK'
