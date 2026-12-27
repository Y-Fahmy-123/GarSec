# Keycloak with Duebird's sign-in steps (src/), already built for PostgreSQL, so
# it can run with a read-only root filesystem. The provider is compiled against
# the libraries in the Keycloak image itself: nothing else is downloaded.
#
# That image has no package manager, so security updates, for the system and for
# Keycloak itself, come only with a newer digest here. The image scan in
# .gitea/workflows/deps.yaml says when one is due.
FROM quay.io/keycloak/keycloak@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165 AS keycloak
# 26.8.4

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
