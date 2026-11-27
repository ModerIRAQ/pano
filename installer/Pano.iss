#define MyAppName "Pano"
#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
#define MyAppPublisher "Pano"
#define MyAppExeName "Pano.exe"
#ifndef PublishDir
  #define PublishDir "..\release\win-unpacked"
#endif

[Setup]
AppId={{B0B5D82E-4BCF-4AAF-ACB1-95C7C59BDDB3}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
VersionInfoVersion={#MyAppVersion}.0
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} Setup
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoCopyright=Copyright (C) ModerIRAQ
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
UninstallDisplayIcon={app}\{#MyAppExeName}
OutputDir=..\dist
OutputBaseFilename={#MyAppName}-Setup-{#MyAppVersion}-win-x64
SetupIconFile=..\build\icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
UsePreviousAppDir=no
UsePreviousGroup=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "*.pdb"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[Code]
var
  LegacyInstallDir: String;

function DetectLegacyInstallDir: String;
var
  Loc: String;
begin
  Result := '';
  if RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{B0B5D82E-4BCF-4AAF-ACB1-95C7C59BDDB3}_is1', 'InstallLocation', Loc) or
     RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{B0B5D82E-4BCF-4AAF-ACB1-95C7C59BDDB3}_is1', 'InstallLocation', Loc) then
  begin
    Loc := RemoveBackslash(Trim(Loc));
    if (Loc <> '') and (CompareText(ExtractFileName(Loc), 'Pano') <> 0) then
      Result := Loc;
  end;
  if Result = '' then
  begin
    Loc := RemoveBackslash(ExpandConstant('{autopf}\Superdev'));
    if FileExists(Loc + '\unins000.exe') or FileExists(Loc + '\Superdev.exe') then
      Result := Loc;
  end;
end;

function InitializeSetup(): Boolean;
begin
  LegacyInstallDir := DetectLegacyInstallDir;
  Result := True;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Dir: String;
begin
  if CurStep <> ssPostInstall then
    Exit;
  if (LegacyInstallDir <> '') and
     (CompareText(LegacyInstallDir, RemoveBackslash(ExpandConstant('{app}'))) <> 0) and
     (FileExists(LegacyInstallDir + '\unins000.exe') or FileExists(LegacyInstallDir + '\Superdev.exe')) then
    DelTree(LegacyInstallDir, True, True, True);
  Dir := ExpandConstant('{commonprograms}\Superdev');
  if DirExists(Dir) then
    DelTree(Dir, True, True, True);
  Dir := ExpandConstant('{userprograms}\Superdev');
  if DirExists(Dir) then
    DelTree(Dir, True, True, True);
  DeleteFile(ExpandConstant('{autodesktop}\Superdev.lnk'));
end;
