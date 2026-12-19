package io.reanchor.server.policy;

import static io.reanchor.server.common.json.Json.parse;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.reanchor.server.common.exception.Problem;
import io.reanchor.server.policy.domain.Fingerprint;
import org.junit.jupiter.api.Test;

/**
 * 【领域校验测试 / CSS-First v2 规则校验】验证 {@link Fingerprint#validate} 对 {@code schemaVersion=2, enginePolicy=css-v1}
 * 的合法规则放行与危险/畸形选择器拦截行为。
 */
class CssRuleValidationTest {

    @Test
    void acceptsValidCssV1RuleWithFallbackAndTextFilter() {
        var valid = parse("""
                {
                  "schemaVersion": 2,
                  "enginePolicy": "css-v1",
                  "intent": "包含广告文字的视频卡片",
                  "scope": { "origin": "https://www.bilibili.com", "pathPrefix": "/", "roots": [] },
                  "selector": ".bili-video-card:nth-of-type(-n+5)",
                  "fallbackSelectors": [".feed-grid > article:nth-of-type(1)"],
                  "textFilter": { "op": "contains", "value": "广告" }
                }
                """);
        assertThatCode(() -> Fingerprint.validate(valid)).doesNotThrowAnyException();
    }

    @Test
    void rejectsUnsafeOrMalformedCssV1Rules() {
        var emptySelector = parse("""
                {
                  "schemaVersion": 2,
                  "enginePolicy": "css-v1",
                  "intent": "空选择器",
                  "scope": { "origin": "https://github.com", "pathPrefix": "/", "roots": [] },
                  "selector": "   "
                }
                """);
        assertThatThrownBy(() -> Fingerprint.validate(emptySelector)).isInstanceOf(Problem.class);

        var broadBody = parse("""
                {
                  "schemaVersion": 2,
                  "enginePolicy": "css-v1",
                  "intent": "整页",
                  "scope": { "origin": "https://github.com", "pathPrefix": "/", "roots": [] },
                  "selector": "body"
                }
                """);
        assertThatThrownBy(() -> Fingerprint.validate(broadBody)).isInstanceOf(Problem.class);

        var invalidTextFilter = parse("""
                {
                  "schemaVersion": 2,
                  "enginePolicy": "css-v1",
                  "intent": "非法文本过滤",
                  "scope": { "origin": "https://github.com", "pathPrefix": "/", "roots": [] },
                  "selector": ".card",
                  "textFilter": { "op": "regex", "value": ".*" }
                }
                """);
        assertThatThrownBy(() -> Fingerprint.validate(invalidTextFilter)).isInstanceOf(Problem.class);
    }
}
