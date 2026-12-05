$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot 'decision-monitor-worker.js'
$node = (Get-Command node -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $PSScriptRoot 'cloud.env'))) {
  Write-Host 'THIẾU file cloud.env. Sao chép cloud.env.example thành cloud.env và điền SUPABASE_URL, SUPABASE_SECRET_KEY rồi chạy lại.' -ForegroundColor Red
  exit 1
}
$taskName = 'KSTTHC Decision Monitor'

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$worker`"" -WorkingDirectory $PSScriptRoot
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew

if ((Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue).State -eq 'Running') {
  Stop-ScheduledTask -TaskName $taskName
}

Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Description 'Rà soát quyết định công bố TTHC Ninh Bình theo yêu cầu.' -Force | Out-Null
Write-Host 'Đã cài tác vụ thủ công. Trong Task Scheduler, chọn KSTTHC Decision Monitor rồi bấm Run.'
Write-Host "Nhật ký: $(Join-Path $PSScriptRoot 'decision-monitor.log')"
