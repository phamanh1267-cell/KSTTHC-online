$ErrorActionPreference = 'Stop'
$worker = Join-Path $PSScriptRoot 'decision-monitor-worker.js'
$node = (Get-Command node -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $PSScriptRoot 'cloud.env'))) {
  Write-Host 'THIẾU file cloud.env. Sao chép cloud.env.example thành cloud.env và điền SUPABASE_URL, SUPABASE_SECRET_KEY rồi chạy lại.' -ForegroundColor Red
  exit 1
}
$taskName = 'KSTTHC Decision Monitor'

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$worker`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Days 3650) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 2)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Rà soát quyết định công bố TTHC Ninh Bình mỗi 30 phút khi người dùng đăng nhập.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host 'Đã bật theo dõi nền. Worker chạy khi bạn đăng nhập Windows và đẩy dữ liệu lên máy chủ đám mây.'
Write-Host "Nhật ký: $(Join-Path $PSScriptRoot 'decision-monitor.log')"
