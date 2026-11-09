param(
  [string]$Source = "../../assets/brand/app-icon.png",
  [string]$OutDir = "resources"
)

# Builds every desktop icon from the single brand source:
#   resources/icon.png       1024 px app icon (installer fallback / taskbar base)
#   resources/icon.ico       16, 24, 32, 48, 64, 128, 256 (Windows)
#   resources/icon.icns      16..1024 PNG entries (macOS)
#   resources/taskbar.png    256 px window/taskbar icon for dev builds
#   resources/tray.png       32 px tray icon
#   resources/tray@2x.png    64 px tray icon (retina)
#
# The source is assets/brand/app-icon.png. If it is missing this script fails
# loudly and writes nothing, so the checked-in placeholder icon.png stays in
# place. Run from apps/desktop: bun run icons

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $root $Source
$outDirPath = Join-Path $root $OutDir

if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
  [Console]::Error.WriteLine(
    "make-icon: missing $sourcePath. " +
    "Add the 1024x1024 app icon at assets/brand/app-icon.png and run 'bun run icons' again. " +
    "Existing icons were left untouched."
  )
  exit 1
}

New-Item -ItemType Directory -Force -Path $outDirPath | Out-Null

$script:sourceImage = [System.Drawing.Image]::FromFile($sourcePath)

function New-PngBytes([int]$size) {
  $bitmap = New-Object -TypeName System.Drawing.Bitmap -ArgumentList @(
    $size,
    $size,
    [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
  )
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
    $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $graphics.DrawImage($script:sourceImage, 0, 0, $size, $size)
  } finally {
    $graphics.Dispose()
  }
  $stream = New-Object System.IO.MemoryStream
  try {
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    return $stream.ToArray()
  } finally {
    $bitmap.Dispose()
    $stream.Dispose()
  }
}

function Write-Png([string]$path, [byte[]]$bytes) {
  [System.IO.File]::WriteAllBytes($path, $bytes)
}

function Write-Ico([string]$path, [hashtable[]]$images) {
  $stream = [System.IO.File]::Create($path)
  $writer = New-Object System.IO.BinaryWriter($stream)
  try {
    $writer.Write([UInt16]0)               # reserved
    $writer.Write([UInt16]1)               # 1 = icon
    $writer.Write([UInt16]$images.Count)
    [UInt32]$offset = 6 + (16 * $images.Count)
    foreach ($entry in $images) {
      $dimension = if ($entry.Size -ge 256) { 0 } else { [byte]$entry.Size }
      $writer.Write([byte]$dimension)      # width (0 means 256)
      $writer.Write([byte]$dimension)      # height
      $writer.Write([byte]0)               # palette size
      $writer.Write([byte]0)               # reserved
      $writer.Write([UInt16]1)             # color planes
      $writer.Write([UInt16]32)            # bits per pixel
      $writer.Write([UInt32]$entry.Bytes.Length)
      $writer.Write([UInt32]$offset)
      $offset += [UInt32]$entry.Bytes.Length
    }
    foreach ($entry in $images) { $writer.Write([byte[]]$entry.Bytes) }
  } finally {
    $writer.Dispose()
    $stream.Dispose()
  }
}

function Write-BigEndianUInt32([System.IO.BinaryWriter]$writer, [UInt32]$value) {
  $writer.Write([byte](($value -shr 24) -band 0xFF))
  $writer.Write([byte](($value -shr 16) -band 0xFF))
  $writer.Write([byte](($value -shr 8) -band 0xFF))
  $writer.Write([byte]($value -band 0xFF))
}

function Write-Icns([string]$path, [hashtable[]]$entries) {
  [UInt32]$total = 8
  foreach ($entry in $entries) { $total += 8 + [UInt32]$entry.Bytes.Length }
  $stream = [System.IO.File]::Create($path)
  $writer = New-Object System.IO.BinaryWriter($stream)
  try {
    $writer.Write([System.Text.Encoding]::ASCII.GetBytes("icns"))
    Write-BigEndianUInt32 $writer $total
    foreach ($entry in $entries) {
      $writer.Write([System.Text.Encoding]::ASCII.GetBytes($entry.Type))
      Write-BigEndianUInt32 $writer ([UInt32](8 + $entry.Bytes.Length))
      $writer.Write([byte[]]$entry.Bytes)
    }
  } finally {
    $writer.Dispose()
    $stream.Dispose()
  }
}

try {
  $sizes = 16, 24, 32, 48, 64, 128, 256, 512, 1024
  $png = @{}
  foreach ($size in $sizes) { $png[$size] = New-PngBytes $size }

  Write-Png (Join-Path $outDirPath "icon.png") $png[1024]
  Write-Png (Join-Path $outDirPath "taskbar.png") $png[256]
  Write-Png (Join-Path $outDirPath "tray.png") $png[32]
  Write-Png (Join-Path $outDirPath "tray@2x.png") $png[64]

  $ico = @()
  foreach ($size in 16, 24, 32, 48, 64, 128, 256) {
    $ico += @{ Size = $size; Bytes = $png[$size] }
  }
  Write-Ico (Join-Path $outDirPath "icon.ico") $ico

  # PNG-based ICNS entries: classic sizes plus the @2x variants macOS reads.
  $icns = @(
    @{ Type = "icp4"; Bytes = $png[16] },
    @{ Type = "icp5"; Bytes = $png[32] },
    @{ Type = "icp6"; Bytes = $png[64] },
    @{ Type = "ic07"; Bytes = $png[128] },
    @{ Type = "ic08"; Bytes = $png[256] },
    @{ Type = "ic09"; Bytes = $png[512] },
    @{ Type = "ic10"; Bytes = $png[1024] },
    @{ Type = "ic11"; Bytes = $png[32] },
    @{ Type = "ic12"; Bytes = $png[64] },
    @{ Type = "ic13"; Bytes = $png[256] },
    @{ Type = "ic14"; Bytes = $png[512] }
  )
  Write-Icns (Join-Path $outDirPath "icon.icns") $icns
} finally {
  $script:sourceImage.Dispose()
}

Write-Output "wrote icon.png, icon.ico, icon.icns, taskbar.png, tray.png and tray@2x.png to $outDirPath"
