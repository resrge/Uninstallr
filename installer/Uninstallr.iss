; Uninstallr per-user installer. Compile through build-installer.cmd.
; Requires Inno Setup 7.0 or newer. Versions and paths are passed by the builder.
; Keep AppId unchanged across releases so upgrades share the installed identity.

#if Ver < 0x07000000
  #error This installer requires Inno Setup 7.0 or newer for native x64 Setup and HANDLE support.
#endif

#ifndef AppVersion
  #define AppVersion "0.1.0-alpha.5"
#endif
#ifndef AppVersionNumeric
  #define AppVersionNumeric "0.1.0.5"
#endif
#ifndef SourceDir
  #define SourceDir AddBackslash(SourcePath) + "..\dist\Uninstallr-win32-x64"
#endif
#ifndef OutputDir
  #define OutputDir AddBackslash(SourcePath) + "..\dist\installer"
#endif
#ifndef SetupBaseName
  #define SetupBaseName "Uninstallr-" + AppVersion + "-Setup-x64"
#endif

#define AppName "Uninstallr"
#define AppExe "Uninstallr.exe"
#define AppModelId "com.uninstallr.desktop"
#define AppRunningMutex "Local\Uninstallr.DesktopRunning"
#define SetupIcon AddBackslash(SourcePath) + "..\assets\uninstallr.ico"

#if !FileExists(AddBackslash(SourceDir) + AppExe)
  #error Packaged Uninstallr.exe is missing. Run the Windows application build first.
#endif
#if !FileExists(AddBackslash(SourceDir) + "resources\app.asar")
  #error The packaged application archive is missing.
#endif
#if !FileExists(AddBackslash(SourceDir) + "resources\update-config.json")
  #error The packaged update configuration is missing. Rebuild the Windows application.
#endif
#if !FileExists(AddBackslash(SourceDir) + "resources\helper\uninstallr-helper.exe")
  #error The bundled Windows helper is missing.
#endif
#if !FileExists(SetupIcon)
  #error The Uninstallr setup icon is missing.
#endif

