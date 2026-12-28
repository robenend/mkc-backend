FROM node:24-alpine AS build
# Prisma needs OpenSSL to pick the right engine.
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY prisma prisma
COPY src src
# prisma (the CLI) is a runtime dependency so migrations can run at startup.
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
RUN apk add --no-cache openssl
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./
# Uploads, when STORAGE_DRIVER=disk. Mount a volume here.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
# Apply pending migrations, encrypt any private data saved before encryption was added, then start.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/scripts/encrypt-existing.js && exec node dist/main.js"]
