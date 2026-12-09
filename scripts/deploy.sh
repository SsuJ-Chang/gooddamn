#!/bin/bash
# Gooddamn - 自動部署腳本

set -e

echo "🚀 開始部署 Gooddamn..."

# 1. 進入專案目錄
cd ~/gooddamn

# 2. 拉取最新代碼
echo "📥 拉取最新代碼..."
git pull --ff-only origin main

# 3. 重啟容器
echo "🔄 重啟 Docker 容器..."
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml run --rm --no-deps backend node index.js --check-config
docker compose -f docker-compose.prod.yml up -d --wait

# 4. 等待容器啟動
echo "⏳ 等待容器啟動..."
sleep 15

# 5. 檢查容器狀態
echo "✅ 檢查容器狀態..."
docker ps

echo "🎉 部署完成！"
