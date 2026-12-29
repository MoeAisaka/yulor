FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && mkdir -p /data && chown -R node:node /app /data
COPY --chown=node:node server ./server
COPY --chown=node:node figma-plugin ./figma-plugin
USER node
ENV HOST=0.0.0.0 PORT=3055 YULOR_BRIDGE_STATE_FILE=/data/revocations.json
VOLUME ["/data"]
EXPOSE 3055
CMD ["node", "server/index.mjs"]
