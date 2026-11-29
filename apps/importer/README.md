# Atlas importer

Build with `pnpm --filter @atlas/importer build`. On Windows, use Node 22 or later and run these commands from the repository root.

```powershell
node apps/importer/dist/cli.js --dry-run
node apps/importer/dist/cli.js --status
```

The dry run reads history and prints counts and up to five redacted samples. The default command uploads chat memories (redacted excerpts) and saves each file cursor after all its batches are acknowledged. A first run includes the last 90 days. Afterward the importer reads appended records and rechecks rewritten files. The upload is retried with backoff and a failed batch is picked up next run.

Mint the per-PC token with the server admin CLI, `create-token --name windows-importer --scope import`. Configure from Windows PowerShell with a masked prompt.

```powershell
$atlasToken = Read-Host 'Atlas import token' -AsSecureString
[Net.NetworkCredential]::new('', $atlasToken).Password | node apps/importer/dist/cli.js configure https://your-atlas-origin
Remove-Variable atlasToken
node apps/importer/dist/cli.js install
```

Each run also sends every chat session's working folder (`POST /api/import/sessions`; once per session, again if it changes; sessions imported earlier get theirs from the start of their history file). A folder inside a git worktree is sent as the main repo folder. Atlas uses it to give project suggestions their folder location; chats in the home folder or tool folders (`.lavish`, `.claude`, scratchpads) are classified by their content instead.

`install` also registers the per-user `atlas-open:` link (HKCU\Software\Classes\atlas-open, no admin): clicking a folder or file location in Atlas shows it in File Explorer (a folder opens, a file is selected; nothing is ever run). The handler only accepts an existing local drive path. `install-links` / `uninstall-links` register or remove just the link; `uninstall` removes both.

The HTTPS origin and token are stored under `%LOCALAPPDATA%\atlas-importer\credentials` with a Windows ACL for the current account. Task Scheduler runs `Atlas Importer` hourly while that account is signed in, with a hidden launcher and no wake timer. Keep the built CLI and Node at their installed paths. Run `node apps/importer/dist/cli.js uninstall` to remove the task. This retains the local state and credentials. If Windows interrupted a run, check the PID in `run.lock` before clearing that file.
