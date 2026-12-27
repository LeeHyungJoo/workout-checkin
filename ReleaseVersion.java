package kr.oww.workout;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Compares stable, three-part GitHub release tags with Android version names. */
final class ReleaseVersion {
    private static final Pattern VERSION = Pattern.compile("^v?(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$");

    static int compare(String left, String right) {
        int[] a = parse(left);
        int[] b = parse(right);
        for (int i = 0; i < a.length; i++) {
            int comparison = Integer.compare(a[i], b[i]);
            if (comparison != 0) return comparison;
        }
        return 0;
    }

    static String normalize(String version) {
        int[] parts = parse(version);
        return parts[0] + "." + parts[1] + "." + parts[2];
    }

    private static int[] parse(String value) {
        Matcher matcher = VERSION.matcher(value == null ? "" : value);
        if (!matcher.matches()) throw new IllegalArgumentException("Invalid release version");
        return new int[]{
            Integer.parseInt(matcher.group(1)),
            Integer.parseInt(matcher.group(2)),
            Integer.parseInt(matcher.group(3))
        };
    }
}
