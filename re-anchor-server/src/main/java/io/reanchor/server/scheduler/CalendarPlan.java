package io.reanchor.server.scheduler;

import static io.reanchor.server.infra.Problem.require;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.Set;

/** Offsets are always measured from the original date so Jan 31 -> Feb 28 -> Mar 31. */
public record CalendarPlan(LocalDateTime anchor, ZoneId zone, String cadence, int days) {
    public CalendarPlan {
        require(anchor.getYear() >= 1970 && anchor.getYear() < 9900, "日历锚点超出范围");
        require(days > 0 && days <= 3650, "自定义间隔超出范围");
        require(Set.of("monthly", "weekly", "daily", "custom").contains(cadence), "未知周期");
    }

    private int interval() {
        return switch (cadence) {
            case "weekly" -> 7;
            case "custom" -> days;
            default -> 1;
        };
    }

    public Instant at(long n) {
        return (cadence.equals("monthly") ? anchor.plusMonths(n) : anchor.plusDays(interval() * n))
                .atZone(zone)
                .toInstant();
    }

    public long dueIndex(Instant now) {
        if (at(0).isAfter(now)) return -1;
        var local = now.atZone(zone);
        long n = cadence.equals("monthly")
                ? ChronoUnit.MONTHS.between(YearMonth.from(anchor), YearMonth.from(local))
                : ChronoUnit.DAYS.between(anchor.toLocalDate(), local.toLocalDate()) / interval();
        while (n > 0 && at(n).isAfter(now)) n--;
        while (!at(n + 1).isAfter(now)) n++;
        return n;
    }
}
