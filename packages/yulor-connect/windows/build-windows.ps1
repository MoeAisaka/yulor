param(
    [string]$OutExe = "$PSScriptRoot\..\dist\YulorConnect-win-x64.exe",
    [string]$IconPath = ""
)
$ErrorActionPreference = "Stop"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "Could not find .NET Framework 4.8 C# compiler at $csc"
}

$wpfDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
$refDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
$outDir = Split-Path -Parent $OutExe
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}

$argsList = @(
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/platform:anycpu",
    "/win32manifest:$PSScriptRoot\app.manifest",
    "/out:$OutExe",
    "/reference:$wpfDir\PresentationCore.dll",
    "/reference:$wpfDir\PresentationFramework.dll",
    "/reference:$wpfDir\WindowsBase.dll",
    "/reference:$refDir\System.Xaml.dll",
    "/reference:$refDir\System.Net.Http.dll",
    "/reference:$refDir\System.ServiceProcess.dll",
    "/reference:$refDir\System.Web.Extensions.dll"
)
if ($IconPath -and (Test-Path $IconPath)) {
    $argsList += "/win32icon:$IconPath"
}
$argsList += "$PSScriptRoot\YulorConnect.cs"

& $csc @argsList
if ($LASTEXITCODE -ne 0) {
    throw "csc.exe failed with exit code $LASTEXITCODE"
}
$item = Get-Item $OutExe
$sha = (Get-FileHash -Path $OutExe -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Output "BUILT_WINDOWS_CONNECT_APP=$($item.FullName) size=$($item.Length) sha256=$sha"
