param(
    [ValidateSet('install', 'terminal', 'workflow')]
    [string]$App = 'install'
)

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
$electronPath = Join-Path $workspace 'node_modules\electron\dist\electron.exe'
$entries = @{
    terminal = 'index.js'
    workflow = 'workflow-app.js'
}

if ($App -eq 'install') {
    $shell = New-Object -ComObject WScript.Shell
    $powerShellPath = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shortcuts = @{
        terminal = 'myterminal.lnk'
        workflow = 'myterminal-workflow.lnk'
    }
    foreach ($kind in $shortcuts.Keys) {
        $linkPath = Join-Path $workspace $shortcuts[$kind]
        $link = $shell.CreateShortcut($linkPath)
        $link.TargetPath = $powerShellPath
        $link.Arguments = '-NoLogo -NoProfile -WindowStyle Hidden -File "{0}" -App {1}' -f $PSCommandPath, $kind
        $link.WorkingDirectory = $workspace
        $link.IconLocation = "$electronPath,0"
        $link.Description = "Build and open myterminal $kind"
        $link.Save()
        Write-Output $linkPath
    }
    return
}

$runsRoot = Join-Path $workspace 'out\shortcuts'
$runPath = $null
$buildLog = $null
try {
    Set-Location -LiteralPath $workspace
    if (!(Test-Path -LiteralPath $electronPath -PathType Leaf)) {
        throw 'Project dependencies are missing. Run npm ci in the myterminal folder, then try again.'
    }

    $runPath = Join-Path $runsRoot "$App-$([Guid]::NewGuid().ToString('N'))"
    [void][IO.Directory]::CreateDirectory($runPath)
    $outputPath = Join-Path $runPath 'out'
    $buildLog = Join-Path $runPath 'build.log'
    try {
        # npm can write warnings to stderr even when the build succeeds.
        $ErrorActionPreference = 'Continue'
        & npm.cmd run build -- --outDir $outputPath *> $buildLog
        $buildExitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = 'Stop'
    }
    if ($buildExitCode -ne 0) {
        throw "Build failed (exit code $buildExitCode)."
    }

    if ($App -eq 'terminal') {
        # The unpackaged assistant reads its manual relative to the build.
        $docsPath = Join-Path $runPath 'docs'
        [void][IO.Directory]::CreateDirectory($docsPath)
        Copy-Item -LiteralPath (Join-Path $workspace 'docs\ASSISTANT.md') -Destination $docsPath
    }

    Remove-Item -LiteralPath Env:\ELECTRON_RENDERER_URL, Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $entry = Join-Path (Join-Path $outputPath 'main') $entries[$App]
    $process = Start-Process -FilePath $electronPath -ArgumentList ('"{0}"' -f $entry) -WorkingDirectory $workspace -WindowStyle Normal -PassThru
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) {
        throw "myterminal $App closed with exit code $($process.ExitCode)."
    }
} catch {
    $message = $_.Exception.Message
    if ($buildLog -and (Test-Path -LiteralPath $buildLog -PathType Leaf)) {
        $savedLog = "$runPath.log"
        Copy-Item -LiteralPath $buildLog -Destination $savedLog
        $message += [Environment]::NewLine + $savedLog
    }
    Add-Type -AssemblyName System.Windows.Forms
    [void][System.Windows.Forms.MessageBox]::Show($message, 'myterminal', 'OK', 'Error')
    exit 1
} finally {
    if ($runPath -and (Test-Path -LiteralPath $runPath -PathType Container)) {
        $target = (Resolve-Path -LiteralPath $runPath).ProviderPath
        $parent = (Resolve-Path -LiteralPath $runsRoot).ProviderPath
        if ((Split-Path -Path $target -Parent) -eq $parent -and $parent.StartsWith("$workspace\", [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
