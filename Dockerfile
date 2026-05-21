############################################
# Training Exam System: single image (FE+BE)
# - Build frontend to dist/
# - Run FastAPI to serve /api, /uploads, and dist/ (mounted at "/")
#
# 支持宿主机挂载：将宿主机目录挂载到 /app，可在宿主机直接修改代码和数据。
# 镜像内已包含完整运行环境（Python + LibreOffice + 前端构建产物）。
############################################

# ---------- 1) Build frontend ----------
FROM node:20-alpine AS frontend-builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig.json tsconfig.node.json postcss.config.js tailwind.config.js ./
COPY src ./src
COPY public ./public

# For single-image deployment, frontend should call same-origin /api (leave empty)
ENV VITE_API_URL=""
RUN npm run build


# ---------- 2) Build backend runtime ----------
FROM python:3.11-slim AS runtime
WORKDIR /app

# System deps:
# - libreoffice for PPT/DOC -> PDF conversion (soffice)
# - ffmpeg for video transcoding/probe (ffmpeg/ffprobe)
# - basic fonts for PDF rendering
RUN set -eux; \
  if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
    sed -i 's|http://deb.debian.org/debian|https://mirrors.tuna.tsinghua.edu.cn/debian|g' /etc/apt/sources.list.d/debian.sources; \
    sed -i 's|http://security.debian.org/debian-security|https://mirrors.tuna.tsinghua.edu.cn/debian-security|g' /etc/apt/sources.list.d/debian.sources || true; \
  else \
    sed -i 's|http://deb.debian.org/debian|https://mirrors.tuna.tsinghua.edu.cn/debian|g' /etc/apt/sources.list; \
    sed -i 's|http://security.debian.org/debian-security|https://mirrors.tuna.tsinghua.edu.cn/debian-security|g' /etc/apt/sources.list || true; \
  fi; \
  printf 'Acquire::Retries "5";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\n' > /etc/apt/apt.conf.d/80-retries; \
  apt-get update; \
  apt-get install -y --no-install-recommends \
    libreoffice \
    ffmpeg \
    fonts-dejavu \
    fonts-noto-cjk \
    fonts-wqy-microhei \
    fontconfig \
  ; \
  fc-cache -fv; \
  rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY server/requirements.txt /app/server/requirements.txt
RUN set -eux; \
    python -m pip install --upgrade pip; \
    pip install --no-cache-dir --retries 10 --timeout 180 \
      -r /app/server/requirements.txt \
      -i https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple \
    || pip install --no-cache-dir --retries 10 --timeout 180 \
      -r /app/server/requirements.txt

# 将代码和前端构建产物拷入镜像（作为默认内容）
# 挂载宿主机目录后，/app 下的内容由宿主机提供
COPY server /app/server
COPY --from=frontend-builder /app/dist /app/dist

RUN mkdir -p /app/server/uploads /app/server/file_cache

EXPOSE 4000

CMD ["python", "/app/server/app.py"]
