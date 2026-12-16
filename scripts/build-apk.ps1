param(
  [string]$CloudUrl = ''
)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
Set-Location $projectDir

$jdkHome = $null
if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
  $jdkHome = $env:JAVA_HOME
} else {
  $portableJava = Get-ChildItem "$env:LOCALAPPDATA\jdk-21" -Recurse -Filter 'java.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($portableJava) {
    $jdkHome = Split-Path -Parent (Split-Path -Parent $portableJava.FullName)
  }
}
if (-not $jdkHome) { throw 'JDK 21 not found. Install JDK 21 or place portable JDK in %LOCALAPPDATA%\jdk-21' }

$env:JAVA_HOME = $jdkHome
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:PATH = "$jdkHome\bin;$env:ANDROID_HOME\platform-tools;$env:PATH"

$appNameAr = [string]([char]0x0623) + [char]0x0641 + [char]0x0642 + ' ' + [char]0x0627 + [char]0x0644 + [char]0x0628 + [char]0x0646 + [char]0x0627 + [char]0x0621
$capConfigPath = Join-Path $projectDir 'capacitor.config.json'
$cleanCloudUrl = $CloudUrl.Trim().TrimEnd('/')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if ($cleanCloudUrl) {
  Write-Output "Building CLOUD AUTO-UPDATE APK linked to: $cleanCloudUrl"
  $capObj = @{
    appId = 'com.ofoq.qoyod.assets'
    appName = $appNameAr
    webDir = 'mobile-www'
    server = @{
      url = $cleanCloudUrl
      androidScheme = 'https'
      errorPath = 'offline.html'
    }
    plugins = @{
      CapacitorHttp = @{ enabled = $true }
    }
  }
  [System.IO.File]::WriteAllText($capConfigPath, ($capObj | ConvertTo-Json -Depth 5), $utf8NoBom)
  $env:SKIP_BUNDLED_KEY = '1'
  node scripts/prepare-mobile-www.mjs
  Remove-Item Env:\SKIP_BUNDLED_KEY -ErrorAction SilentlyContinue
} else {
  Write-Output 'Building STANDALONE APK'
  $capObj = @{
    appId = 'com.ofoq.qoyod.assets'
    appName = $appNameAr
    webDir = 'mobile-www'
    server = @{
      androidScheme = 'https'
    }
    plugins = @{
      CapacitorHttp = @{ enabled = $true }
    }
  }
  [System.IO.File]::WriteAllText($capConfigPath, ($capObj | ConvertTo-Json -Depth 5), $utf8NoBom)
  node scripts/prepare-mobile-www.mjs
}

if (-not (Test-Path (Join-Path $projectDir 'android'))) {
  npx.cmd cap add android
}

npx.cmd cap copy android

# Ensure Android strings.xml has exact Arabic app name
$stringsPath = Join-Path $projectDir 'android\app\src\main\res\values\strings.xml'
$stringsXml = @"
<?xml version='1.0' encoding='utf-8'?>
<resources>
    <string name="app_name">$appNameAr</string>
    <string name="title_activity_main">$appNameAr</string>
    <string name="package_name">com.ofoq.qoyod.assets</string>
    <string name="custom_url_scheme">com.ofoq.qoyod.assets</string>
</resources>
"@
[System.IO.File]::WriteAllText($stringsPath, $stringsXml, $utf8NoBom)

powershell -ExecutionPolicy Bypass -File scripts/generate-android-icons.ps1

Push-Location (Join-Path $projectDir 'android')
try {
  & .\gradlew.bat assembleDebug --no-daemon
  if ($LASTEXITCODE -ne 0) {
    throw "Gradle build failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

$builtApk = Join-Path $projectDir 'android\app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $builtApk)) { throw "APK not found at $builtApk" }

$apkFileName = 'ofoq-assets-qoyod.apk'
$releaseDir = Join-Path $projectDir 'release'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
$releaseApk = Join-Path $releaseDir $apkFileName
Copy-Item -LiteralPath $builtApk -Destination $releaseApk -Force

$desktopApk = Join-Path ([Environment]::GetFolderPath('Desktop')) $apkFileName
Copy-Item -LiteralPath $builtApk -Destination $desktopApk -Force

$sizeMB = [Math]::Round((Get-Item -LiteralPath $desktopApk).Length / 1MB, 2)
Write-Output "APK_READY_RELEASE=$releaseApk"
Write-Output "APK_READY_DESKTOP=$desktopApk ($sizeMB MB)"