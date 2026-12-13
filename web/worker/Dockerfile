FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS base
WORKDIR /app
ENV NODE_ENV=production
ENTRYPOINT ["node", "--permission", "--allow-fs-read=/app", "--disable-proto=throw", "--max-old-space-size=96"]

FROM base AS rpc
COPY worker/rpc.mjs ./worker/
USER 10003:10003
EXPOSE 8082
CMD ["worker/rpc.mjs"]

FROM base AS local
COPY dist/deployment.mjs ./dist/
COPY worker/socket.mjs worker/health.mjs ./worker/

FROM local AS signer
COPY dist/runtime.mjs ./dist/
COPY worker/attester.wasm worker/signer.mjs ./worker/
USER 1000:10001
CMD ["--allow-fs-read=/run/secrets/mini_attester", "--allow-fs-read=/run/mini", "--allow-fs-write=/run/mini", "worker/signer.mjs"]

FROM local AS api
COPY worker/api.mjs worker/chiado.mjs ./worker/
USER 10002:10001
EXPOSE 8081
CMD ["worker/api.mjs"]
