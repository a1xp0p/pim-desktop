# Накладываем настройки на чистый шаблон cargo tauri android init.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
cargo tauri android init --ci --skip-targets-install
if ($LASTEXITCODE) { throw 'Ошибка инициализации Android' }
$app = 'gen/android/app'
$main = "$app/src/main"
$gradle = Get-Content "$app/build.gradle.kts" -Raw
if (!$gradle.Contains('com.wireguard.android')) {
    $gradle.Replace('compileSdk = 37','compileSdk = 36').Replace('dependencies {', 'dependencies {
    implementation("com.wireguard.android:tunnel:1.0.20260102")').Replace('enable = true','enable = false').Replace('targetSdk = 37','targetSdk = 35') | Set-Content "$app/build.gradle.kts" -Encoding utf8
}
$xml = Get-Content "$main/AndroidManifest.xml" -Raw
if (!$xml.Contains('ACCESS_NETWORK_STATE')) {
    $xml.Replace('<application','<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <application android:allowBackup="false"').Replace('@mipmap/ic_launcher','@drawable/pim').Replace('android:launchMode=', 'android:windowSoftInputMode="adjustResize" android:launchMode=') | Set-Content "$main/AndroidManifest.xml" -Encoding utf8
}
if (!(Select-String -Quiet -SimpleMatch 'android.permission.RECORD_AUDIO' "$main/AndroidManifest.xml")) {
    (Get-Content "$main/AndroidManifest.xml" -Raw).Replace('<application','<uses-permission android:name="android.permission.RECORD_AUDIO" />
    <application') | Set-Content "$main/AndroidManifest.xml" -Encoding utf8
}
# Служба синхронизирует чаты между телефоном и компьютером. Служебное
# уведомление обязательно и использует отдельный тихий канал.
$xml = Get-Content "$main/AndroidManifest.xml" -Raw
if (!$xml.Contains('.ChatService')) {
    $xml.Replace('<application','<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />
    <application').Replace('</application>','    <service android:name=".ChatService" android:exported="false"
            android:stopWithTask="false" android:foregroundServiceType="remoteMessaging" />
    </application>') | Set-Content "$main/AndroidManifest.xml" -Encoding utf8
}
Copy-Item android/*.kt "$main/java/ru/pim/chat/"
Copy-Item android/chat_notice.xml "$main/res/drawable/"
Copy-Item android/pim.xml "$main/res/drawable/"

# HTTP нужен API pim-server. PimPlugin перед каждым запросом проверяет VPN и привязывает соединение к нему.
(Get-Content "$app/build.gradle.kts" -Raw).Replace('["usesCleartextTraffic"] = "false"', '["usesCleartextTraffic"] = "true"') | Set-Content "$app/build.gradle.kts" -Encoding utf8

# Без явных свойств шаблон Gradle подставляет 1.0 даже при версии Cargo 0.x.
$version = [version]((cargo metadata --no-deps --format-version 1 | ConvertFrom-Json).packages[0].version)
$code = $version.Major * 1000000 + $version.Minor * 1000 + $version.Build
"tauri.android.versionCode=$code","tauri.android.versionName=$version" | Set-Content "$app/tauri.properties" -Encoding ascii
# Без фильтра APK принимает и другие ABI, у которых есть WireGuard, но нет Rust-клиента.
$gradle = Get-Content "$app/build.gradle.kts" -Raw
if (!$gradle.Contains('abiFilters.add')) {
    $gradle.Replace('defaultConfig {','defaultConfig {
        ndk { abiFilters.add("arm64-v8a") }') | Set-Content "$app/build.gradle.kts" -Encoding utf8
}
