# The edge: the only way in from outside, and the few pages there are. Static files and
# one configuration file on Caddy, with no code of its own and no secrets.
FROM caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
# 2.11.9-alpine. The base image can be weeks behind Alpine's security updates.
RUN apk upgrade --no-cache && setcap -r /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
COPY site /srv
# Certificates of its own making and nothing else.
RUN mkdir -p /data /config && chown 1000:1000 /data /config
USER 1000:1000
