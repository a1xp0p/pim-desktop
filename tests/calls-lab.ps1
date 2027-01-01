param([ValidateRange(2,6)][int]$Count=3,[int]$Kbps=0,[int]$Loss=0,[int]$Delay=0,[switch]$Turn,[switch]$TurnTls,[switch]$SwitchRoute,[string]$AndroidUi,[string]$Server="$PSScriptRoot/../server")
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot/..").Path
$lab=New-Item -ItemType Directory -Path "$root/target/call-lab-$([guid]::NewGuid())"
Copy-Item "$root/ui/calls.js" $lab
if($AndroidUi){
 Get-Content "$AndroidUi/call-trace.js" -Raw -Encoding utf8 | Add-Content "$lab/calls.js" -Encoding utf8
 (Get-Content "$AndroidUi/calls.js" -Raw -Encoding utf8).Replace('function pimCalls(','function pimMobileCalls(') | Add-Content "$lab/calls.js" -Encoding utf8
}
Copy-Item "$PSScriptRoot/calls-lab.html" "$lab/lab.html"
$env:PIM_SWITCH=[int]$SwitchRoute.IsPresent
$env:PIM_TURNS=[int]$TurnTls.IsPresent
$env:PIM_TURN=if($Turn -or $TurnTls -or $SwitchRoute){Get-Random -Minimum 22000 -Maximum 29000}else{0}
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
$scheme='http'
$trust='--no-default-browser-check'
if($TurnTls){
 $scheme='https'
 $pin=(Select-String '^LAB SPKI (.+)$' "$lab/out").Matches.Groups[1].Value
 if(!$pin){throw 'Нет отпечатка временного сертификата'}
 $trust="--ignore-certificate-errors-spki-list=$pin"
}
$chrome=Start-Process 'C:/Program Files/Google/Chrome/Application/chrome.exe' -WindowStyle Hidden -ArgumentList @('--headless=new',$trust,'--no-first-run','--allow-loopback-in-peer-connection','--disable-background-networking','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required',"--user-data-dir=`"$lab/profile`"","${scheme}://127.0.0.1:$env:PIM_PORT/") -PassThru
try{$test.WaitForExit(95000)|Out-Null;Get-Content "$lab/out";Get-Content "$lab/err" -Tail 10
 if(!(Select-String -Quiet 'RESULT .*PASS' "$lab/out")){throw 'Не прошла проверка WebRTC'}
}finally{if(!$chrome.HasExited){$chrome.Kill($true)}}
