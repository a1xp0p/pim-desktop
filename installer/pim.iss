#ifndef Version
  #error Передайте номер сборки через /DVersion
#endif
#define Bin "..\dist\" + Version
[Setup]
AppId=com.a1xp0p.pim.desktop
AppName=PIM Desktop
AppVersion={#Version}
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
Name: "desktopicon"; Description: "Создать ярлык PIM на рабочем столе"; Flags: unchecked
Name: "startup"; Description: "Запускать PIM при входе в Windows"; Flags: unchecked
[Files]
Source: "{#Bin}\pim.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Bin}\mcp-1c-rust.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Bin}\NOTICE.txt"; DestDir: "{app}"; Flags: ignoreversion
[Icons]
Name: "{group}\PIM"; Filename: "{app}\pim.exe"
Name: "{group}\Настройки 1С"; Filename: "{app}\mcp-1c-rust.exe"; Parameters: "-gui"
Name: "{userdesktop}\PIM"; Filename: "{app}\pim.exe"; Tasks: desktopicon
Name: "{userstartup}\PIM"; Filename: "{app}\pim.exe"; Tasks: startup
[Run]
Filename: "{app}\mcp-1c-rust.exe"; Parameters: "-gui"; Description: "Открыть настройки подключения к 1С"; Flags: postinstall nowait skipifsilent unchecked
Filename: "{app}\pim.exe"; Description: "Запустить PIM"; Flags: postinstall nowait skipifsilent
[UninstallDelete]
Type: files; Name: "{app}\pim-initial.json"
[Code]
var
  Options: TInputQueryWizardPage;

procedure InitializeWizard;
begin
  Options := CreateInputQueryPage(wpSelectDir, 'Начальные настройки PIM',
    'Эти значения применятся только при создании нового профиля.',
    'Настройки существующего профиля сохранятся. Параметры баз 1С задаются отдельно через ярлык «Настройки 1С».');
  Options.Add('Календарь · начало дня, час (0–23)', False);
  Options.Add('Календарь · конец дня, час (1–24)', False);
  Options.Add('Проверять почту каждые N минут (0 — вручную, максимум 1440)', False);
  Options.Add('Опрос PIM Server, секунд (1–3600)', False);
  Options.Values[0] := '8';
  Options.Values[1] := '19';
  Options.Values[2] := '5';
  Options.Values[3] := '3';
end;

function NextButtonClick(Page: Integer): Boolean;
var
  A, B, M, S, I: Integer;
begin
  Result := True;
  if Page <> Options.ID then exit;
  A := StrToIntDef(Options.Values[0], -1);
  B := StrToIntDef(Options.Values[1], -1);
  M := StrToIntDef(Options.Values[2], -1);
  S := StrToIntDef(Options.Values[3], -1);
  Result := (A >= 0) and (A < B) and (B <= 24) and (M >= 0) and (M <= 1440) and (S >= 1) and (S <= 3600);
  if not Result then
    MsgBox('Проверьте диапазоны. Начало дня должно быть раньше окончания.', mbError, MB_OK)
  else
    for I := 0 to 3 do Options.Values[I] := IntToStr(StrToInt(Options.Values[I]));
end;

procedure CurStepChanged(Step: TSetupStep);
var
  Data: AnsiString;
begin
  if Step = ssPostInstall then begin
    { В комплекте сохраняются только четыре проверенных числа, без паролей и прав. }
    Data := '[' + Options.Values[0] + ',' + Options.Values[1] + ',' + Options.Values[2] + ',' + Options.Values[3] + ']';
    if not SaveStringToFile(ExpandConstant('{app}\pim-initial.json'), Data, False) then
      RaiseException('Не удалось записать начальные настройки');
  end;
end;
