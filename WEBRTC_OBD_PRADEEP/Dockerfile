# Use standard lightweight Node.js 20 base image
FROM node:20-alpine

# Set working directory inside the container
WORKDIR /usr/src/app

# Install standard compiler tools for native modules (if wavefile or other packages require compilation)
RUN apk add --no-cache python3 make g++ gcc libtool autoconf automake

# Copy package descriptors first to leverage Docker layer caching
COPY package*.json ./

# Install production dependencies only
RUN npm ci --only=production

# Copy all remaining source files
COPY . .

# Set default production environment variables
ENV NODE_ENV=production
ENV PORT=8080

# Expose Port 8080
EXPOSE 8080

# Start the Voice Gateway
CMD [ "node", "server.js" ]
