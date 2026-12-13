package io.reanchor.server.infra;

public class Problem extends RuntimeException {
    public final int status;
    public final String code;
    public final Integer currentRev;

    public Problem(int status, String code, String message) {
        this(status, code, message, null);
    }

    public Problem(int status, String code, String message, Integer currentRev) {
        super(message);
        this.status = status;
        this.code = code;
        this.currentRev = currentRev;
    }

    public static void check(boolean ok, String code, String message) {
        if (!ok) throw new Problem(409, code, message);
    }

    public static void require(boolean ok, String message) {
        if (!ok) throw new Problem(422, "INVALID_INPUT", message);
    }

    public static void revision(int expected, int actual) {
        if (expected != actual) throw new Problem(409, "REVISION_CONFLICT", "版本已变化，请重新核对", actual);
    }

    public static Problem missing() {
        return new Problem(404, "NOT_FOUND", "指定资源不存在");
    }
}
