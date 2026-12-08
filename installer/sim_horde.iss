; Sim Horde for Windows: a normal installer (no admin needed). It copies the app to your user folder and adds
; Start menu and desktop shortcuts. The first start then sets up Python and PyTorch, as before.
; Built by GitHub Actions (.github/workflows/installer.yml) with Inno Setup.
#define AppVersion GetEnv("APP_VERSION")
#if AppVersion == ""
  #define AppVersion "0.3"
#endif

[Setup]
AppId={{6C1E3B52-7F0A-4E9B-9D3A-5A1F2B7C8E41}
AppName=Sim Horde
AppVersion={#AppVersion}
AppPublisher=Sim Horde
AppPublisherURL=https://sim-horde.org
DefaultDirName={localappdata}\Sim Horde
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=SimHorde-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
LicenseFile=..\LICENSE
UninstallDisplayName=Sim Horde
SetupIconFile=sim_horde.ico
UninstallDisplayIcon={app}\sim_horde.ico

[Files]
Source: "..\worker.py"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\sim_kernel.py"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\world_kernel.py"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\start_sim_horde.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\switch_gpu.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\start_helpers.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\coordinator.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "sim_horde.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Sim Horde"; Filename: "{app}\start_sim_horde.bat"; WorkingDir: "{app}"; IconFilename: "{app}\sim_horde.ico"
Name: "{userprograms}\Sim Horde - several helpers on one card"; Filename: "{app}\start_helpers.bat"; WorkingDir: "{app}"; IconFilename: "{app}\sim_horde.ico"
Name: "{userprograms}\Sim Horde - choose graphics card"; Filename: "{app}\switch_gpu.bat"; WorkingDir: "{app}"; IconFilename: "{app}\sim_horde.ico"
Name: "{userdesktop}\Sim Horde"; Filename: "{app}\start_sim_horde.bat"; WorkingDir: "{app}"; IconFilename: "{app}\sim_horde.ico"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Put a Sim Horde shortcut on the desktop"

[Run]
Filename: "{app}\start_sim_horde.bat"; WorkingDir: "{app}"; Description: "Start Sim Horde now"; Flags: postinstall nowait shellexec

[UninstallDelete]
Type: filesandordirs; Name: "{app}\horde_env"
Type: filesandordirs; Name: "{app}\pieces"
Type: filesandordirs; Name: "{app}\__pycache__"
Type: files; Name: "{app}\worker_config_*.json"
