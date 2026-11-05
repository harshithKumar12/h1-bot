param(
  [string]$Source = "../../assets/brand/h1bot-logo-original.png",
  [string]$Out = "resources/icon.png"
)

# Builds the square installer icon from the read-only brand logo (K1/K2).
# electron-builder converts this 1024x1024 PNG into .ico (Windows) and .icns
# (macOS), so one checked-in source of truth is enough. Run from apps/desktop:
#   bun run icons
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $root $Source
$outPath = Join-Path $root $Out
$size = 1024
$background = [System.Drawing.ColorTranslator]::FromHtml('#2E0A0E')

$logo = [System.Drawing.Image]::FromFile($sourcePath)
$bitmap = New-Object System.Drawing.Bitmap($size, $size)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$graphics.Clear($background)

$scale = ($size * 0.72) / $logo.Height
$width = [int]($logo.Width * $scale)
$height = [int]($logo.Height * $scale)
$destination = New-Object System.Drawing.Rectangle(
  [int](($size - $width) / 2),
  [int](($size - $height) / 2),
  $width,
  $height
)
$graphics.DrawImage($logo, $destination)

$graphics.Dispose()
New-Item -ItemType Directory -Force (Split-Path -Parent $outPath) | Out-Null
$bitmap.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()
$logo.Dispose()

Write-Output "wrote $outPath"
