FROM nginx:stable-alpine@sha256:f0727776f9401cbf050049551a438f4a5343b007220b14c9432af54a0bb9a849
COPY nginx.conf /etc/nginx/nginx.conf
COPY dist/ /srv/mini/
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx"]
CMD ["-g","daemon off;"]
