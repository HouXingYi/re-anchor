package io.reanchor.server.common.exception;

/**
 * 【通用异常层 / Exception】服务端统一的业务异常模型，用于表达可预期的 HTTP 错误响应。
 *
 * <p>为什么继承 {@link RuntimeException}（非受检异常）而不是 {@link Exception}？
 * <ol>
 *   <li>Spring 的 {@code @Transactional} 声明式事务默认<strong>只对 {@code RuntimeException} 和 {@code Error} 自动回滚</strong>；
 *       在业务校验或乐观锁冲突时直接抛出 {@code Problem}，可以保证事务内之前的 SQL 写操作全部干净回滚；</li>
 *   <li>调用链各层无需层层声明 {@code throws Problem}，由全局异常处理器 {@code Errors} 统一捕获并转换为标准 JSON 错误体。</li>
 * </ol>
 *
 * <p>上下游关系：
 * <ul>
 *   <li>上游抛出方：Controller、Service、Domain 校验层、持久化层（如 {@code Store.one}、{@code Commands.run}）及 {@code AgentClient}；</li>
 *   <li>下游捕获方：{@code io.reanchor.server.common.web.Errors}（{@code @RestControllerAdvice}）。</li>
 * </ul>
 */
public class Problem extends RuntimeException {
    /** 映射给客户端的 HTTP 状态码（如 400、401、404、409、422、503）。 */
    public final int status;

    /** 面向程序处理的稳定机器错误码（如 {@code INVALID_INPUT}、{@code REVISION_CONFLICT}）。 */
    public final String code;

    /**
     * 可选的当前最新修订号（仅在 {@code 409 REVISION_CONFLICT} 乐观锁冲突时填充），
     * 供前端直接获知服务端最新版本并提示用户刷新核对。
     */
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

    /**
     * 状态/业务冲突断言（409 Conflict）：条件不满足时抛出指定错误码的冲突异常。
     * 典型场景：幂等键参数不一致、网址书签重复、规则已被他人修改。
     */
    public static void check(boolean ok, String code, String message) {
        if (!ok) throw new Problem(409, code, message);
    }

    /**
     * 输入语义校验断言（422 Unprocessable Entity）：JSON 语法合法但业务字段不合规时抛出。
     * 区别于 400（请求格式/类型损坏）：422 表示请求能解析，但未通过业务规则校验。
     */
    public static void require(boolean ok, String message) {
        if (!ok) throw new Problem(422, "INVALID_INPUT", message);
    }

    /**
     * 乐观锁修订号校验（409 REVISION_CONFLICT）：
     * 对比客户端提交的期望版本 {@code expected} 与数据库当前版本 {@code actual}，
     * 不一致说明目标已被并发更新或所属 URL 规则已变更，拒绝覆盖并带回最新版本号。
     */
    public static void revision(int expected, int actual) {
        if (expected != actual) throw new Problem(409, "REVISION_CONFLICT", "版本已变化，请重新核对", actual);
    }

    /**
     * 资源不存在（404 Not Found）。
     * 注意：越权访问他人数据时也统一返回 404 而非 403，避免向攻击者泄露目标 ID 是否真实存在。
     */
    public static Problem missing() {
        return new Problem(404, "NOT_FOUND", "指定资源不存在");
    }
}
