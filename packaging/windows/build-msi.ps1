<#
  Builds kofra-<version>-x64.msi.
  Requires: dist\kofra (npm run build), an extracted Node.js win-x64 folder, WinSW-x64.exe,
  and the WiX Toolset v5 (dotnet tool install --global wix --version 5.0.2).

  .\packaging\windows\build-msi.ps1 -Version 1.2.3 -NodeDir C:\node-v22-win-x64 -WinSW C:\tools\WinSW-x64.exe
#>
param(
  [Parameter(Mandatory)] [string] $Version,
  [Parameter(Mandatory)] [string] $NodeDir,
  [Parameter(Mandatory)] [string] $WinSW,
  [string] $OutDir = "dist"
)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$root = Resolve-Path "$here\..\.."
if (-not (Test-Path "$root\dist\kofra\server.mjs")) { throw "Run 'npm run build' first." }

# MSI versions are numbers only: 1.2.3 (a suffix such as -rc.1 is dropped).
$msiVersion = ($Version -replace '^v', '') -replace '[-+].*$', ''

$stage = Join-Path ([System.IO.Path]::GetTempPath()) "kofra-msi-$([guid]::NewGuid())"
$app = Join-Path $stage "app"
New-Item -ItemType Directory -Force "$app\node" | Out-Null
Copy-Item -Recurse -Force "$root\dist\kofra\*" $app
Copy-Item "$NodeDir\node.exe" "$app\node\node.exe"
if (Test-Path "$NodeDir\LICENSE") { Copy-Item "$NodeDir\LICENSE" "$app\node\LICENSE" }
Copy-Item $WinSW "$app\kofra-service.exe"
Copy-Item "$here\kofra-service.xml" "$app\kofra-service.xml"
Copy-Item "$here\kofra.env" "$app\kofra.env.default"

wix extension add -g WixToolset.Util.wixext/5.0.2 WixToolset.Firewall.wixext/5.0.2 | Out-Null
New-Item -ItemType Directory -Force $OutDir | Out-Null
$out = Join-Path $OutDir "kofra-$msiVersion-x64.msi"
wix build "$here\kofra.wxs" -arch x64 -d "Version=$msiVersion" -bindpath "app=$app" `
  -ext WixToolset.Util.wixext -ext WixToolset.Firewall.wixext -o $out
if ($LASTEXITCODE -ne 0) { throw "wix build failed" }
Remove-Item -Recurse -Force $stage
Write-Output $out
