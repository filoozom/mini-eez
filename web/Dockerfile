FROM scratch AS compiler
ADD --checksum=sha256:c8649f8d57f81b3244c7d2dd662efc0620d1ae296f623b347a2c616a6cfd11d8 --chmod=0444 https://binaries.soliditylang.org/wasm/soljson-v0.8.34+commit.80d5c536.js /solc-0.8.34.js

FROM nginx:stable-alpine@sha256:f0727776f9401cbf050049551a438f4a5343b007220b14c9432af54a0bb9a849
COPY nginx.conf /etc/nginx/nginx.conf
COPY dist/ /srv/mini/
COPY --from=compiler /solc-0.8.34.js /srv/mini/
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx"]
CMD ["-g","daemon off;"]
