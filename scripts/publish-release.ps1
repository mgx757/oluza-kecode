# ينشر المثبّت الموقّع في mgx757/seework-releases. يستخدمه CI، ويشتغل من جهازك لو توقّع منه.
# يرفض أي مثبّت توقيعه غير صالح أو بدون ختم وقت، أو علامته ما تطابق version في package.json.
# الاستخدام: pwsh scripts/publish-release.ps1 -Tag v1.0.0 [-DryRun]
param(
    [Parameter(Mandatory)][string]$Tag,
    [string]$Installer = (Join-Path $PSScriptRoot '../.desktop-release/signed/SeeWork-Setup.exe'),
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'mgx757/seework-releases'

& (Join-Path $PSScriptRoot '../apps/desktop/verify-installer.ps1') -Installer $Installer
$exe = (Resolve-Path -LiteralPath $Installer).Path
$dir = Split-Path $exe
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
$notes = Join-Path $dir 'release-notes.md'
[IO.File]::WriteAllText("$exe.sha256", "$hash  SeeWork-Setup.exe`n")
$info = node (Join-Path $PSScriptRoot 'release-notes.mjs') $Tag $hash $notes
if ($LASTEXITCODE -ne 0) { throw 'Release notes failed.' }
$flags = @()
if ($info -contains 'prerelease=true') { $flags += '--prerelease' }

if ($DryRun) {
    Write-Output "Dry run: $Tag -> $repo $flags"
    Write-Output "SHA256: $hash"
    return
}
gh release create $Tag $exe "$exe.sha256" --repo $repo --title "SeeWork $($Tag.Substring(1))" --notes-file $notes @flags
