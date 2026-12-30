# Run once from the release owner's Windows account.
$ErrorActionPreference = 'Stop'
$repo = 'LeeHyungJoo/workout-checkin'
if (!(Get-Command gh -ErrorAction SilentlyContinue)) { throw 'Install GitHub CLI (winget install --id GitHub.cli), reopen PowerShell, then run this script again.' }
gh auth status --hostname github.com
if ($LASTEXITCODE) { throw 'Run gh auth login --hostname github.com, then retry.' }
$variables = gh variable list --repo $repo --json name,value | Out-String
if ($LASTEXITCODE) { throw 'Cannot read repository variables.' }
$registered = ($variables | ConvertFrom-Json | Where-Object name -eq ANDROID_SIGNER_SHA256).value
$dir = Join-Path $env:LOCALAPPDATA 'TVA-Fit\signing'
$key = Join-Path $dir 'release.p12'
if ($registered -and !(Test-Path -LiteralPath $key)) { throw 'Signing is already configured. Use the existing key backup or run the release workflow directly.' }
$password = Read-Host 'Signing backup password (keep it in your password manager)' -AsSecureString
if ($password.Length -lt 12) { throw 'Use at least 12 characters.' }
$plain = [Net.NetworkCredential]::new('', $password).Password
try {
    if (!(Test-Path -LiteralPath $key)) {
        $confirm = Read-Host 'Confirm signing backup password' -AsSecureString
        if ([Net.NetworkCredential]::new('', $confirm).Password -cne $plain) { throw 'Passwords differ.' }
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $rsa = [Security.Cryptography.RSA]::Create(3072)
        $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=TVA-Fit Android Release', $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $now = [DateTimeOffset]::UtcNow
        $cert = $request.CreateSelfSigned($now.AddDays(-1), $now.AddYears(35))
        $bytes = $cert.Export('Pfx', $plain)
        $stream = [IO.File]::Open($key, 'CreateNew', 'Write', 'None')
        try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
    }
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($key, $plain, [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
    if (!$cert.HasPrivateKey) { throw 'Backup contains no private key.' }
    $digest = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($cert.RawData)).Replace('-', '').ToLowerInvariant()
    if ($registered -and $registered -ne $digest) { throw 'Local key differs from the registered signing certificate.' }
    gh variable set ANDROID_SIGNER_SHA256 --repo $repo --body $digest
    if ($LASTEXITCODE) { throw 'Could not register signing fingerprint.' }
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($key)) | gh secret set ANDROID_KEYSTORE_BASE64 --repo $repo
    if ($LASTEXITCODE) { throw 'Could not store keystore.' }
    # Windows PowerShell uses ASCII for native stdin unless explicitly configured.
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $plain | gh secret set APK_PASS --repo $repo
    if ($LASTEXITCODE) { throw 'Could not store signing password.' }
} finally {
    Remove-Variable plain -ErrorAction SilentlyContinue
}
Write-Host "Back up $key and keep its password separately."
gh workflow run android-release.yml --repo $repo --ref main
if ($LASTEXITCODE) { throw 'Signing was configured. Check the workflow on main and retry the release from Actions.' }
