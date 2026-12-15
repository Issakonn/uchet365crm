FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data TRUST_PROXY=1 COOKIE_SECURE=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# DEMO_MODE=1: на пустой базе при первом запуске создаются демо-задачи и сотрудники
CMD ["sh", "-c", "if [ \"$DEMO_MODE\" = \"1\" ]; then node --disable-warning=ExperimentalWarning seed-demo.js; fi; exec node --disable-warning=ExperimentalWarning server.js"]
