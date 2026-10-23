$ErrorActionPreference = 'Stop'
$taskName = 'KSTTHC Decision Monitor'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host 'Đã tắt và gỡ lịch theo dõi nền.'
} else {
  Write-Host 'Lịch theo dõi nền chưa được cài.'
}
