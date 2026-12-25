# Prosty lokalny serwer plikow statycznych (bez Node'a i Pythona).
# Uzycie: powershell -ExecutionPolicy Bypass -File tools\serve.ps1 [-Port 8123] [-Open]
param([int]$Port = 8123, [switch]$Open)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$rootPrefix = $root.TrimEnd('\') + '\'
$mime = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'
  '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.ico' = 'image/x-icon'
  '.md' = 'text/plain; charset=utf-8'; '.txt' = 'text/plain; charset=utf-8'
}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "GRAFIT dziala na http://localhost:$Port/  (Ctrl+C konczy)"
if ($Open) { Start-Process "http://localhost:$Port/" }

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $res = $ctx.Response
    try {
      $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
      if ($rel -eq '') { $rel = 'index.html' }
      $full = [IO.Path]::GetFullPath((Join-Path $root $rel))
      # Nie wychodzimy poza katalog gry.
      $inside = $full.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)
      if ($inside -and [IO.Directory]::Exists($full)) { $full = Join-Path $full 'index.html' }
      if ($inside -and [IO.File]::Exists($full)) {
        $bytes = [IO.File]::ReadAllBytes($full)
        $type = $mime[[IO.Path]::GetExtension($full).ToLowerInvariant()]
        if (-not $type) { $type = 'application/octet-stream' }
        $res.ContentType = $type
        $res.Headers.Add('Cache-Control', 'no-store')
      } else {
        $res.StatusCode = 404
        $bytes = [Text.Encoding]::UTF8.GetBytes('404')
        $res.ContentType = 'text/plain'
      }
      $res.ContentLength64 = $bytes.Length
      if ($ctx.Request.HttpMethod -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
    } catch {
      # Przegladarka zerwala polaczenie - serwer dziala dalej.
    } finally {
      try { $res.Close() } catch { }
    }
  }
} finally {
  $listener.Stop()
}
