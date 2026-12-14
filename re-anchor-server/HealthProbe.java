import java.net.HttpURLConnection;
import java.net.URI;

public final class HealthProbe {
    public static void main(String[] args) throws Exception {
        var probe = (HttpURLConnection)
                URI.create("http://127.0.0.1:8080/health").toURL().openConnection();
        probe.setConnectTimeout(1000);
        probe.setReadTimeout(1200);
        probe.setInstanceFollowRedirects(false);
        if (probe.getResponseCode() != 200) System.exit(1);
    }
}
