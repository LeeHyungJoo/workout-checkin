param([string]$Tools,[string]$AndroidJar,[string]$Key)
$ErrorActionPreference="Stop"
$PSNativeCommandUseErrorActionPreference=$true
$dir=Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory "$dir/classes","$dir/assets" | Out-Null
Copy-Item index.html "$dir/assets/"
javac -encoding UTF-8 -source 8 -target 8 -classpath $AndroidJar -d "$dir/classes" MainActivity.java AppUpdater.java UpdateApkProvider.java ReleaseVersion.java
jar cf "$dir/classes.jar" -C "$dir/classes" .
java -cp "$Tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 29 --lib $AndroidJar --output $dir "$dir/classes.jar"
& "$Tools/aapt.exe" package -f -M AndroidManifest.xml -I $AndroidJar -A "$dir/assets" -F "$dir/base.apk"
Push-Location $dir
try { & "$Tools/aapt.exe" add base.apk classes.dex } finally { Pop-Location }
& "$Tools/zipalign.exe" -f 4 "$dir/base.apk" "$dir/aligned.apk"
java -jar "$Tools/lib/apksigner.jar" sign --ks $Key --ks-pass env:APK_PASS --out ../TVA-Fit.apk "$dir/aligned.apk"
java -jar "$Tools/lib/apksigner.jar" verify --verbose ../TVA-Fit.apk

# Earlier installations require this release asset name.
Copy-Item ../TVA-Fit.apk ../Ounwan.apk -Force
