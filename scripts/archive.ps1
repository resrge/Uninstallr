[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$SourceDirectory,
    [Parameter(Mandatory = $true)][string]$DestinationFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $SourceDirectory -PathType Container)) {
    throw 'The portable application directory was not found.'
}
if ([System.IO.Path]::GetExtension($DestinationFile) -ne '.zip') {
    throw 'The destination must be a .zip file.'
}
Compress-Archive -LiteralPath $SourceDirectory -DestinationPath $DestinationFile -CompressionLevel Optimal -Force
if (-not (Test-Path -LiteralPath $DestinationFile -PathType Leaf)) {
    throw 'The portable ZIP was not created.'
}
Write-Host ('Portable ZIP created: ' + $DestinationFile)
