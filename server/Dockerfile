FROM node:24-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm ci --omit=dev

# Copy source code
COPY --chown=node:node index.js security.js logger.js config.js socketProtocol.js eventHandler.js roomService.js adminService.js roomHandlers.js adminHandlers.js ./
COPY --chown=node:node votingPatterns ./votingPatterns
COPY --chown=node:node domain ./domain

USER node

# Expose port 3001
EXPOSE 3001

# Start the server
CMD ["node", "index.js"]
