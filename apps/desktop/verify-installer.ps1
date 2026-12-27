param(
    [string]$Installer = (Join-Path $PSScriptRoot '../../.desktop-release/signed/SeeWork-Setup.exe')
)

$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $Installer
if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate) {
    throw "Installer requires a valid, trusted, timestamped Authenticode signature (status: $($signature.Status))."
}

Write-Output 'Installer Authenticode signature and timestamp verified.'
