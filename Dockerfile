FROM apify/actor-node:22

WORKDIR /usr/src/app

# Install only the Apify SDK. The audit engine itself uses Node.js 22 built-ins only.
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# Copy only what the Actor needs at runtime; tests and local samples stay out of the image.
COPY src ./src

CMD ["node", "src/main.js"]
