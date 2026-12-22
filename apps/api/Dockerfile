FROM node:24-alpine

WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --workspace @vnumber/api --include-workspace-root=false

COPY apps/api apps/api
WORKDIR /workspace/apps/api

# Prisma validates the schema during image creation without connecting to this URL.
ENV DATABASE_URL=postgresql://vnumber:vnumber-local-only@postgres:5432/vnumber?schema=public
RUN npm run prisma:validate
RUN npm run prisma:generate
RUN npm run typecheck
RUN npm run build

EXPOSE 3000
CMD ["npm", "run", "start"]
