#ifndef Version
  #error Передайте номер сборки через /DVersion
#endif
#define Bin "..\dist\" + Version
[Setup]
AppId=com.a1xp0p.pim.desktop
AppName=PIM Desktop
AppVersion={#Version}
VersionInfoVersion={#Version}.0
AppPublisher=a1xp0p
AppPublisherURL=https://github.com/a1xp0p/pim-desktop
DefaultDirName={localappdata}\Programs\PIM
DisableDirPage=no
DefaultGroupName=PIM
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
SetupIconFile=..\icons\icon.ico
UninstallDisplayIcon={app}\pim.exe
OutputDir={#Bin}
OutputBaseFilename=pim-{#Version}-windows-x64-setup
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=no
RestartApplications=no
UsePreviousTasks=no
[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
[Tasks]
Name: "onec"; Description: "Установить pim-1c-mcp для доступа к 1С"; GroupDescription: "Дополнительные компоненты:"
Name: "itagent"; Description: "Установить pim-it-agent для работы с ИТ инфраструктурой"; GroupDescription: "Дополнительные компоненты:"; Flags: unchecked
Name: "desktopicon"; Description: "Создать ярлык PIM на рабочем столе"; Flags: unchecked
Name: "startup"; Description: "Запускать PIM при входе в Windows"; Flags: unchecked
[Files]
Source: "{#Bin}\pim.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Bin}\pim-1c-mcp.exe"; DestDir: "{app}"; Tasks: onec; Flags: ignoreversion
Source: "{#Bin}\pim-it-agent.exe"; DestDir: "{app}"; Tasks: itagent; Flags: ignoreversion
Source: "{#Bin}\NOTICE.txt"; DestDir: "{app}"; Flags: ignoreversion
[Icons]
Name: "{group}\PIM"; Filename: "{app}\pim.exe"
Name: "{group}\Настройки 1С"; Filename: "{app}\pim-1c-mcp.exe"; Parameters: "-gui"; Tasks: onec
Name: "{group}\PIM IT Agent"; Filename: "{app}\pim-it-agent.exe"; Parameters: "-gui"; Tasks: itagent
Name: "{userdesktop}\PIM"; Filename: "{app}\pim.exe"; Tasks: desktopicon
Name: "{userstartup}\PIM"; Filename: "{app}\pim.exe"; Tasks: startup
[Run]
Filename: "{app}\pim-1c-mcp.exe"; Parameters: "-gui"; Description: "Открыть настройки подключения к 1С"; Tasks: onec; Flags: postinstall nowait skipifsilent unchecked
Filename: "{app}\pim-it-agent.exe"; Parameters: "-gui"; Description: "Открыть PIM IT Agent"; Tasks: itagent; Flags: postinstall nowait skipifsilent unchecked
Filename: "{app}\pim.exe"; Description: "Запустить PIM"; Flags: postinstall nowait skipifsilent
