# Keycloak with Duebird's sign-in steps (src/), already built for PostgreSQL, so
# it can run with a read-only root filesystem. The provider is compiled against
# the libraries in the Keycloak image itself: nothing else is downloaded.
FROM quay.io/keycloak/keycloak@sha256:09a381c715ab0b111835b70f2905955274843a219c6f27efb348e4d9f4086858 AS keycloak
# 26.0.8

FROM eclipse-temurin@sha256:c07bb82e004a166b5d3d63b84ad70e2e822f228505e2e0c0b8dfdc2890d22f13 AS provider
# 21-jdk-alpine
WORKDIR /build
COPY --from=keycloak /opt/keycloak/lib/lib /keycloak-libraries
COPY src ./src
RUN javac --release 21 -Xlint:deprecation -Werror -proc:none -cp "/keycloak-libraries/main/*:/keycloak-libraries/boot/*" -d classes $(find src/main/java -name "*.java") \
 && jar --create --file duebird-keycloak.jar --date=2026-01-01T00:00:00Z -C classes . -C src/main/resources .

FROM keycloak
COPY --from=provider /build/duebird-keycloak.jar /opt/keycloak/providers/
RUN /opt/keycloak/bin/kc.sh build --db=postgres --health-enabled=true
