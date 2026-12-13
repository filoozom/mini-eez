FROM rust:1.100.1-slim-bookworm@sha256:e7e97f5b70b6b2ddad4aa07a235d2cf56863618ea254483aebf9e93fbac6f3bc AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --locked --release --jobs 4 --bin mini-node && \
    install -m 755 target/release/mini-node /usr/local/bin/mini-node

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
COPY --from=build /usr/local/bin/mini-node /usr/local/bin/mini-node
COPY contracts/deployments/chiado.json /app/chiado.json
ENV MINI_DEPLOYMENTS=/app/chiado.json \
    MINI_L1_RPC=https://rpc.chiadochain.net \
    MINI_RPC_ADDR=0.0.0.0:8547
USER 65534:65534
EXPOSE 8547
ENTRYPOINT ["mini-node"]
CMD ["run","--follower"]
