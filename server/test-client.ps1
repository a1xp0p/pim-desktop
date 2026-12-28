# Запускать в PowerShell 7 после сборки обоих проектов в режиме release.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dir = Join-Path $root ("target/chat-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$users = @{}
foreach ($name in 'one','two') {
    $salt = [guid]::NewGuid()
    $hash = [Security.Cryptography.Rfc2898DeriveBytes]::Pbkdf2('test', [Convert]::FromHexString($salt.ToString('N')), 600000, 'SHA256', 32)
    $users[$name] = @{ salt = $salt.ToString(); hash = [int[]]$hash; read = @{} }
}
@{users = $users; groups = @{}; messages = @()} | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $dir store.json) -Encoding utf8NoBOM
$log = Join-Path $dir server.log
$server = Start-Process (Join-Path $PSScriptRoot target/release/pim-server.exe) -ArgumentList 'serve 127.0.0.1:0 .' -WorkingDirectory $dir -WindowStyle Hidden -RedirectStandardOutput $log -PassThru
$previous = $env:PIM_TEST_PORT
try {
    for ($i=0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 100
        if ((Get-Content $log -Raw) -match '127\.0\.0\.1:(\d+)') { break }
    }
    if ($i -eq 50) {throw 'Сервер не запустился'}
    $env:PIM_TEST_PORT = $Matches[1]
    $client = Start-Process (Join-Path $root target/release/pim.exe) -ArgumentList '--self-test' -PassThru -WindowStyle Hidden
    if (!$client.WaitForExit(90000)) { $client.Kill(); throw 'Тайм-аут PIM' }
    $messages = (Get-Content (Join-Path $dir store.json) -Raw | ConvertFrom-Json).messages
    $messages | Select-Object seq,from,to,text
    if ($client.ExitCode -ne 0 -or $messages.Count -ne 3 -or $messages[2].from -ne 'two' -or !$messages[1].task.id -or $messages[1].task.id -ne $messages[2].task.id) {throw 'Проверка чата не пройдена'}
} finally {
    $env:PIM_TEST_PORT = $previous
    if (!$server.HasExited) { $server.Kill() }
}
