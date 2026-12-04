FROM oven/bun:1.4.5
WORKDIR /app
COPY package.json bun.lock ./
COPY agent/package.json agent/package.json
COPY web/package.json web/package.json
RUN bun install --frozen-lockfile --ignore-scripts --filter rentless --filter @rentless/agent
COPY generated/ generated/
COPY identity/index.ts identity/index.ts
COPY agent/src/ agent/src/
RUN bun -e 'await import("./agent/src/main.ts")'
RUN mkdir -p /data && chown bun:bun /data
USER bun
ENV NODE_ENV=production AGENT_DB=/data/rentless.sqlite PORT=8787
EXPOSE 8787
CMD ["bun","agent/src/main.ts","serve"]
