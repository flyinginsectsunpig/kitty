# Build context: repository root.  docker build -f services/pulse/Dockerfile .
# Built for amd64 and arm64 (the production VM is ARM). A static binary on distroless: no shell, so the container
# health check is the binary itself (`/pulse -health`).
FROM --platform=$BUILDPLATFORM golang:1.27.5 AS build
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY services/pulse/go.mod services/pulse/go.sum ./
RUN go mod download
COPY services/pulse/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/pulse ./cmd/pulse

# The digest is the multi-arch index, not one platform's image. Refreshing it: README.md, "Runtime image".
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /out/pulse /pulse
EXPOSE 5090
ENTRYPOINT ["/pulse"]
