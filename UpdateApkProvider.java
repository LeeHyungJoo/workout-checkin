package kr.oww.workout;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/** Grants the system package installer read access only to the verified update. */
public final class UpdateApkProvider extends ContentProvider {
    static File directory(Context context) {
        return new File(context.getCacheDir(), "verified-update");
    }

    static File apk(Context context) {
        return new File(directory(context), "TVA-Fit.apk");
    }

    private boolean valid(Uri uri) {
        return uri != null && (getContext().getPackageName() + ".updates").equals(uri.getAuthority())
            && "/TVA-Fit.apk".equals(uri.getPath());
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) {
        if (!valid(uri)) throw new IllegalArgumentException("Unknown update URI");
        return "application/vnd.android.package-archive";
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!valid(uri) || !"r".equals(mode)) throw new FileNotFoundException("Invalid update URI");
        return ParcelFileDescriptor.open(apk(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        if (!valid(uri)) throw new IllegalArgumentException("Unknown update URI");
        String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        Object[] values = new Object[columns.length];
        for (int i = 0; i < columns.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) values[i] = "TVA-Fit.apk";
            else if (OpenableColumns.SIZE.equals(columns[i])) values[i] = apk(getContext()).length();
        }
        MatrixCursor cursor = new MatrixCursor(columns);
        cursor.addRow(values);
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
