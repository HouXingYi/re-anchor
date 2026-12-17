package io.reanchor.server;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.util.TimeZone;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;

/**
 * 【启动入口层 / Bootstrap】Re:Anchor 后端服务的 Spring Boot 主启动类。
 *
 * <p>为什么必须保留在根包 {@code io.reanchor.server}？
 * <ul>
 *   <li>{@link SpringBootApplication} 默认以当前类所在包为扫描起点，自动注册所有子包下的
 *       {@code @RestController}、{@code @Service}、{@code @Repository}、{@code @Component} 等 Bean；</li>
 *   <li>构建与开发启动脚本（{@code deploy/lib/dev-build.mjs}）直接通过全限定名
 *       {@code io.reanchor.server.ServerApplication} 启动本服务。</li>
 * </ul>
 */
@SpringBootApplication
public class ServerApplication {
    /**
     * JVM 启动入口。在 Spring 容器初始化之前完成两项基础设施准备：
     * <ol>
     *   <li>统一 JVM 默认时区为 UTC，与数据库连接参数 {@code connectionTimeZone=UTC} 保持一致，避免跨地区时间偏移；</li>
     *   <li>若运行环境通过文件挂载数据库密码（例如容器 Secret，环境变量 {@code RA_DB_PASSWORD_FILE}），
     *       则在数据源初始化前读取文件内容并写入 Spring 属性，避免明文密码直接暴露在进程环境变量中。</li>
     * </ol>
     */
    public static void main(String[] args) throws Exception {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
        String file = System.getenv("RA_DB_PASSWORD_FILE");
        if (file != null && !file.isBlank()) {
            // stripTrailing() 去除 Secret 文件末尾可能附带的换行符
            System.setProperty(
                    "spring.datasource.password",
                    Files.readString(Path.of(file)).stripTrailing());
        }
        SpringApplication.run(ServerApplication.class, args);
    }

    /**
     * 向 Spring 容器注册全局 UTC 时钟 Bean，供持久化层 {@code Store} 统一获取当前时间。
     *
     * <p>通过依赖注入 {@link Clock} 而非在业务代码里散落调用 {@code Instant.now()}，
     * 好处类似于前端测试里的 Fake Timers：在单测中可以轻松替换为固定时钟，保证时间相关逻辑可预测。
     */
    @Bean
    Clock utcClock() {
        return Clock.systemUTC();
    }
}
