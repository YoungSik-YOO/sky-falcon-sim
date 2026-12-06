param(
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if ($Rebuild -or -not (Test-Path "dist\index.html")) {
  Write-Host "[1/2] 프로덕션 번들 빌드 중..." -ForegroundColor Cyan
  npm run build
}

$lanIp = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
  $_.InterfaceAlias -notlike '*Loopback*' -and
  $_.InterfaceAlias -notlike '*vEthernet*' -and
  $_.InterfaceAlias -notlike '*WSL*' -and
  $_.IPAddress -notlike '169.254.*'
} | Select-Object -First 1 -ExpandProperty IPAddress)

Write-Host ""
Write-Host "====================================================" -ForegroundColor Green
Write-Host "  스카이 팰컨 KF-X 3D 전투기 시뮬레이터 서버 시작" -ForegroundColor Green
Write-Host "  PC 접속 URL       : http://localhost:4173/" -ForegroundColor Yellow
if ($lanIp) {
  Write-Host "  스마트폰(Wi-Fi)   : http://${lanIp}:4173/" -ForegroundColor Yellow
}
Write-Host "  종료하려면 Ctrl+C 를 누르세요." -ForegroundColor Gray
Write-Host "====================================================" -ForegroundColor Green
Write-Host ""

npm run preview -- --host 0.0.0.0 --port 4173
