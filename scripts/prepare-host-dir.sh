#!/usr/bin/env bash
# 在宿主机上准备挂载目录，将 server/ + dist/ + .env 复制到目标路径。
# 容器启动时把此目录挂载到 /app，所有文件可在宿主机直接修改。
#
# 用法：bash scripts/prepare-host-dir.sh /data/antigravity [--use-existing-dist]
# 参数1：宿主机目标目录（绝对路径）
# 参数2：可选 --use-existing-dist，跳过前端构建直接用已有 dist/

set -e
TARGET="${1:?用法: $0 <宿主机目标目录，如 /data/antigravity> [--use-existing-dist]}"
USE_EXISTING_DIST="${2:-}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "=========================================="
echo "目标目录: $TARGET"
echo "=========================================="
mkdir -p "$TARGET"

# --- server/ ---
echo "[1/3] 复制 server/ ..."
if [ -d "$TARGET/server" ]; then
  # 保留 uploads 和 file_cache 中已有的文件（用户数据）
  echo "  保留已有 uploads/ 和 file_cache/ 数据"
  rsync -a --exclude='uploads' --exclude='file_cache' --exclude='__pycache__' \
    "$REPO_ROOT/server/" "$TARGET/server/"
else
  cp -R "$REPO_ROOT/server" "$TARGET/"
  rm -rf "$TARGET/server/__pycache__" 2>/dev/null || true
fi
mkdir -p "$TARGET/server/uploads" "$TARGET/server/file_cache"

# --- dist/ ---
rm -rf "$TARGET/dist" 2>/dev/null || true
if [ "$USE_EXISTING_DIST" = "--use-existing-dist" ] && [ -d "$REPO_ROOT/dist" ]; then
  echo "[2/3] 复制 dist/（使用现有构建产物）..."
  cp -R "$REPO_ROOT/dist" "$TARGET/"
else
  echo "[2/3] 构建前端并复制 dist/ ..."
  (cd "$REPO_ROOT" && npm ci && npm run build)
  cp -R "$REPO_ROOT/dist" "$TARGET/"
fi

# --- .env ---
if [ ! -f "$TARGET/.env" ]; then
  if [ -f "$REPO_ROOT/.env.example" ]; then
    cp "$REPO_ROOT/.env.example" "$TARGET/.env"
    echo "[3/3] 已复制 .env.example -> $TARGET/.env，请编辑填写配置"
  else
    touch "$TARGET/.env"
    echo "[3/3] 已创建空 $TARGET/.env，请填写配置"
  fi
else
  echo "[3/3] 已存在 $TARGET/.env，未覆盖"
fi

echo ""
echo "=========================================="
echo "准备完成！目录结构："
echo "  $TARGET/"
echo "    ├── .env              (数据库、S3 等配置)"
echo "    ├── server/           (后端代码)"
echo "    │   ├── uploads/      (上传文件)"
echo "    │   └── file_cache/   (S3 文件缓存)"
echo "    └── dist/             (前端静态文件)"
echo ""
echo "启动命令："
echo "  方式一（docker compose）："
echo "    export HOST_DATA_DIR=$TARGET"
echo "    docker compose up -d"
echo ""
echo "  方式二（docker run）："
echo "    docker run -d \\"
echo "      --name antigravity \\"
echo "      --restart unless-stopped \\"
echo "      -p 4000:4000 \\"
echo "      --env-file $TARGET/.env \\"
echo "      -e HOST=0.0.0.0 -e PORT=4000 \\"
echo "      -v $TARGET:/app \\"
echo "      antigravity:latest"
echo "=========================================="
