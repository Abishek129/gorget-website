# Step 42: start the live tracker on this PC and share it with the Vercel site through ngrok.
#   powershell -ExecutionPolicy Bypass -File scripts\start-live.ps1
# Starts three programs (four with Telegram alerts) and restarts any that stops:
#   1. tracker/scripts/live.ts : scans Base and Ethereum nonstop (read-only)
#   2. tracker/scripts/feed.ts : serves the public results on 127.0.0.1:8820 (token required)
#   3. ngrok                   : public https address -> 127.0.0.1:8820 (nothing else on this PC is exposed)
#   4. tracker/scripts/alerts.ts : Telegram alert bot (Step 46), only when TELEGRAM_BOT_TOKEN is set in tracker/.env
# Keeps Windows awake while running. Ctrl+C stops them all. Logs: tracker/data/pc-logs/ (git-ignored).
# Needs: tracker/.env with TRACKER_FEED_TOKEN; ngrok signed in once (ngrok config add-authtoken ...).
# Optional in tracker/.env: NGROK_URL=https://<your-dev-domain> (otherwise ngrok uses your account's assigned domain).
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$tracker = Join-Path $root "tracker"
$logs = Join-Path $tracker "data\pc-logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
$node = (Get-Command node).Source
$ngrok = Join-Path $env:LOCALAPPDATA "ngrok\ngrok.exe"
if (-not (Test-Path $ngrok)) { throw "ngrok not found at $ngrok" }

# Read tracker/.env without printing it.
$envFile = Join-Path $tracker ".env"
$cfg = @{}
if (Test-Path $envFile) { Get-Content $envFile | Where-Object { $_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$' } | ForEach-Object { $cfg[$Matches[1]] = $Matches[2].Trim() } }
if (-not $cfg["TRACKER_FEED_TOKEN"]) { throw "TRACKER_FEED_TOKEN missing in tracker/.env" }
$port = if ($cfg["TRACKER_FEED_PORT"]) { $cfg["TRACKER_FEED_PORT"] } else { "8820" }
# --inspect=false: ngrok's local inspector would otherwise keep copies of requests (including the token header).
$ngrokArgs = @("http", "127.0.0.1:$port", "--inspect=false", "--log", (Join-Path $logs "ngrok.log"), "--log-format", "logfmt")
if ($cfg["NGROK_URL"]) { $ngrokArgs += @("--url", $cfg["NGROK_URL"]) }

Add-Type -Name Pw -Namespace GorgetLive -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[GorgetLive.Pw]::SetThreadExecutionState([uint32]"0x80000001") | Out-Null # stay awake (display may sleep)

$procs = [ordered]@{
  live  = @{ file = $node; args = @("--import", "tsx", "scripts/live.ts"); dir = $tracker; p = $null; restarts = 0 }
  feed  = @{ file = $node; args = @("--import", "tsx", "scripts/feed.ts"); dir = $tracker; p = $null; restarts = 0 }
  ngrok = @{ file = $ngrok; args = $ngrokArgs; dir = $tracker; p = $null; restarts = 0 }
}
if ($cfg["TELEGRAM_BOT_TOKEN"]) {
  $procs["alerts"] = @{ file = $node; args = @("--import", "tsx", "scripts/alerts.ts"); dir = $tracker; p = $null; restarts = 0 }
} else {
  Write-Host "Telegram alerts off (no TELEGRAM_BOT_TOKEN in tracker/.env)"
}
function Start-Part($name) {
  $x = $procs[$name]
  $out = Join-Path $logs "$name.out.log"; $err = Join-Path $logs "$name.err.log"
  $x.p = Start-Process -FilePath $x.file -ArgumentList $x.args -WorkingDirectory $x.dir -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  Write-Host ("[{0}] started {1} (pid {2})" -f (Get-Date -Format HH:mm:ss), $name, $x.p.Id)
}
function Stop-All {
  foreach ($k in $procs.Keys) { $p = $procs[$k].p; if ($p -and -not $p.HasExited) { & taskkill.exe /PID $p.Id /T /F | Out-Null } }
  [GorgetLive.Pw]::SetThreadExecutionState([uint32]"0x80000000") | Out-Null
  Write-Host "stopped live tracker, feed, ngrok and alerts; keep-awake released"
}

try {
  foreach ($k in $procs.Keys) { Start-Part $k; Start-Sleep -Seconds 2 }
  $shown = $false
  while ($true) {
    foreach ($k in $procs.Keys) {
      $x = $procs[$k]
      if ($x.p.HasExited) {
        $x.restarts++
        $wait = [Math]::Min(300, 10 * $x.restarts)
        Write-Host ("[{0}] {1} stopped (exit {2}); restarting in {3}s (restart #{4})" -f (Get-Date -Format HH:mm:ss), $k, $x.p.ExitCode, $wait, $x.restarts)
        Start-Sleep -Seconds $wait
        Start-Part $k
      }
    }
    if (-not $shown) {
      try {
        $t = Invoke-RestMethod -Uri "http://127.0.0.1:4040/api/tunnels" -TimeoutSec 3
        $url = ($t.tunnels | Select-Object -First 1).public_url
        if ($url) {
          $h = Invoke-RestMethod -Uri "$url/v1/health" -Headers @{ Authorization = "Bearer $($cfg['TRACKER_FEED_TOKEN'])"; "ngrok-skip-browser-warning" = "1" } -TimeoutSec 15
          Write-Host ("[{0}] public feed: {1}  (health ok={2}, data updated {3})" -f (Get-Date -Format HH:mm:ss), $url, $h.ok, $h.updatedAt)
          Write-Host "      set TRACKER_FEED_URL=$url in Vercel (and the same TRACKER_FEED_TOKEN)"
          $shown = $true
        }
      } catch { } # not up yet; try again next loop
    }
    Start-Sleep -Seconds 20
  }
} finally { Stop-All }
