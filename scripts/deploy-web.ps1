$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    function Invoke-Wrangler {
        & npx.cmd --yes wrangler@4 @args
        if ($LASTEXITCODE -ne 0) { throw "Wrangler failed (exit $LASTEXITCODE)." }
    }

    $db = 'ounwan-workout'
    # These migrations only create missing tables, indexes and triggers.
    foreach ($file in 'migration-review-notices.sql','migration-inbox.sql','migration-email-notices.sql','migration-incident-reports.sql','migration-solo-photos.sql','migration-personal-stats.sql','migration-account-profiles.sql','migration-group-profiles.sql','migration-profile-visibility.sql','migration-review-attachments.sql','migration-group-requests.sql','migration-submission-notice-membership.sql') {
        Invoke-Wrangler d1 execute $db --remote --file (Join-Path db $file) --yes
    }
    $query = "SELECT COUNT(*) AS present FROM pragma_table_info('notice_mail') WHERE name='expires_at'"
    $schema = (Invoke-Wrangler d1 execute $db --remote --command $query --json | Out-String) | ConvertFrom-Json
    $present = @($schema)[0].results[0].present
    if ($null -eq $present) { throw 'Could not verify the email queue schema.' }
    if ($present -eq 0) { Invoke-Wrangler d1 execute $db --remote --file db/migration-mail-expiry.sql --yes }

    Invoke-Wrangler deploy
    $url = 'https://ounwan-workout.prism9411.workers.dev/'
    $page = Invoke-WebRequest -UseBasicParsing $url
    if (!$page.Content.Contains('async function submissionMode()') -or !$page.Content.Contains('emailSettings')) {
        throw "Worker deployed, but the new home page could not be verified at $url"
    }
    Write-Host "Verified $url"
} finally {
    Pop-Location
}
