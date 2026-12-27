package kr.oww.workout;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.provider.Settings;
import android.widget.ProgressBar;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

/** Checks the public GitHub release and installs only a newer, same-signer APK. */
final class AppUpdater {
    private static final String API = "https://api.github.com/repos/LeeHyungJoo/workout-checkin/releases/latest";
    private static final String RELEASES = "https://github.com/LeeHyungJoo/workout-checkin/releases/download/";
    private static final long MAX_APK_BYTES = 100L * 1024L * 1024L;
    static final int INSTALL_PERMISSION_REQUEST = 61;

    private final Activity activity;
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private boolean busy;
    private boolean closed;
    private AlertDialog downloadDialog;

    AppUpdater(Activity activity) {
        this.activity = activity;
    }

    void check(boolean manual) {
        if (busy || closed) return;
        busy = true;
        background.execute(() -> {
            try {
                PackageInfo installed = installedPackage();
                Release release = latestRelease();
                boolean newer = ReleaseVersion.compare(release.version, installed.versionName) > 0;
                activity.runOnUiThread(() -> {
                    busy = false;
                    if (!hasWindow()) return;
                    if (newer) offerUpdate(release, installed.versionName);
                    else if (manual) toast("현재 최신 버전(" + installed.versionName + ")이에요.");
                });
            } catch (Exception error) {
                activity.runOnUiThread(() -> {
                    busy = false;
                    if (manual && hasWindow()) toast("최신 버전을 확인하지 못했어요. 인터넷 연결을 확인해 주세요.");
                });
            }
        });
    }

    private void offerUpdate(Release release, String installed) {
        new AlertDialog.Builder(activity)
            .setTitle("오운완 새 버전이 나왔어요")
            .setMessage("현재 버전 " + installed + "\n최신 버전 " + release.version +
                "\n\n업데이트하시겠어요? 다운로드한 뒤 Android 설치 화면이 열립니다.")
            .setNegativeButton("나중에", null)
            .setPositiveButton("업데이트", (dialog, which) -> download(release))
            .show();
    }

    private void download(Release release) {
        if (busy || !hasWindow()) return;
        busy = true;
        ProgressBar progress = new ProgressBar(activity);
        progress.setIndeterminate(true);
        downloadDialog = new AlertDialog.Builder(activity)
            .setTitle("업데이트 다운로드 중")
            .setMessage("새 APK를 다운로드하고 서명을 확인하고 있어요.")
            .setView(progress)
            .setCancelable(false)
            .show();
        background.execute(() -> {
            File temporary = null;
            try {
                File directory = UpdateApkProvider.directory(activity);
                if (!directory.exists() && !directory.mkdirs()) throw new IllegalStateException("Cache unavailable");
                temporary = File.createTempFile("download-", ".apk", directory);
                downloadRelease(release, temporary);
                verifyPackage(temporary, release.version);
                File apk = UpdateApkProvider.apk(activity);
                if (apk.exists() && !apk.delete()) throw new IllegalStateException("Cannot replace APK");
                if (!temporary.renameTo(apk)) throw new IllegalStateException("Cannot save APK");
                activity.runOnUiThread(() -> {
                    finishDownload();
                    if (hasWindow()) requestInstallation();
                });
            } catch (Exception error) {
                activity.runOnUiThread(() -> {
                    finishDownload();
                    if (hasWindow()) toast("업데이트를 다운로드하거나 확인하지 못했어요. 다시 시도해 주세요.");
                });
            } finally {
                if (temporary != null && temporary.exists()) temporary.delete();
            }
        });
    }

    private void finishDownload() {
        busy = false;
        if (downloadDialog != null) {
            downloadDialog.dismiss();
            downloadDialog = null;
        }
    }

