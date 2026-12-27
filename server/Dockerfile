# syntax=docker/dockerfile:1
# Node runs the TypeScript as it is, so there is no build stage.
FROM node:25-bookworm-slim

ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# Node 25 no longer ships corepack; --force replaces the image's yarn shims.
RUN npm install -g --force corepack@latest && corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile
COPY src ./src
COPY tvs.json ./

# A new named volume copies this directory's owner. Without it the volume would
# belong to root, and the service could not save a key.
RUN mkdir /state && chown node:node /state
VOLUME /state

USER node
EXPOSE 9140
CMD ["node", "src/main.ts"]
