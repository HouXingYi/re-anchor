package io.reanchor.server.infra;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletResponse;
import java.time.DateTimeException;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

@RestControllerAdvice
public class Errors {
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

    @ExceptionHandler({
        HttpMessageNotReadableException.class,
        MethodArgumentTypeMismatchException.class,
        IllegalArgumentException.class,
        DateTimeException.class
    })
    public ResponseEntity<ObjectNode> invalid(Exception e, HttpServletResponse response) {
        return problem(new Problem(400, "INVALID_INPUT", "请求格式或参数无效"), response);
    }

    @ExceptionHandler(DataAccessException.class)
    public ResponseEntity<ObjectNode> database(DataAccessException e, HttpServletResponse response) {
        if (e instanceof DataIntegrityViolationException)
            return problem(new Problem(409, "CONFLICT", "记录冲突或存在依赖"), response);
        return problem(new Problem(503, "DB_UNAVAILABLE", "数据库暂不可用"), response);
    }
}
