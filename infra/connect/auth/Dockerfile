FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN go test ./... && CGO_ENABLED=0 go build -trimpath -o /connect-auth .

FROM alpine:latest
RUN apk add --no-cache ca-certificates su-exec && adduser -D -H connect
COPY --from=build /connect-auth /usr/local/bin/connect-auth
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
EXPOSE 8090
ENTRYPOINT ["sh", "/usr/local/bin/entrypoint.sh"]
