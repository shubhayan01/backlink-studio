# Outreach Studio — Node/Express + better-sqlite3 with a static public/ frontend.
#
# This Render service runs on the Docker runtime, so it needs a Dockerfile in
# the repo root (render.yaml only applies to Blueprint services and is ignored
# here). A Debian (glibc) base is used on purpose: better-sqlite3's prebuilt
# binary matches glibc, and the full image also carries python3/make/g++ as a
# fallback in case it has to compile the native module from source.
FROM node:22-bookworm

WORKDIR /app

# Install dependencies first so this layer is cached unless the manifests change.
COPY package.json package-lock.json ./
RUN npm install --omit=dev

# Copy the rest of the application (seed files, public/, lib/, server.js, ...).
COPY . .

# Render injects PORT at runtime; default to its standard Docker port so the
# container is reachable even if PORT is unset. server.js binds 0.0.0.0:$PORT.
ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000

CMD ["node", "server.js"]
