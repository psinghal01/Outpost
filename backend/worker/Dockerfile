FROM node:22-alpine

# Install git and bash for repository build operations
RUN apk add --no-cache git bash

# Install pnpm and yarn globally to support all package managers
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g pnpm yarn --force

WORKDIR /app

# Install & build @outpost/shared first
COPY shared/package.json shared/tsconfig.json ./shared/
RUN cd shared && npm install
COPY shared/src ./shared/src
RUN cd shared && npm run build

# Install & build @outpost/worker (resolves file:../shared locally)
COPY worker/package.json worker/tsconfig.json ./worker/
RUN cd worker && npm install
COPY worker/src ./worker/src
RUN cd worker && npm run build

WORKDIR /app/worker

CMD ["node", "dist/index.js"]
