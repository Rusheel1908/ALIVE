# --- build stage: compile TypeScript ---
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- run stage: only production deps + compiled JS ---
FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# The shared demo route. Not under /app/data: docker-compose mounts a volume there, which would hide it.
COPY data/demo-route.json ./demo/demo-route.json
ENV DEMO_ROUTE_PATH=/app/demo/demo-route.json
# The PVGIS irradiance profile for the 3D hardware view.
COPY data/solar-blr.json ./demo/solar-blr.json
ENV SOLAR_PROFILE_PATH=/app/demo/solar-blr.json
EXPOSE 4000
CMD ["node", "dist/index.js"]
