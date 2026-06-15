FROM node:22-alpine

WORKDIR /app

# Install & build @outpost/shared first
COPY shared/package.json shared/tsconfig.json ./shared/
RUN cd shared && npm install
COPY shared/src ./shared/src
RUN cd shared && npm run build

# Install & build @outpost/proxy (resolves file:../shared locally)
COPY proxy/package.json proxy/tsconfig.json ./proxy/
RUN cd proxy && npm install
COPY proxy/src ./proxy/src
RUN cd proxy && npm run build

WORKDIR /app/proxy
EXPOSE 3001

CMD ["node", "dist/index.js"]
