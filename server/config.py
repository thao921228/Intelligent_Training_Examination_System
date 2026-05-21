"""
后端配置：从项目根目录 .env 统一读取，与前端共用同一配置文件。
"""
import os
from pathlib import Path

# 加载项目根目录 .env
_root = Path(__file__).resolve().parent.parent
_dotenv = _root / ".env"
if _dotenv.exists():
    from dotenv import load_dotenv
    load_dotenv(_dotenv)

# 服务
PORT = int(os.getenv("PORT", "4000"))
HOST = os.getenv("HOST", "0.0.0.0")

# PostgreSQL
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = int(os.getenv("DB_PORT", "5432"))
DB_NAME = os.getenv("DB_NAME", "training_exam")
DB_USER = os.getenv("DB_USER", "")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")

DATABASE_URL = os.getenv("DATABASE_URL")
if not DATABASE_URL and DB_USER:
    import urllib.parse
    DATABASE_URL = (
        f"postgresql://{urllib.parse.quote_plus(DB_USER)}:"
        f"{urllib.parse.quote_plus(DB_PASSWORD)}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
    )

# JWT
JWT_SECRET = os.getenv("JWT_SECRET", "change-me-in-production-use-a-long-random-string")

# 上传目录（相对 server 目录）
_upload_dir = os.getenv("UPLOAD_DIR", "uploads").strip()
if os.path.isabs(_upload_dir):
    UPLOAD_DIR = Path(_upload_dir)
else:
    UPLOAD_DIR = Path(__file__).resolve().parent / _upload_dir

# CORS（* 或逗号分隔的域名）
_cors = os.getenv("CORS_ORIGINS", "*").strip()
CORS_ORIGINS = ["*"] if _cors == "*" else [x.strip() for x in _cors.split(",") if x.strip()]

# 上传存储：local=本地目录，oss=阿里云 OSS（密钥等在系统管理或环境变量中配置）
STORAGE_TYPE = (os.getenv("STORAGE_TYPE") or "local").strip().lower()
if STORAGE_TYPE == "s3":
    STORAGE_TYPE = "oss"
if STORAGE_TYPE not in ("local", "oss"):
    STORAGE_TYPE = "local"
OSS_ACCESS_KEY_ID = (os.getenv("OSS_ACCESS_KEY_ID") or "").strip()
OSS_ACCESS_KEY_SECRET = (os.getenv("OSS_ACCESS_KEY_SECRET") or "").strip()
OSS_REGION = (os.getenv("OSS_REGION") or "cn-beijing").strip()
OSS_BUCKET_NAME = (os.getenv("OSS_BUCKET_NAME") or "ai-development").strip()

# 大模型（仅后端使用，API Key 不暴露给前端）
LLM_API_KEY = (os.getenv("LLM_API_KEY") or "").strip()
LLM_BASE_URL = (os.getenv("LLM_BASE_URL") or "https://dashscope.aliyuncs.com/compatible-mode/v1").strip().rstrip("/")
LLM_MODEL = (os.getenv("LLM_MODEL") or "qwen-max").strip()
