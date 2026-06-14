FROM node:22-alpine

# Install git and bash for repository operations
RUN apk add --no-cache git bash

# Install pnpm and yarn globally to support all package managers
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install -g pnpm yarn --force

WORKDIR /app

COPY package*.json tsconfig.json ./
RUN npm install

COPY src ./src
RUN npm run build

CMD ["node", "dist/index.js"]
