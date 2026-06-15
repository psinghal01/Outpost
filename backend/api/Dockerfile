FROM node:22-alpine

# Install git and openssh-client for shallow cloning HTTP(S) and SSH repositories
RUN apk add --no-cache git openssh-client

WORKDIR /app

# Install & build @outpost/shared first
COPY shared/package.json shared/tsconfig.json ./shared/
RUN cd shared && npm install
COPY shared/src ./shared/src
RUN cd shared && npm run build

# Install & build @outpost/api (resolves file:../shared locally)
COPY api/package.json api/tsconfig.json ./api/
RUN cd api && npm install
COPY api/src ./api/src
RUN cd api && npm run build

WORKDIR /app/api
EXPOSE 3000

CMD ["node", "dist/index.js"]
