# HowToCook cover optimizer (R3 build step, Windows built-in .NET, no npm deps).
# Resizes local recipe images (jpg/png, avg 300KB) to ~900px wide JPEG covers.
# Called by scripts/build-catalog.mjs via Node spawnSync(powershell.exe -File ...).
param(
  [Parameter(Mandatory = $true)][string]$JobsFile
)

Add-Type -AssemblyName System.Drawing

$jobs = Get-Content -LiteralPath $JobsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$ok = 0
$skip = 0
$failed = @()

foreach ($job in $jobs) {
  $src = [string]$job.src
  $dest = [string]$job.dest
  $maxWidth = [int]$job.maxWidth
  if (-not (Test-Path -LiteralPath $src)) { $failed += "missing-src: $src"; continue }
  if (Test-Path -LiteralPath $dest) { $skip += 1; continue }
  try {
    $img = [System.Drawing.Image]::FromFile($src)
    $ratio = [Math]::Min(1.0, $maxWidth / $img.Width)
    $w = [Math]::Max(1, [int][Math]::Round($img.Width * $ratio))
    $h = [Math]::Max(1, [int][Math]::Round($img.Height * $ratio))
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $graphics = [System.Drawing.Graphics]::FromImage($bmp)
    # White background for transparent PNG files saved as JPEG.
    $graphics.Clear([System.Drawing.Color]::White)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.DrawImage($img, 0, 0, $w, $h)
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
    $encoderParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $encoderParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]78)
    $bmp.Save($dest, $codec, $encoderParams)
    $graphics.Dispose()
    $bmp.Dispose()
    $img.Dispose()
    $ok += 1
  } catch {
    $failed += "convert-failed: $src"
  }
}

@{ ok = $ok; skip = $skip; failed = $failed } | ConvertTo-Json -Depth 4 -Compress
