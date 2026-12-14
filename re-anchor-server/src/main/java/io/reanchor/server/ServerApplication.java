package io.reanchor.server;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.util.TimeZone;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class ServerApplication {
    public static void main(String[] args) throws Exception {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
        String file = System.getenv("RA_DB_PASSWORD_FILE");
        if (file != null && !file.isBlank()) {
            System.setProperty(
                    "spring.datasource.password",
                    Files.readString(Path.of(file)).stripTrailing());
        }
        SpringApplication.run(ServerApplication.class, args);
    }

    @Bean
    Clock utcClock() {
        return Clock.systemUTC();
    }
}
