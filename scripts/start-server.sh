#!/usr/bin/env bash
# 启动后端 API（Python + PostgreSQL）
# 在项目根目录执行: ./scripts/start-server.sh  或  bash scripts/start-server.sh

set -e
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "未找到 .env，请复制 .env.example 为 .env 并填写数据库等信息。"
  exit 1
fi

if [ ! -d .venv ]; then
  echo "未找到 .venv，正在创建虚拟环境并安装依赖..."
  python3 -m venv .venv
  .venv/bin/pip install -r server/requirements.txt
fi

echo "启动后端 (http://localhost:4000) ..."
exec .venv/bin/python3 server/app.py
