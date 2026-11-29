import { execFileSync } from 'node:child_process';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atomicJson, credentialsPath, type Credentials } from './run.js';

const TASK_NAME = 'Atlas Importer';

function powershell(script: string, vars: Record<string, string>) {
  if (process.platform !== 'win32') throw new Error('This command requires Windows.');
  const command = Buffer.from("$ErrorActionPreference = 'Stop'\n" + script, 'utf16le').toString('base64');
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    execFileSync(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      windowsHide: true,
      env: { ...process.env, ...vars },
      stdio: 'pipe',
    });
  } catch {
    throw new Error('Windows could not update the importer permissions or scheduled task.');
  }
}

export async function saveCredentials(dir: string, credentials: Credentials) {
  const path = credentialsPath(dir);
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  powershell(`
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    Set-Acl -LiteralPath $env:ATLAS_IMPORTER_CREDENTIALS_DIR -AclObject $acl
  `, { ATLAS_IMPORTER_CREDENTIALS_DIR: folder });
  await atomicJson(path, credentials);
}

const xmlEscape = (text: string) => text.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]!);

export async function installTask(dir: string, entry: string) {
  const launcher = join(dir, 'run-hidden.vbs');
  if (process.platform !== 'win32') throw new Error('This command requires Windows.');
  // wscript is a GUI executable. Its child starts with window style 0, and exit status reaches Task Scheduler.
  const command = `"${process.execPath}" "${entry}"`.replaceAll('"', '""');
  await writeFile(launcher, '\ufeffWScript.Quit CreateObject("WScript.Shell").Run("' + command + '", 0, True)\r\n', {
    encoding: 'utf16le',
  });
  powershell(`
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $first = (Get-Date).AddMinutes(1).ToString('yyyy-MM-ddTHH:mm:ss')
    $task = @"
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers><TimeTrigger><Repetition><Interval>PT1H</Interval></Repetition><StartBoundary>$first</StartBoundary></TimeTrigger></Triggers>
  <Principals><Principal id="User"><UserId>$sid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><Hidden>true</Hidden><WakeToRun>false</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings>
  <Actions Context="User"><Exec><Command>$env:ATLAS_IMPORTER_WSCRIPT</Command><Arguments>//B //Nologo "$env:ATLAS_IMPORTER_LAUNCHER"</Arguments></Exec></Actions>
</Task>
"@
    Register-ScheduledTask -TaskName $env:ATLAS_IMPORTER_TASK -Xml $task -Force | Out-Null
  `, {
    ATLAS_IMPORTER_TASK: TASK_NAME,
    ATLAS_IMPORTER_WSCRIPT: xmlEscape(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wscript.exe')),
    ATLAS_IMPORTER_LAUNCHER: xmlEscape(launcher),
  });
}

/* ------------------------------------------------------------------ LOCATIONS: atlas-open: links */

const LINK_KEY = 'HKCU:\\Software\\Classes\\atlas-open';
const vbsString = (s: string) => '"' + s.replaceAll('"', '""') + '"';

/**
 * The hidden launcher Windows runs for an atlas-open: link. It hands the URL to open-link.js in an
 * environment variable (never on a command line, so nothing in the URL is re-parsed or %expanded%) and
 * runs it with window style 0 (no console flash).
 */
export function linkLauncher(node: string, entry: string): string {
  const command = `"${node}" "${entry}"`;
  return [
    'If WScript.Arguments.Count <> 1 Then WScript.Quit 2',
    'u = WScript.Arguments(0)',
    'If Len(u) = 0 Or Len(u) > 4000 Then WScript.Quit 2',
    'Set sh = CreateObject("WScript.Shell")',
    'Set env = sh.Environment("Process")',
    'env.Item("ATLAS_OPEN_URL") = u',
    `WScript.Quit sh.Run(${vbsString(command)}, 0, False)`,
    '',
  ].join('\r\n');
}

/** Registers the per-user atlas-open: URL protocol (HKCU, no admin) with the hidden launcher. */
export async function installLinks(dir: string, entry: string) {
  if (process.platform !== 'win32') throw new Error('This command requires Windows.');
  await mkdir(dir, { recursive: true });
  const launcher = join(dir, 'open-link.vbs');
  await writeFile(launcher, '\ufeff' + linkLauncher(process.execPath, entry), { encoding: 'utf16le' });
  const wscript = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wscript.exe');
  powershell(`
    $k = $env:ATLAS_LINK_KEY
    New-Item -Path $k -Force | Out-Null
    Set-ItemProperty -LiteralPath $k -Name '(default)' -Value 'URL:Atlas: show in File Explorer'
    New-ItemProperty -LiteralPath $k -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
    New-Item -Path "$k\\shell\\open\\command" -Force | Out-Null
    Set-ItemProperty -LiteralPath "$k\\shell\\open\\command" -Name '(default)' -Value $env:ATLAS_LINK_COMMAND
  `, {
    ATLAS_LINK_KEY: LINK_KEY,
    ATLAS_LINK_COMMAND: `"${wscript}" //B //Nologo "${launcher}" "%1"`,
  });
}

export async function uninstallLinks(dir: string) {
  powershell(`
    if (Test-Path -LiteralPath $env:ATLAS_LINK_KEY) { Remove-Item -LiteralPath $env:ATLAS_LINK_KEY -Recurse -Force }
  `, { ATLAS_LINK_KEY: LINK_KEY });
  await unlink(join(dir, 'open-link.vbs')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export async function uninstallTask(dir: string) {
  powershell(`
    if (Get-ScheduledTask -TaskName $env:ATLAS_IMPORTER_TASK -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $env:ATLAS_IMPORTER_TASK -Confirm:$false
    }
  `, { ATLAS_IMPORTER_TASK: TASK_NAME });
  await unlink(join(dir, 'run-hidden.vbs')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
