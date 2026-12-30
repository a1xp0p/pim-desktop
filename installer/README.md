# Сборка установщика Windows x64

Для PIM 0.8.18 использован Inno Setup 6.7.4 с русским языковым файлом. Сборка выполняется из корня проекта после получения подмодуля tinyasr. Для локальной проверки в PowerShell укажите путь к ISCC.exe и папку исходников mcp-1c-rust тега v2.9.0. В комплект входит официальный сервер без расширений 1С.

```powershell
$ErrorActionPreference = 'Stop'
$v = '0.8.18'
$dir = "dist/$v"
New-Item -ItemType Directory -Force $dir | Out-Null
cargo build --release --locked
if ($LASTEXITCODE) { throw 'Ошибка сборки PIM' }
Copy-Item target/release/pim.exe "$dir/pim.exe"
Invoke-WebRequest https://github.com/a1xp0p/mcp-1c-rust/releases/download/v2.9.0/mcp-1c-rust.exe -OutFile "$dir/mcp-1c-rust.exe"
if ((Get-FileHash "$dir/mcp-1c-rust.exe").Hash -ne '580cd01ce955e8868f6407ccde18f950900dc7927a7fa990a86b7c6089a3370d') { throw 'SHA-256 MCP' }
$src = '../mcp-1c-rust'
Get-Content installer/NOTICE-header.txt,"$src/LICENSE","$src/THIRD_PARTY_NOTICES.md",vendor/tinyasr/LICENSE | Set-Content "$dir/NOTICE.txt" -Encoding UTF8
ISCC.exe "/DVersion=$v" installer/pim.iss
```

Установщик работает для текущей учётной записи Windows. Для автоматической проверки используйте отдельную тестовую машину, ключи /VERYSILENT /NORESTART и /DIR с пустой папкой. Сравните SHA-256 обоих EXE и NOTICE.txt с исходными файлами. Допустимы также pim-initial.json и два файла деинсталлятора unins000.exe и unins000.dat. При первом запуске PIM применяет только четыре числовых параметра к новому профилю. Деинсталлятор оставляет данные пользователя и настройки MCP на месте.

Для ZIP используйте только pim.exe, mcp-1c-rust.exe и NOTICE.txt. Для публикации дополнительно действуют [правила выпуска](../AGENTS.md). Сборка установщика не создаёт подпись обновления и не публикует выпуск.
