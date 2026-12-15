FROM node:20-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json ./
COPY prisma ./prisma
RUN npm install
COPY . .
RUN npx prisma generate
RUN npm run build

FROM node:20-alpine AS runtime
# fontconfig + fontes: necessarios para o sharp desenhar o texto das artes do LUMA SOCIAL AI.
# Para usar a fonte oficial (ex.: Sora), coloque os .ttf em backend/assets/fonts/.
RUN apk add --no-cache openssl fontconfig ttf-dejavu
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/assets/fonts/ /usr/share/fonts/luma/
RUN fc-cache -f

EXPOSE 3333

# O comando real (rodar migrations + server, ou o worker) e definido no docker-compose.yml
CMD ["node", "dist/server.js"]
