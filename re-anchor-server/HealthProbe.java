import java.net.HttpURLConnection;
import java.net.URI;

/**
 * 【容器健康探针脚本】独立的轻量级 Java 单文件探针（由 Dockerfile / {@code healthcheck} 脚本直接调用）。
 *
 * <p>为什么不用 {@code curl} 而单独写一个零依赖的 Java 类？
 * <ul>
 *   <li>生产容器镜像基于精简版 JRE 构建，不包含 {@code curl}/{@code wget} 等外部网络工具，减少镜像体积与攻击面；</li>
 *   <li>Java 11+ 支持通过 {@code java HealthProbe.java} 直接运行单文件源码，仅使用 JDK 标准库即可探测本地
 *       {@code /health} 端点（该端点会顺带探测 MySQL 数据库连通性）。</li>
 * </ul>
 *
 * <p>退出码约定：返回 HTTP 200 时正常退出（exit 0，容器健康）；任何非 200 状态或网络异常均非零退出（容器不健康）。
 */
public final class HealthProbe {
    public static void main(String[] args) throws Exception {
        var probe = (HttpURLConnection)
                URI.create("http://127.0.0.1:8080/health").toURL().openConnection();
        // 设置较短的连接与读取超时，防止探针自身在服务假死时长时间阻塞容器健康检查调度
        probe.setConnectTimeout(1000);
        probe.setReadTimeout(1200);
        // 禁止自动跟随重定向，确保只有直接响应 200 的本地健康端点才被视为健康
        probe.setInstanceFollowRedirects(false);
        if (probe.getResponseCode() != 200) System.exit(1);
    }
}
