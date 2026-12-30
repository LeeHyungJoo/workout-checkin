param([string]$Tools,[string]$AndroidJar,[string]$Key)
$ErrorActionPreference="Stop"
$PSNativeCommandUseErrorActionPreference=$true
$dir=Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory "$dir/classes","$dir/assets","$dir/res/mipmap-xxxhdpi" | Out-Null
Copy-Item app/index.html,app/tva-fit-icon.png "$dir/assets/"
Copy-Item app/tva-fit-icon.png "$dir/res/mipmap-xxxhdpi/tva_fit.png"
javac -encoding UTF-8 -source 8 -target 8 -classpath $AndroidJar -d "$dir/classes" android/MainActivity.java android/AppUpdater.java android/UpdateApkProvider.java android/ReleaseVersion.java
jar cf "$dir/classes.jar" -C "$dir/classes" .
java -cp "$Tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 29 --lib $AndroidJar --output $dir "$dir/classes.jar"
& "$Tools/aapt.exe" package -f -M android/AndroidManifest.xml -I $AndroidJar -S "$dir/res" -A "$dir/assets" -F "$dir/base.apk"
Push-Location $dir
try { & "$Tools/aapt.exe" add base.apk classes.dex } finally { Pop-Location }
& "$Tools/zipalign.exe" -f 4 "$dir/base.apk" "$dir/aligned.apk"
java -jar "$Tools/lib/apksigner.jar" sign --ks $Key --ks-pass env:APK_PASS --out ../TVA-Fit.apk "$dir/aligned.apk"
java -jar "$Tools/lib/apksigner.jar" verify --verbose ../TVA-Fit.apk

# Earlier installations require this release asset name.
Copy-Item ../TVA-Fit.apk ../Ounwan.apk -Force
