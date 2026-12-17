package io.reanchor.server.common.web;

import com.fasterxml.jackson.databind.node.ObjectNode;
import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.common.json.Json;
import jakarta.servlet.http.HttpServletResponse;
import java.time.DateTimeException;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * 【全局异常处理层 / @RestControllerAdvice】集中拦截所有 Controller 与拦截器链抛出的异常，
 * 翻译为结构一致、脱敏后的 JSON 错误响应。
 *
 * <p>统一的错误响应契约：
 * <pre>{@code
 * {
 *   "code": "ERROR_CODE",
 *   "message": "面向用户的中文说明",
 *   "requestId": "与响应头 X-Request-Id 一致",
 *   "retryable": false,
 *   "currentRev": 3 // 仅 409 REVISION_CONFLICT 时附带
 * }
 * }</pre>
 *
 * <p>为什么绝不把原始 {@code e.getMessage()} 或 SQL 堆栈直接返回给前端？
 * 防止暴露数据库表名、SQL 语句、上游模型错误信息等内部实现细节；只对外输出可预期、已脱敏的错误码与中文提示。
 */
@RestControllerAdvice
public class Errors {
    /**
     * 处理业务主动抛出的 {@link Problem} 异常。
     * 仅 503（下游临时不可用/超时）标记 {@code retryable: true}，指导前端决定是否自动或引导重试。
     */
    @ExceptionHandler(Problem.class)
    public ResponseEntity<ObjectNode> problem(Problem p, HttpServletResponse response) {
        var out = Json.obj()
                .put("code", p.code)
                .put("message", p.getMessage())
                .put("requestId", response.getHeader(HttpBoundary.REQUEST_ID))
                .put("retryable", p.status == 503);
        if (p.currentRev != null) out.put("currentRev", p.currentRev);
        return ResponseEntity.status(p.status).body(out);
    }

    /**
     * 处理 Spring MVC 反序列化或参数绑定阶段的格式错误（如非法 JSON、重复键、路径参数类型不匹配等），
     * 统一收敛为 {@code 400 INVALID_INPUT}。
     */
    @ExceptionHandler({
        HttpMessageNotReadableException.class,
        MethodArgumentTypeMismatchException.class,
        IllegalArgumentException.class,
        DateTimeException.class
    })
    public ResponseEntity<ObjectNode> invalid(Exception e, HttpServletResponse response) {
        return problem(new Problem(400, "INVALID_INPUT", "请求格式或参数无效"), response);
    }

    /**
     * 兜底翻译 Spring JDBC 抛出的数据库访问异常（{@link DataAccessException}）：
     * <ul>
     *   <li>唯一约束/外键约束冲突（{@link DataIntegrityViolationException}）→ {@code 409 CONFLICT}（不可盲目重试）；</li>
     *   <li>连接超时、断连、死锁等其他数据库异常 → {@code 503 DB_UNAVAILABLE}（{@code retryable: true}）。</li>
     * </ul>
     */
    @ExceptionHandler(DataAccessException.class)
    public ResponseEntity<ObjectNode> database(DataAccessException e, HttpServletResponse response) {
        if (e instanceof DataIntegrityViolationException)
            return problem(new Problem(409, "CONFLICT", "记录冲突或存在依赖"), response);
        return problem(new Problem(503, "DB_UNAVAILABLE", "数据库暂不可用"), response);
    }
}