[Setup]
AppId={{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
VersionInfoVersion={#AppVersionNumeric}
VersionInfoProductVersion={#AppVersionNumeric}
VersionInfoProductTextVersion={#AppVersion}
AppComments=Manage installed applications and review uninstall operations.
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
UsePreviousAppDir=yes
UsePreviousGroup=yes
UsePreviousTasks=yes
DisableWelcomePage=no
DisableDirPage=auto
DisableProgramGroupPage=yes
AllowNoIcons=yes
; The initial release targets native Windows 11 x64. ARM64 is not yet validated.
; Inno 7 defaults to an x86 Setup process even with an x64 compiler or install
; mode. Select the Setup executable architecture explicitly as well.
SetupArchitecture=x64
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.22000
OutputDir={#OutputDir}
OutputBaseFilename={#SetupBaseName}
SetupIconFile={#SetupIcon}
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
UninstallLogMode=append
UninstallRestartComputer=no
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
; Application shutdown is coordinated below. Never terminate an uninstall queue.
CloseApplications=no
RestartApplications=no
RestartIfNeededByRun=no
AlwaysRestart=no
; AppMutex is deliberately handled in [Code] so an in-app updater can launch
; Setup first and then let the original application exit normally.
SetupMutex=Local\Uninstallr.SetupRunning

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; Copy the complete portable layout, including Electron license files and the
; native Rust helper. No system DLL registration.
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; AppUserModelID: "{#AppModelId}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: desktopicon; AppUserModelID: "{#AppModelId}"

[Run]
; Manual setup offers an unchecked launch checkbox. An approved in-app update
; relaunches only after the old process exited and installation succeeded.
Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: postinstall nowait skipifsilent unchecked runasoriginaluser; Check: OfferManualLaunch
Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Flags: nowait runasoriginaluser; Check: ShouldRelaunch

; No [UninstallDelete] sweep: Inno's uninstall log owns packaged files. The
; user's settings, activity history, exports, and unrelated files are retained.

[Code]
const
  ProcessSynchronize = $00100000;
  ProcessQueryLimitedInformation = $00001000;
  WaitObject0 = 0;
  WaitTimeout = 258;
  ErrorInvalidParameter = 87;
  MaximumExitWaitMs = 60000;
  ExitPollMs = 100;

var
  IsUpdateInvocation: Boolean;
  UpdateProcessHandle: HANDLE;
  UpdateProcessImage: String;
  UpdateProcessAlreadyExited: Boolean;
  UpdateWaitCompleted: Boolean;
  UpdateReadyFile: String;

{ Inno 7's HANDLE is pointer-sized. Windows DWORD and BOOL remain 32-bit in a
  64-bit process; use their built-in API types, not NativeUInt for every field.
  String is the Unicode buffer for the W entry point. The stdcall annotation is
  accepted but ignored for x64, which has one Windows calling convention. }
function WinOpenProcess(DesiredAccess: DWORD; InheritHandle: BOOL;
  ProcessId: DWORD): HANDLE;
  external 'OpenProcess@kernel32.dll stdcall';
function WinWaitForSingleObject(ProcessHandle: HANDLE; Milliseconds: DWORD): DWORD;
  external 'WaitForSingleObject@kernel32.dll stdcall';
function WinCloseHandle(ProcessHandle: HANDLE): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';
function WinQueryFullProcessImageName(Process: HANDLE; Flags: DWORD;
  Buffer: String; var BufferSize: DWORD): BOOL;
  external 'QueryFullProcessImageNameW@kernel32.dll stdcall';

function HasExactSwitch(const Name: String): Boolean;
var
  Index: Integer;
begin
  Result := False;
  for Index := 1 to ParamCount do
    if CompareText(ParamStr(Index), '/' + Name) = 0 then
    begin
      Result := True;
      Exit;
    end;
end;

function ShowStartupError(const MessageText: String): Boolean;
begin
  Log(MessageText);
  SuppressibleMsgBox(MessageText, mbError, MB_OK, IDOK);
  Result := False;
end;

function InitializeSetup: Boolean;
var
  RawPid: String;
  ParsedPid: UInt64;
  ProcessId: DWORD;
  ErrorCode: DWORD;
  ImageLength: DWORD;
begin
  Result := True;
  UpdateProcessHandle := 0;
  UpdateProcessAlreadyExited := False;
  UpdateWaitCompleted := False;
  RawPid := ExpandConstant('{param:UPDATEPID|}');
  IsUpdateInvocation := RawPid <> '';
  if not IsUpdateInvocation then
    Exit;

  { A process ID is a DWORD, not a pointer or signed Integer. Inno 7 provides
    unsigned parsing so every valid DWORD PID can be checked without truncation. }
  ParsedPid := StrToUInt64Def(RawPid, 0);
  if (ParsedPid = 0) or (ParsedPid > 4294967295) or
    (UIntToStr(ParsedPid) <> RawPid) then
  begin
    Result := ShowStartupError('Invalid updater process identity. Close Uninstallr and start Setup normally.');
    Exit;
  end;
  ProcessId := ParsedPid;

  { Capture the original process handle now, before the application quits.
    Waiting on this handle later cannot follow a reused process ID. }
  UpdateProcessHandle := WinOpenProcess(
    ProcessSynchronize or ProcessQueryLimitedInformation, False, ProcessId);
  if UpdateProcessHandle = 0 then
  begin
    ErrorCode := DLLGetLastError;
    if ErrorCode = ErrorInvalidParameter then
      Result := ShowStartupError('Uninstallr closed before Setup could verify the update. Start Uninstallr and try again, or run Setup manually.')
    else
      Result := ShowStartupError('Setup could not verify the updater process. Close Uninstallr and start Setup normally. Windows error: ' + UIntToStr(ErrorCode));
    Exit;
  end;

  ImageLength := 32768;
  SetLength(UpdateProcessImage, ImageLength);
  if not WinQueryFullProcessImageName(UpdateProcessHandle, 0,
    UpdateProcessImage, ImageLength) then
  begin
    Result := ShowStartupError('Setup could not verify the updater application path. Close Uninstallr and start Setup normally.');
    Exit;
  end;
  SetLength(UpdateProcessImage, ImageLength);
  if CompareText(ExtractFileName(UpdateProcessImage), '{#AppExe}') <> 0 then
  begin
    Result := ShowStartupError('The updater process is not Uninstallr. Start Setup normally.');
    Exit;
  end;

  { Verify that Setup received an acknowledgement path. The acknowledgement
    itself is delayed until PrepareToInstall has verified the install folder. }
  UpdateReadyFile := ExpandConstant('{param:UPDATEACK|}');
  if UpdateReadyFile = '' then
    Result := ShowStartupError('The updater handshake is missing. Restart the update from Uninstallr.');
end;

function UpdateProcessExited: Boolean;
begin
  Result := UpdateProcessAlreadyExited;
  if UpdateProcessHandle <> 0 then
    Result := WinWaitForSingleObject(UpdateProcessHandle, 0) = WaitObject0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Waited: Integer;
  WaitResult: DWORD;
begin
  Result := '';
  NeedsRestart := False;
  if not IsUpdateInvocation then
  begin
    if CheckForMutexes('{#AppRunningMutex}') then
      Result := 'Uninstallr is still running. Finish or cancel its current uninstall operation, close Uninstallr, and then retry Setup.';
    Exit;
  end;

  if (UpdateProcessImage <> '') and
    (CompareText(UpdateProcessImage, ExpandConstant('{app}\{#AppExe}')) <> 0) then
  begin
    Result := 'The selected installation folder does not match the running Uninstallr application. Start the update again from that application.';
    Exit;
  end;

  { The old app must not quit until Setup has passed initialization and
    verified its target installation path. Acknowledge at the final handoff,
    then wait for that process to exit. Silent Setup errors before this point
    will leave Electron open and visible instead of appearing to do nothing. }
  if not SaveStringToFile(UpdateReadyFile,
    'READY:' + ExpandConstant('{param:UPDATEPID|}'), False) then
  begin
    Result := 'Setup could not confirm it is ready to update. Check the update log and try again.';
    Exit;
  end;

  Waited := 0;
  while Waited < MaximumExitWaitMs do
  begin
    if UpdateProcessHandle <> 0 then
    begin
      WaitResult := WinWaitForSingleObject(UpdateProcessHandle, 0);
      if (WaitResult <> WaitObject0) and (WaitResult <> WaitTimeout) then
      begin
        Result := 'Setup could not verify that Uninstallr exited. No application was forcibly closed. Close it and run Setup normally.';
        Exit;
      end;
    end;
    if UpdateProcessExited and not CheckForMutexes('{#AppRunningMutex}') then
    begin
      UpdateWaitCompleted := True;
      Exit;
    end;
    Sleep(ExitPollMs);
    Waited := Waited + ExitPollMs;
  end;
  Result := 'Uninstallr did not finish closing within 60 seconds. Setup stopped without terminating it. Finish any active operation, close Uninstallr, and run Setup again.';
end;

function OfferManualLaunch: Boolean;
begin
  Result := not IsUpdateInvocation;
end;

function ShouldRelaunch: Boolean;
begin
  Result := IsUpdateInvocation and UpdateWaitCompleted and HasExactSwitch('RELAUNCH');
end;

function InitializeUninstall: Boolean;
begin
  Result := not CheckForMutexes('{#AppRunningMutex}');
  if not Result then
  begin
    Log('Uninstallr must finish closing before its own uninstaller can run.');
    SuppressibleMsgBox('Uninstallr is still running. Finish or cancel its current operation, close the application, and then run this uninstaller again.', mbInformation, MB_OK, IDOK);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  LegacyRuntime: String;
begin
  { Remove only the former bundled helper runtime, and only after successful
    installation. Keeping it until ssDone preserves the old helper if Setup
    fails or rolls back before the Rust replacement is installed. DelTree
    removes reparse points without traversing their targets. }
  if CurStep <> ssDone then
    Exit;
  LegacyRuntime := ExpandConstant('{app}\resources\helper\_internal');
  if DirExists(LegacyRuntime) then
  begin
    if DelTree(LegacyRuntime, True, True, True) then
      Log('Removed the obsolete bundled Python helper runtime.')
    else
      Log('The Rust upgrade succeeded, but some obsolete Python runtime files could not be removed: ' + LegacyRuntime);
  end;
end;

procedure DeinitializeSetup;
begin
  if UpdateProcessHandle <> 0 then
  begin
    WinCloseHandle(UpdateProcessHandle);
    UpdateProcessHandle := 0;
  end;
end;
