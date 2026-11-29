FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=7000 \
    CHROME_PATH=/usr/bin/google-chrome

# A Debian chromium csomagból hiányzik a H.264/AAC támogatás, ezért a
# beágyazó lejátszók el sem indulnak. A Google Chrome tartalmazza a kodekeket.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates wget gnupg fonts-liberation \
 && wget -qO- https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor > /usr/share/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .

EXPOSE 7000
CMD ["node", "server.js"]
