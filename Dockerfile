FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY api ./api
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
ENV PORT=3001
EXPOSE 3001
CMD ["node", "scripts/local-server.js"]
