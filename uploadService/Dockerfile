FROM node:22-alpine

# Install git for shallow cloning repositories
RUN apk add --no-cache git

WORKDIR /app

COPY package*.json tsconfig.json ./
RUN npm install

COPY src ./src
RUN npm run build

EXPOSE 3000

CMD ["node", "dist/index.js"]
