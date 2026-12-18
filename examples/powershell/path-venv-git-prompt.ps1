# A PowerShell prompt with the folder, the active Python environment and the Git branch:
#
#    ~\..\mozaik (.venv) git(main +2 -1 *3) >>
#
# +2 commits to push, -1 to pull, *3 changed files, no-upstream when the branch is not
# published. The numbers are as of the last fetch: the prompt never touches the network.
# git runs once per prompt, only inside a repository.
# Also: Tab completes git branches, and ls is compact.
# PowerShell 7 and 5.1 (no ls colors there). ASCII only.
#
# Mozaik: Workspace Settings -> Terminal -> PowerShell prompt -> choose this file (or a copy
# you changed). New PowerShell terminals run it after your profile.
# Other terminals: add  . "C:\path\to\path-venv-git-prompt.ps1"  to your $PROFILE.

$PromptEscape = [char]27
function Get-PromptColor([string]$Hex) {
    $r = [Convert]::ToInt32($Hex.Substring(1, 2), 16)
    $g = [Convert]::ToInt32($Hex.Substring(3, 2), 16)
    $b = [Convert]::ToInt32($Hex.Substring(5, 2), 16)
    "$PromptEscape[38;2;${r};${g};${b}m"
}
$PromptColors = @{
    Path   = Get-PromptColor '#56B6C2'
    Venv   = Get-PromptColor '#9E7EFF'
    Git    = Get-PromptColor '#E8CC97'
    Branch = Get-PromptColor '#56B6C2'
    Mark   = Get-PromptColor '#FFE082'
    Ahead  = Get-PromptColor '#98C379'
    Behind = Get-PromptColor '#E06C75'
    Dirty  = Get-PromptColor '#E5C07B'
    Dir    = Get-PromptColor '#61AFEF'
    Reset  = "$PromptEscape[0m"
}
# U+276F twice; replace with '>>' if your font lacks it.
$PromptMark = [string][char]0x276F * 2

$PromptHasGit = [bool](Get-Command git -CommandType Application -ErrorAction SilentlyContinue)

# The environment is shown here, so venv's Activate.ps1 should not add its own "(name)".
$env:VIRTUAL_ENV_DISABLE_PROMPT = '1'

