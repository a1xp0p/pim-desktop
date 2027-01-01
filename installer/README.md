# Сборка установщика Windows x64

Для PIM 2.0.14 использован Inno Setup 6.7.4 с русским языковым файлом. Сборка выполняется из корня проекта после получения подмодуля tinyasr. Для локальной проверки в PowerShell укажите путь к ISCC.exe и папку исходников pim-1c-mcp тега v2.9.2. В комплект входит официальный сервер без расширений 1С.

```powershell
$ErrorActionPreference = 'Stop'
$v = '2.0.14'
$dir = "dist/$v"
New-Item -ItemType Directory -Force $dir | Out-Null
cargo build --release --locked
if ($LASTEXITCODE) { throw 'Ошибка сборки PIM' }
Copy-Item target/release/pim.exe "$dir/pim.exe"
$agent = "../it_man_project/pim-it-agent"
cargo build --manifest-path "$agent/Cargo.toml" --release --locked
if ($LASTEXITCODE) { throw "Ошибка сборки агента" }
Copy-Item "$agent/target/release/pim-it-agent.exe" "$dir/pim-it-agent.exe"
Invoke-WebRequest https://github.com/a1xp0p/pim-1c-mcp/releases/download/v2.9.2/pim-1c-mcp.exe -OutFile "$dir/pim-1c-mcp.exe"
if ((Get-FileHash "$dir/pim-1c-mcp.exe").Hash -ne '8e6c68cbcaec65d65b64286de33f45dcdaac63e6d18e716516c90342877cfa5d') { throw 'SHA-256 MCP' }
$src = '../pim-1c-mcp_project'
Get-Content installer/NOTICE-header.txt,"$src/LICENSE","$src/THIRD_PARTY_NOTICES.md",vendor/tinyasr/LICENSE,telegram/LICENSE-Flowseal | Set-Content "$dir/NOTICE.txt" -Encoding UTF8
ISCC.exe "/DVersion=$v" installer/pim.iss
```

Установщик работает для текущей учётной записи Windows. Для автоматической проверки используйте отдельную тестовую машину, ключи /VERYSILENT /NORESTART и /DIR с пустой папкой. Проверьте установку по умолчанию и варианты /TASKS="", /TASKS="onec", /TASKS="itagent", /TASKS="onec,itagent". Для выбранных компонентов проверьте ярлыки с аргументом -gui. Сравните SHA-256 установленных EXE и NOTICE.txt с исходными файлами. Допустимы также два файла деинсталлятора unins000.exe и unins000.dat. Проверьте, что при чистой установке файл pim-initial.json не создаётся. Деинсталлятор оставляет данные пользователя и настройки MCP на месте.

Для ZIP используйте только pim.exe, pim-1c-mcp.exe, pim-it-agent.exe и NOTICE.txt. Для публикации дополнительно действуют [правила выпуска](../AGENTS.md). Сборка установщика не создаёт подпись обновления и не публикует выпуск.
