param([ValidateRange(3,6)][int]$Count=3,[int]$Kbps=0,[int]$Loss=0,[int]$Delay=0,[string]$Server="$PSScriptRoot/../target/server2")
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$lab=New-Item -ItemType Directory -Path "$root/target/call-lab-$([guid]::NewGuid())"
Copy-Item "$root/ui/calls.js" $lab
Copy-Item "$PSScriptRoot/calls-lab.html" "$lab/lab.html"
$env:PIM_COUNT=$Count
$env:PIM_KBPS=$Kbps
$env:PIM_LOSS=$Loss
$env:PIM_DELAY=$Delay
$env:PIM_LAB=$lab.FullName
$env:PIM_PORT=Get-Random -Minimum 30000 -Maximum 48000
$test=Start-Process cargo -ArgumentList @('test','--offline','--release','browser_lab','--','--ignored','--nocapture') -WorkingDirectory $Server -WindowStyle Hidden -RedirectStandardOutput "$lab/out" -RedirectStandardError "$lab/err" -PassThru
for($i=0;$i -lt 240 -and !$test.HasExited;$i++){
 if(Select-String -Quiet 'LAB READY' "$lab/out"){break}
 Start-Sleep -Milliseconds 250
}
if($test.HasExited){Get-Content "$lab/err";throw 'Ошибка запуска'}
$chrome=Start-Process 'C:/Program Files/Google/Chrome/Application/chrome.exe' -WindowStyle Hidden -ArgumentList @('--headless=new','--no-first-run','--allow-loopback-in-peer-connection','--disable-background-networking','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required',"--user-data-dir=`"$lab/profile`"","http://127.0.0.1:$env:PIM_PORT/") -PassThru
try{$test.WaitForExit(95000)|Out-Null;Get-Content "$lab/out";Get-Content "$lab/err" -Tail 10
 if(!(Select-String -Quiet 'RESULT .*PASS' "$lab/out")){throw 'Не прошла проверка WebRTC'}
}finally{if(!$chrome.HasExited){$chrome.Kill($true)}}
