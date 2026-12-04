FROM golang:1.27.4-alpine3.24 AS go-base

ENV CGO_ENABLED=0 GOBIN=/out GOTOOLCHAIN=local

FROM go-base AS gosu-build
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export SSL_CERT_FILE=/run/secrets/registry_ca; fi \
    && go install -trimpath -ldflags="-s -w" github.com/tianon/gosu@1.20

FROM go-base AS httpbin-build
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export SSL_CERT_FILE=/run/secrets/registry_ca; fi \
    && go install -trimpath -ldflags="-s -w" github.com/mccutchen/go-httpbin/v2/cmd/go-httpbin@v2.26.0

FROM postgres:15.20-alpine3.24 AS postgres
RUN --mount=type=secret,id=registry_ca \
    if [ -f /run/secrets/registry_ca ]; then export SSL_CERT_FILE=/run/secrets/registry_ca; fi \
    && apk upgrade --no-cache
COPY --from=gosu-build /out/gosu /usr/local/bin/gosu

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5 AS mock-api
COPY --from=httpbin-build /out/go-httpbin /usr/bin/go-httpbin
EXPOSE 8080
ENTRYPOINT ["/usr/bin/go-httpbin"]
