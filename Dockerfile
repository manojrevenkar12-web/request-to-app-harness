FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY configs ./configs
COPY results ./results
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["npx", "tsx", "src/service/server.ts"]
