FROM node:20-slim

WORKDIR /app

# Install only production deps when present
COPY package*.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copy source
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
COPY bin/ ./bin/

# Build TypeScript
RUN npm run build

# Remove dev deps after build
RUN npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# dist/ is at dist/src/index.js after tsc with rootDir=.
CMD ["node", "dist/src/index.js"]
