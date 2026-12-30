FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
USER node
ENV HOST=0.0.0.0 PORT=3056
EXPOSE 3056
CMD ["node", "server/index.mjs"]
