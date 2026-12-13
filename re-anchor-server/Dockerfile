FROM maven:3.9.11-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
COPY src/ src/
COPY HealthProbe.java .
RUN mvn -B -ntp package && javac HealthProbe.java

FROM eclipse-temurin:21-jre
WORKDIR /app
ENV SERVER_ADDRESS=0.0.0.0 SERVER_PORT=8080 RA_SNAPSHOT_DIR=/data/snapshots
COPY --from=build /src/target/re-anchor-server.jar /app/app.jar
COPY --from=build /src/HealthProbe.class /app/
COPY healthcheck /app/healthcheck
RUN chmod 755 /app/healthcheck && mkdir -p /data/snapshots && chown -R 10001:10001 /data/snapshots
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=30s --retries=3 CMD ["/app/healthcheck"]
ENTRYPOINT ["java","-jar","/app/app.jar"]