    private void requestInstallation() {
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(activity)
                .setTitle("업데이트 설치 허용")
                .setMessage("Android 설정에서 오운완의 앱 설치를 한 번 허용해 주세요. 돌아오면 업데이트 설치 화면이 열립니다.")
                .setNegativeButton("나중에", null)
                .setPositiveButton("설정 열기", (dialog, which) -> {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                    try {
                        activity.startActivityForResult(settings, INSTALL_PERMISSION_REQUEST);
                    } catch (Exception error) {
                        toast("앱 설치 권한 설정을 열지 못했어요.");
                    }
                }).show();
            return;
        }
        launchInstaller();
    }

    void onInstallPermissionResult() {
        if (closed) return;
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            toast("설치 권한이 필요해요. 업데이트 버튼에서 다시 시도할 수 있습니다.");
            return;
        }
        // The activity may have been recreated while Android Settings was open.
        background.execute(() -> {
            try {
                verifyPackage(UpdateApkProvider.apk(activity), null);
                activity.runOnUiThread(() -> { if (hasWindow()) launchInstaller(); });
            } catch (Exception error) {
                activity.runOnUiThread(() -> { if (hasWindow()) toast("다운로드한 APK를 확인하지 못했어요. 다시 다운로드해 주세요."); });
            }
        });
    }

    private void launchInstaller() {
        Uri uri = Uri.parse("content://" + activity.getPackageName() + ".updates/Ounwan.apk");
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.setClipData(ClipData.newRawUri("오운완 업데이트", uri));
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            activity.startActivity(install);
        } catch (Exception error) {
            toast("Android 설치 화면을 열지 못했어요.");
        }
    }

    private PackageInfo installedPackage() throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
    }

    private void verifyPackage(File apk, String expectedVersion) throws Exception {
        if (!apk.isFile()) throw new SecurityException("APK absent");
        PackageInfo installed = installedPackage();
        PackageInfo incoming = activity.getPackageManager().getPackageArchiveInfo(
            apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
        if (incoming == null || !installed.packageName.equals(incoming.packageName) ||
                incoming.getLongVersionCode() <= installed.getLongVersionCode() ||
                ReleaseVersion.compare(incoming.versionName, installed.versionName) <= 0 ||
                (expectedVersion != null && ReleaseVersion.compare(incoming.versionName, expectedVersion) != 0) ||
                installed.signingInfo == null || incoming.signingInfo == null) {
            throw new SecurityException("APK identity or version mismatch");
        }
        Signature[] current = installed.signingInfo.getApkContentsSigners();
        Signature[] candidate = incoming.signingInfo.getApkContentsSigners();
        if (current.length == 0 || !new HashSet<>(Arrays.asList(current)).equals(new HashSet<>(Arrays.asList(candidate)))) {
            throw new SecurityException("APK signer mismatch");
        }
    }

    private static Release latestRelease() throws Exception {
        HttpsURLConnection connection = connect(API, "application/vnd.github+json");
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int size;
            while ((size = input.read(buffer)) != -1) {
                if (out.size() + size > 1024 * 1024) throw new IllegalStateException("Release metadata oversized");
                out.write(buffer, 0, size);
            }
            JSONObject json = new JSONObject(out.toString(StandardCharsets.UTF_8.name()));
            if (json.optBoolean("draft") || json.optBoolean("prerelease")) throw new IllegalStateException("Unpublished release");
            String tag = json.getString("tag_name");
            String version = ReleaseVersion.normalize(tag);
            String expected = RELEASES + tag + "/Ounwan.apk";
            JSONArray assets = json.getJSONArray("assets");
            for (int index = 0; index < assets.length(); index++) {
                JSONObject asset = assets.getJSONObject(index);
                if (!"Ounwan.apk".equals(asset.optString("name"))) continue;
                if (!expected.equals(asset.optString("browser_download_url"))) throw new SecurityException("Unexpected asset URL");
                long length = asset.getLong("size");
                if (length <= 0 || length > MAX_APK_BYTES) throw new IllegalStateException("Unexpected APK size");
                return new Release(version, expected, length, asset.optString("digest", ""));
            }
            throw new IllegalStateException("APK asset missing");
        } finally {
            connection.disconnect();
        }
    }

    private static HttpsURLConnection connect(String target, String accept) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(target).openConnection();
        connection.setConnectTimeout(12000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("User-Agent", "Ounwan-Android-Updater");
        connection.setRequestProperty("Accept", accept);
        if (connection.getResponseCode() != 200) {
            connection.disconnect();
            throw new IllegalStateException("HTTP request failed");
        }
        return connection;
    }

    private static void downloadRelease(Release release, File destination) throws Exception {
        HttpsURLConnection connection = connect(release.url, "application/octet-stream");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long total = 0;
        try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(destination)) {
            byte[] buffer = new byte[32768];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (Thread.currentThread().isInterrupted()) throw new InterruptedException();
                total += count;
                if (total > release.size || total > MAX_APK_BYTES) throw new SecurityException("APK oversized");
                output.write(buffer, 0, count);
                digest.update(buffer, 0, count);
            }
        } finally {
            connection.disconnect();
        }
        if (total != release.size) throw new SecurityException("APK size mismatch");
        if (release.digest.startsWith("sha256:")) {
            StringBuilder hex = new StringBuilder("sha256:");
            for (byte b : digest.digest()) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 0xff));
            if (!hex.toString().equalsIgnoreCase(release.digest)) throw new SecurityException("APK digest mismatch");
        }
    }

    private boolean hasWindow() {
        return !closed && !activity.isFinishing() && !activity.isDestroyed();
    }

    private void toast(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }

    void close() {
        closed = true;
        if (downloadDialog != null) downloadDialog.dismiss();
        background.shutdownNow();
    }

    private static final class Release {
        final String version, url, digest;
        final long size;
        Release(String version, String url, long size, String digest) {
            this.version = version;
            this.url = url;
            this.size = size;
            this.digest = digest;
        }
    }
}