# The root (or ~), then ".." for the folders in between and the current folder.
function Get-PromptPath {
    $location = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($location.Provider.Name -ne 'FileSystem') { return $location.Path }
    $path = $location.ProviderPath
    if ($path.Length -gt [IO.Path]::GetPathRoot($path).Length) { $path = $path.TrimEnd('\', '/') }
    $separator = [IO.Path]::DirectorySeparatorChar
    $home_ = $HOME.TrimEnd('\', '/')
    if ($path -eq $home_) { return '~' }
    if ($path.StartsWith($home_ + $separator, [StringComparison]::OrdinalIgnoreCase)) {
        $root = '~'
        $rest = $path.Substring($home_.Length + 1)
    } else {
        $root = [IO.Path]::GetPathRoot($path).TrimEnd('\', '/')
        $rest = $path.Substring([IO.Path]::GetPathRoot($path).Length)
        if (-not $rest) { return [IO.Path]::GetPathRoot($path) }
    }
    $parts = $rest.Split([char[]]@('\', '/'), [StringSplitOptions]::RemoveEmptyEntries)
    if ($parts.Count -le 1) { return "$root$separator$rest" }
    "$root$separator..$separator$($parts[-1])"
}

# The active virtual environment or Conda environment, or nothing.
function Get-PromptVenv {
    if ($env:VIRTUAL_ENV) { return Split-Path -Leaf $env:VIRTUAL_ENV }
    if ($env:CONDA_DEFAULT_ENV) { return $env:CONDA_DEFAULT_ENV }
}

# The branch (or a short commit when detached) of the repository around the folder.
function Get-PromptBranch {
    $location = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($location.Provider.Name -ne 'FileSystem') { return }
    $folder = $location.ProviderPath
    while ($folder) {
        $dotGit = Join-Path $folder '.git'
        if (Test-Path -LiteralPath $dotGit -PathType Container) {
            $gitDir = $dotGit
        } elseif (Test-Path -LiteralPath $dotGit -PathType Leaf) {
            # Worktrees and submodules: ".git" is a file naming the real folder.
            $line = Get-Content -LiteralPath $dotGit -TotalCount 1 -ErrorAction SilentlyContinue
            if ($line -notmatch '^gitdir:\s*(.+)$') { return }
            $gitDir = $Matches[1].Trim()
            if (-not [IO.Path]::IsPathRooted($gitDir)) { $gitDir = Join-Path $folder $gitDir }
        }
        if ($gitDir) {
            $head = Get-Content -LiteralPath (Join-Path $gitDir 'HEAD') -TotalCount 1 -ErrorAction SilentlyContinue
            if ($head -match '^ref:\s*refs/heads/(.+)$') { return $Matches[1] }
            if ($head -match '^[0-9a-f]{7,}') { return $head.Substring(0, 7) }
            return
        }
        $folder = Split-Path -Parent $folder
    }
}

# " +2 -1 *3": to push, to pull, changed files (one git process).
function Get-PromptGitDetail {
    if (-not $PromptHasGit) { return }
    $lines = git --no-optional-locks status --porcelain=v2 --branch 2>$null
    if ($LASTEXITCODE -ne 0) { return }
    $c = $PromptColors
    $out = ''; $tracked = $false; $detached = $false; $changed = 0
    foreach ($line in $lines) {
        if ($line -match '^# branch\.ab \+(\d+) -(\d+)') {
            if ($Matches[1] -ne '0') { $out += " $($c.Ahead)+$($Matches[1])" }
            if ($Matches[2] -ne '0') { $out += " $($c.Behind)-$($Matches[2])" }
        } elseif ($line -match '^# branch\.upstream') { $tracked = $true
        } elseif ($line -match '^# branch\.head \(detached\)') { $detached = $true
        } elseif ($line -notmatch '^#') { $changed++ }
    }
    if (-not $tracked -and -not $detached) { $out += " $($c.Behind)no-upstream" }
    if ($changed) { $out += " $($c.Dirty)*$changed" }
    $out
}

function global:prompt {
    $exitCode = $global:LASTEXITCODE
    $c = $PromptColors
    $text = "$($c.Path) $(Get-PromptPath) "
    $venv = Get-PromptVenv
    if ($venv) { $text += "$($c.Venv)($venv) " }
    $branch = Get-PromptBranch
    if ($branch) { $text += "$($c.Git)git($($c.Branch)$branch$(Get-PromptGitDetail)$($c.Git)) " }
    $text += "$($c.Mark)$PromptMark$($c.Reset) "
    $global:LASTEXITCODE = $exitCode
    $text
}

# Tab after git checkout/merge/... lists branches (checkout and switch add remote-only
# ones; git then creates the local branch) in a menu, like bash.
Register-ArgumentCompleter -Native -CommandName git -ScriptBlock {
    param($word, $ast, $cursor)
    $words = @($ast.CommandElements | Select-Object -Skip 1 | ForEach-Object { "$_" })
    if ($word -and $words.Count -and $words[-1] -eq $word) {
        $words = if ($words.Count -gt 1) { @($words[0..($words.Count - 2)]) } else { @() }
    }
    $sub = $words | Where-Object { $_ -notlike '-*' } | Select-Object -First 1
    if ($words.Count -and $words[-1] -in '-b', '-B', '-c', '-C') { return }
    if ($word -like '-*') { return }
    if (-not $sub) {
        $names = 'add branch checkout commit diff fetch log merge pull push rebase reset show stash status switch' -split ' '
    } elseif ($sub -in 'checkout', 'switch', 'merge', 'rebase', 'branch', 'diff', 'log', 'show', 'reset', 'cherry-pick') {
        $remotes = @(git remote 2>$null)
        $local = @(git for-each-ref --format='%(refname:short)' refs/heads 2>$null)
        $remote = @(git for-each-ref --format='%(refname:short)' refs/remotes 2>$null |
            Where-Object { $remotes -notcontains $_ -and $_ -notmatch '/HEAD$' })
        if ($sub -in 'checkout', 'switch') {
            $remote = @($remote | ForEach-Object { $_ -replace '^[^/]+/' } | Where-Object { $local -notcontains $_ })
        }
        $names = @($local) + @($remote) | Sort-Object -Unique
    } else { return }
    foreach ($name in $names) {
        if ($name.StartsWith($word, [StringComparison]::OrdinalIgnoreCase)) {
            [System.Management.Automation.CompletionResult]::new($name, $name, 'ParameterValue', $name)
        }
    }
}
if (Get-Command Set-PSReadLineKeyHandler -ErrorAction SilentlyContinue) {
    Set-PSReadLineKeyHandler -Key Tab -Function MenuComplete
}

# ls in compact columns (objects when piped). ll: long listing with hidden files.
if ($PSStyle) { $PSStyle.FileInfo.Directory = $PromptColors.Dir }
function global:Get-PromptList {
    $items = Get-ChildItem @args
    if ($MyInvocation.PipelinePosition -lt $MyInvocation.PipelineLength) { return $items }
    $items | Format-Wide -AutoSize -Property {
        if ($_.PSIsContainer) { "$($PromptColors.Dir)$($_.Name)$($PromptColors.Reset)" } else { $_.Name }
    }
}
function global:ll { Get-ChildItem -Force @args }
Set-Alias -Name ls -Value Get-PromptList -Option AllScope -Force
