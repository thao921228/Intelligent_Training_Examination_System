"""
培训考试系统后端 API（FastAPI + PostgreSQL）
启动: python3 app.py  或  uvicorn app:app --host 0.0.0.0 --port 4000
"""
import datetime
import hashlib
import os
import secrets
import subprocess
import time
import uuid
import threading
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import jwt
import requests
from fastapi import FastAPI, Depends, HTTPException, Request, UploadFile, File, Header, Body, Form, Path as PathParam, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from config import JWT_SECRET, PORT, HOST, UPLOAD_DIR, CORS_ORIGINS
import db
from llm import generate_questions as llm_generate_questions


_SCHEDULER_STOP = threading.Event()


def _scheduled_publish_loop():
    while not _SCHEDULER_STOP.is_set():
        try:
            # 课程定时发布：先做课件预处理，再正式发布
            for c in db.list_due_scheduled_courses():
                cid = int(c["id"])
                try:
                    pre = _prebuffer_course_files(cid)
                    if (pre.get("failed") or []):
                        continue
                    db.mark_course_published_now(cid, c.get("assignedEmployees") or [])
                    print(f"[scheduled-publish] course published: {cid}")
                except Exception as e:
                    print(f"[scheduled-publish] course failed: {cid} | {e}")
            # 考试定时发布：到点直接置 published=true
            for e in db.list_due_scheduled_exams():
                eid = int(e["id"])
                try:
                    db.mark_exam_published_now(eid)
                    print(f"[scheduled-publish] exam published: {eid}")
                except Exception as ex:
                    print(f"[scheduled-publish] exam failed: {eid} | {ex}")
        except Exception as e:
            print(f"[scheduled-publish] loop error: {e}")
        _SCHEDULER_STOP.wait(15)


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    _SCHEDULER_STOP.clear()
    t = threading.Thread(target=_scheduled_publish_loop, daemon=True)
    t.start()
    try:
        yield
    finally:
        _SCHEDULER_STOP.set()


app = FastAPI(title="Training Exam API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

# 动态 /uploads 路由：始终从 _effective_upload_dir()（DB 配置优先）读取文件，
# 而非 import-time 的 UPLOAD_DIR，以避免管理员在页面修改 UPLOAD_DIR 后仍指向旧目录。
@app.get("/uploads/{file_path:path}")
def serve_upload(file_path: str):
    upload_root = _effective_upload_dir()
    safe = Path(file_path).name
    full = upload_root / safe
    if not full.exists() or not full.is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(str(full))

# ---------- 前端静态资源（可选） ----------
# Docker/生产构建时可把前端 dist/ 拷贝到项目根目录的 dist/，由后端一并提供静态页面（单镜像部署）。
# 注意：必须在所有 /api 路由定义完成后再 mount 到 "/"，否则会覆盖 API 路由。
_DIST_DIR = Path(__file__).resolve().parent.parent / "dist"

NEED_CONVERT_EXTS = {".doc", ".docx", ".ppt", ".pptx"}
VIDEO_EXTS = {".mp4", ".avi", ".mov", ".webm", ".wmv", ".m4v", ".flv"}
COURSE_FILE_CACHE_DIR = Path(__file__).resolve().parent / "file_cache"
COURSE_FILE_CACHE_EXPIRY_SECONDS_DEFAULT = 86400

def _resolve_bin(env_name: str, bin_name: str) -> str:
    """解析可执行文件路径：优先环境变量，其次 PATH，再回退常见安装位置。"""
    env_val = (os.environ.get(env_name) or "").strip()
    if env_val:
        return env_val
    in_path = shutil.which(bin_name)
    if in_path:
        return in_path
    candidates = [
        f"/usr/bin/{bin_name}",                  # Debian/Ubuntu (Docker 常见)
        f"/usr/local/bin/{bin_name}",            # 通用本地安装
        f"/opt/homebrew/bin/{bin_name}",         # macOS Apple Silicon
        f"/usr/local/opt/ffmpeg/bin/{bin_name}", # macOS Homebrew 旧路径
    ]
    for p in candidates:
        if Path(p).exists():
            return p
    # 兜底返回命令名，交给系统 PATH；若不存在会在运行时给出明确错误
    return bin_name


FFMPEG_BIN = _resolve_bin("FFMPEG_BIN", "ffmpeg")
FFPROBE_BIN = _resolve_bin("FFPROBE_BIN", "ffprobe")
_aac_fix_lock = threading.Lock()
_aac_fix_in_progress = set()
_aac_fix_decision_cache = {}
_aac_fix_cancelled_courses = set()
_aac_fix_failed = {}
_aac_fix_progress = {}
# 每个输出文件一把锁：避免全局锁卡住其它视频的并行转换
_output_job_locks: dict[str, threading.Lock] = {}
_output_job_locks_meta = threading.Lock()


def _output_job_lock(out_path: Path) -> threading.Lock:
    k = str(out_path.resolve())
    with _output_job_locks_meta:
        if k not in _output_job_locks:
            _output_job_locks[k] = threading.Lock()
        return _output_job_locks[k]


def _ffmpeg_timeout_seconds(src_path: Path) -> int:
    """按体积设较长超时：约 1GB=1 小时，上限 6 小时。"""
    try:
        gb = max(src_path.stat().st_size / (1024 ** 3), 0.001)
    except Exception:
        return 3600
    # 基础 10 分钟 + 每 GB 1 小时，上限 6 小时
    return int(min(21600, max(600, gb * 3600)))


def _fix_aac_for_chrome(src_path: Path, cancel_check=None) -> Path:
    """用 ffmpeg 复制视频轨、重编 AAC 音轨，解决 Chrome AAC 解码器崩溃 (MEDIA_ERR_DECODE)。

    仅处理 .mp4 文件。兼容版缓存在 file_cache 目录，以 sha256(src)+st_size 命名。
    """
    if src_path.suffix.lower() != ".mp4":
        return src_path
    COURSE_FILE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    src_hash = hashlib.sha256(str(src_path.resolve()).encode()).hexdigest()[:20]
    out = COURSE_FILE_CACHE_DIR / f"aacfix_{src_hash}.mp4"
    if out.exists():
        _aac_fix_progress[str(out.resolve())] = {"status": "done", "percent": 100.0}
        return out
    tmp = COURSE_FILE_CACHE_DIR / f"aacfix_{src_hash}.tmp.mp4"
    timeout_sec = _ffmpeg_timeout_seconds(src_path)
    job_lock = _output_job_lock(out)
    with job_lock:
        if out.exists():
            _aac_fix_progress[str(out.resolve())] = {"status": "done", "percent": 100.0}
            return out
        try:
            if cancel_check and cancel_check():
                return src_path
            total_sec = _probe_duration_seconds(src_path)
            out_key = str(out.resolve())
            _aac_fix_progress[out_key] = {"status": "running", "percent": 0.0}
            proc = subprocess.Popen(
                [
                    FFMPEG_BIN, "-y", "-i", str(src_path),
                    "-c:v", "copy",
                    "-c:a", "aac", "-b:a", "128k",
                    "-movflags", "+faststart",
                    "-progress", "pipe:1",
                    "-nostats",
                    str(tmp),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            started = time.time()
            while True:
                if cancel_check and cancel_check():
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    try:
                        tmp.unlink()
                    except Exception:
                        pass
                    return src_path
                # 读取 ffmpeg 进度输出到日志
                line = proc.stdout.readline() if proc.stdout else None
                if line and "out_time_ms=" in line:
                    elapsed = int(time.time() - started)
                    print(f"[ffmpeg] {os.path.basename(str(src_path))} running {elapsed}s {line.strip()}")
                    try:
                        ms = int((line.strip().split("=", 1)[1] or "0").strip())
                        cur_sec = ms / 1_000_000
                        percent = 0.0
                        if total_sec > 0.1:
                            percent = min(99.5, max(0.0, (cur_sec / total_sec) * 100.0))
                        _aac_fix_progress[out_key] = {"status": "running", "percent": percent}
                    except Exception:
                        pass
                rc = proc.poll()
                if rc is not None:
                    if rc != 0:
                        stderr = proc.stderr.read() if proc.stderr else ""
                        print(f"[ffmpeg] stderr: {stderr[-500:]}")
                        raise subprocess.CalledProcessError(rc, proc.args, stderr=stderr)
                    break
                if (time.time() - started) > timeout_sec:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    print(f"[ffmpeg] killed after {timeout_sec}s deadline for {os.path.basename(str(src_path))}")
                    raise subprocess.TimeoutExpired(proc.args, timeout_sec)
                # 有进度则不必 sleep，无进度时稍等避免忙轮询
                if not line or "progress=continue" not in line:
                    time.sleep(0.2)
            tmp.rename(out)
            _aac_fix_progress[out_key] = {"status": "done", "percent": 100.0}
            return out
        except subprocess.TimeoutExpired:
            try:
                tmp.unlink()
            except Exception:
                pass
            print(f"[aac-fix] ffmpeg 超时 ({timeout_sec}s), 回退原文件: {src_path}")
            _aac_fix_progress[str(out.resolve())] = {"status": "timeout", "percent": 0.0}
            return src_path
        except subprocess.CalledProcessError as e:
            try:
                tmp.unlink()
            except Exception:
                pass
            print(f"[aac-fix] ffmpeg 失败, 回退原文件: {src_path} | {str(e.stderr)[-300:] if e.stderr else 'no stderr'}")
            _aac_fix_progress[str(out.resolve())] = {"status": "error", "percent": 0.0}
            return src_path


def _is_course_cancelled(course_id: Optional[int]) -> bool:
    return course_id is not None and int(course_id) in _aac_fix_cancelled_courses


def _cancel_aac_fix_for_course(course_id: int):
    _aac_fix_cancelled_courses.add(int(course_id))


def _is_knowledge_linked_file(fobj: dict, kb_assets: list[dict]) -> bool:
    """知识库来源文件或已同步到知识库的文件，不参与课程删除时的本地物理删除。"""
    fid = str(fobj.get("id") or "")
    if fid.startswith("kb-"):
        return True
    if fobj.get("fromKnowledge") or fobj.get("knowledgeAssetId"):
        return True
    refs = {
        str(fobj.get("url") or "").strip(),
        str(fobj.get("previewPath") or "").strip(),
        str(fobj.get("localPathOriginal") or "").strip(),
        str(fobj.get("localCachePath") or "").strip(),
        str(fobj.get("ossObjectKey") or "").strip(),
    }
    refs = {r for r in refs if r}
    if not refs:
        return False
    for a in kb_assets:
        a_refs = {
            str(a.get("url") or "").strip(),
            str(a.get("previewPath") or "").strip(),
            str(a.get("localCachePath") or "").strip(),
            str(a.get("ossObjectKey") or "").strip(),
        }
        a_refs = {r for r in a_refs if r}
        if refs.intersection(a_refs):
            return True
    return False


def _resolve_course_local_path(ref: str, upload_dir: Path, cache_dir: Path) -> Optional[Path]:
    s = (ref or "").strip()
    if not s:
        return None
    p = Path(s)
    candidates: list[Path] = []
    if p.is_absolute():
        candidates.append(p)
    if s.startswith("/uploads/"):
        candidates.append((upload_dir / Path(s[len("/uploads/"):]).name).resolve())
    elif s.startswith("uploads/"):
        candidates.append((upload_dir / Path(s[len("uploads/"):]).name).resolve())
    elif not p.is_absolute():
        name = Path(s).name
        if name:
            candidates.append((upload_dir / name).resolve())
            candidates.append((cache_dir / name).resolve())

    up = upload_dir.resolve()
    cp = cache_dir.resolve()
    for c in candidates:
        try:
            rc = c.resolve()
            if rc.is_relative_to(up) or rc.is_relative_to(cp):
                return rc
        except Exception:
            continue
    return None


def _cleanup_course_local_files(course_id: int, lessons: list[dict]):
    """删除课程后清理本地课件文件（上传原件 + 转换件），但跳过知识库相关文件。"""
    try:
        kb_assets = db.list_knowledge_assets()
    except Exception:
        kb_assets = []
    upload_dir = _effective_upload_dir()
    cache_dir = _course_cache_dir()
    to_delete: set[Path] = set()
    skipped_knowledge = 0

    for lesson in lessons or []:
        for fobj in (lesson.get("files") or []):
            if not isinstance(fobj, dict):
                continue
            if _is_knowledge_linked_file(fobj, kb_assets):
                skipped_knowledge += 1
                continue
            refs = [
                str(fobj.get("url") or ""),
                str(fobj.get("previewPath") or ""),
                str(fobj.get("localPathOriginal") or ""),
                str(fobj.get("localCachePath") or ""),
            ]
            for ref in refs:
                p = _resolve_course_local_path(ref, upload_dir, cache_dir)
                if not p:
                    continue
                to_delete.add(p)
                # 视频原件对应的兼容转换件（aacfix）也一并删除
                if p.suffix.lower() == ".mp4":
                    try:
                        to_delete.add(_aac_fix_output_path(p).resolve())
                    except Exception:
                        pass

    deleted = 0
    for p in to_delete:
        try:
            if p.exists() and p.is_file():
                p.unlink()
                deleted += 1
        except Exception:
            pass
    print(f"[course-delete-cleanup] course={course_id} deleted_files={deleted} skipped_knowledge={skipped_knowledge}")


def _schedule_aac_fix_async(src_abs: str, course_id: Optional[int] = None):
    """在后台线程中异步运行 AAC 转换，不阻塞上传/保存请求。"""
    def _run():
        p = Path(src_abs)
        if not p.exists() or p.suffix.lower() != ".mp4":
            return
        if _is_course_cancelled(course_id):
            return
        try:
            fixed = _fix_aac_for_chrome(p, cancel_check=lambda: _is_course_cancelled(course_id))
            print(f"[aac-fix-async] 转换完成: {fixed}")
        except Exception as e:
            print(f"[aac-fix-async] 后台转换失败: {src_abs} | {e}")
    t = threading.Thread(target=_run, daemon=True)
    t.start()


def _need_aac_fix(src_path: Path) -> bool:
    """先检测再转换：仅在音轨信息异常/可疑时才做 AAC 重编码。"""
    if src_path.suffix.lower() != ".mp4":
        return False
    try:
        stat = src_path.stat()
    except Exception:
        return False

    cache_key = str(src_path.resolve())
    sig = (int(stat.st_mtime), int(stat.st_size))
    cached = _aac_fix_decision_cache.get(cache_key)
    if cached and cached.get("sig") == sig:
        return bool(cached.get("need_fix"))

    need_fix = False
    try:
        probe = subprocess.run(
            [
                FFPROBE_BIN,
                "-v", "error",
                "-select_streams", "a:0",
                "-show_entries", "stream=codec_name,profile,sample_rate,channels",
                "-of", "json",
                str(src_path),
            ],
            capture_output=True,
            timeout=10,
            check=True,
        )
        payload = json.loads(probe.stdout.decode("utf-8", errors="ignore") or "{}")
        streams = payload.get("streams") or []
        if not streams:
            # 无音轨不需要 AAC 兼容修复
            need_fix = False
        else:
            s0 = streams[0] or {}
            codec = str(s0.get("codec_name") or "").lower()
            profile = str(s0.get("profile") or "").lower()
            sample_rate = str(s0.get("sample_rate") or "").strip()
            channels = int(s0.get("channels") or 0)
            # 仅对 AAC 且参数可疑时进行修复；常规可播放 AAC 直接放行。
            suspicious_aac = codec == "aac" and (
                channels <= 0 or
                not sample_rate or
                "unknown" in profile
            )
            # ffprobe 能识别为常见编码（aac/mp3/opus/ac3/eac3）时不强制转换
            unknown_codec = codec not in {"aac", "mp3", "opus", "ac3", "eac3"}
            need_fix = suspicious_aac or unknown_codec
    except Exception:
        # 检测失败时保守处理：不拦截播放，不强制转换
        need_fix = False

    _aac_fix_decision_cache[cache_key] = {"sig": sig, "need_fix": need_fix}
    return need_fix


def _source_sig(src_path: Path) -> tuple[int, int]:
    st = src_path.stat()
    return (int(st.st_mtime), int(st.st_size))


def _ensure_aac_fix_started(src_path: Path, course_id: Optional[int] = None, force_fix: bool = False) -> tuple[Path, bool]:
    """确保 AAC 修复任务已启动。返回 (aac_fix_out_path, pending)。"""
    if src_path.suffix.lower() != ".mp4":
        return (src_path, False)
    src_sig = None
    try:
        src_sig = _source_sig(src_path)
    except Exception:
        return (src_path, False)

    COURSE_FILE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    src_hash = hashlib.sha256(str(src_path.resolve()).encode()).hexdigest()[:20]
    out = COURSE_FILE_CACHE_DIR / f"aacfix_{src_hash}.mp4"
    if out.exists():
        _aac_fix_failed.pop(str(out.resolve()), None)
        return (out, False)
    failed_sig = _aac_fix_failed.get(str(out.resolve()))
    if failed_sig and failed_sig == src_sig:
        # 转换已失败过（超时/ffmpeg 错误）：直接回退原片，避免无限 409
        return (src_path, False)

    key = str(out.resolve())
    start_task = False
    with _aac_fix_lock:
        if out.exists():
            return (out, False)
        if key not in _aac_fix_in_progress:
            _aac_fix_in_progress.add(key)
            start_task = True

    if start_task:
        def _run_async():
            try:
                fixed = _fix_aac_for_chrome(src_path, cancel_check=lambda: _is_course_cancelled(course_id))
                if str(fixed.resolve()) != key:
                    try:
                        _aac_fix_failed[key] = _source_sig(src_path)
                    except Exception:
                        _aac_fix_failed[key] = (-1, -1)
                else:
                    _aac_fix_failed.pop(key, None)
            except Exception as e:
                print(f"[aac-fix] 异步转换失败: {src_path} | {e}")
                try:
                    _aac_fix_failed[key] = _source_sig(src_path)
                except Exception:
                    _aac_fix_failed[key] = (-1, -1)
            finally:
                with _aac_fix_lock:
                    _aac_fix_in_progress.discard(key)

        t = threading.Thread(target=_run_async, daemon=True)
        t.start()
    return (out, True)


def _aac_fix_output_path(src_path: Path) -> Path:
    """返回指定源视频对应的兼容版输出路径（file_cache）。"""
    src_hash = hashlib.sha256(str(src_path.resolve()).encode()).hexdigest()[:20]
    return COURSE_FILE_CACHE_DIR / f"aacfix_{src_hash}.mp4"


def _probe_duration_seconds(src_path: Path) -> float:
    try:
        probe = subprocess.run(
            [
                FFPROBE_BIN, "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(src_path),
            ],
            capture_output=True,
            timeout=10,
            check=True,
            text=True,
        )
        return float((probe.stdout or "0").strip() or 0)
    except Exception:
        return 0.0

# 系统配置键（可在管理端编辑，优先于 .env）
CONFIG_KEYS = [
    "PORT",
    "HOST",
    "JWT_SECRET",
    "JWT_EXPIRE_DAYS",
    "CORS_ORIGINS",
    "DB_HOST",
    "DB_PORT",
    "DB_NAME",
    "DB_USER",
    "DB_PASSWORD",
    "LLM_API_KEY",
    "LLM_BASE_URL",
    "LLM_MODEL",
    "STORAGE_TYPE",
    "UPLOAD_DIR",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "OSS_REGION",
    "OSS_BUCKET_NAME",
    "OSS_OBJECT_PREFIX",
    "FILE_CACHE_EXPIRY_SECONDS",
]

# 默认值（当 DB 与 env 均无时使用）
_CONFIG_DEFAULTS = {
    "PORT": "4000",
    "HOST": "0.0.0.0",
    "JWT_SECRET": "change-me-in-production-use-a-long-random-string",
    "JWT_EXPIRE_DAYS": "7",
    "CORS_ORIGINS": "*",
    "DB_HOST": "localhost",
    "DB_PORT": "5432",
    "DB_NAME": "training_exam",
    "DB_USER": "",
    "DB_PASSWORD": "",
    "LLM_API_KEY": "",
    "LLM_BASE_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "LLM_MODEL": "qwen-max",
    "STORAGE_TYPE": "local",
    "UPLOAD_DIR": "uploads",
    "OSS_ACCESS_KEY_ID": "",
    "OSS_ACCESS_KEY_SECRET": "",
    "OSS_REGION": "cn-beijing",
    "OSS_BUCKET_NAME": "ai-development",
    "OSS_OBJECT_PREFIX": "trainexam",
    "FILE_CACHE_EXPIRY_SECONDS": str(COURSE_FILE_CACHE_EXPIRY_SECONDS_DEFAULT),
}

_SSO_DEFAULTS = {
    "enabled": False,
    "algorithm": "HS256",
    "shared_secret": "",
    "issuer": "external-system",
    "audience": "training-exam",
    "employee_id_claim": "employeeId",
    "max_skew_seconds": 120,
    "auto_create_user": False,
    "auto_user_role": "employee",
    "dev_ticket_enabled": False,
}

# ---------- AI 出题任务（分批进度） ----------
_AI_JOBS: dict[str, dict] = {}
_AI_JOBS_LOCK = threading.Lock()


def get_system_config():
    """合并 DB 与 env，返回全部系统配置（用于管理端展示与运行时读取）。"""
    raw = db.get_all_config()
    out = {}
    for k in CONFIG_KEYS:
        v = raw.get(k)
        if v is not None and str(v).strip() != "":
            out[k] = str(v).strip()
        else:
            env_v = os.getenv(k)
            if env_v is not None and str(env_v).strip() != "":
                out[k] = str(env_v).strip()
            else:
                out[k] = _CONFIG_DEFAULTS.get(k, "")
    return out


def _get_sso_internal_config():
    raw = db.get_all_config()
    return {
        "enabled": str(raw.get("SSO_ENABLED", "false")).strip().lower() in ("1", "true", "yes", "on"),
        "algorithm": str(raw.get("SSO_ALGORITHM", _SSO_DEFAULTS["algorithm"])).strip() or "HS256",
        "shared_secret": str(raw.get("SSO_SHARED_SECRET", _SSO_DEFAULTS["shared_secret"])).strip(),
        "issuer": str(raw.get("SSO_ISSUER", _SSO_DEFAULTS["issuer"])).strip(),
        "audience": str(raw.get("SSO_AUDIENCE", _SSO_DEFAULTS["audience"])).strip(),
        "employee_id_claim": str(raw.get("SSO_EMPLOYEE_ID_CLAIM", _SSO_DEFAULTS["employee_id_claim"])).strip() or "employeeId",
        "max_skew_seconds": int(raw.get("SSO_MAX_SKEW_SECONDS", _SSO_DEFAULTS["max_skew_seconds"]) or 120),
        "auto_create_user": str(raw.get("SSO_AUTO_CREATE_USER", "false")).strip().lower() in ("1", "true", "yes", "on"),
        "auto_user_role": str(raw.get("SSO_AUTO_USER_ROLE", _SSO_DEFAULTS["auto_user_role"])).strip() or "employee",
        "dev_ticket_enabled": str(raw.get("SSO_DEV_TICKET_ENABLED", "false")).strip().lower() in ("1", "true", "yes", "on"),
    }


def _validate_sso_config(cfg: dict):
    if cfg.get("algorithm") not in ("HS256",):
        raise HTTPException(status_code=400, detail="algorithm 当前仅支持 HS256")
    if int(cfg.get("max_skew_seconds") or 0) < 0 or int(cfg.get("max_skew_seconds") or 0) > 600:
        raise HTTPException(status_code=400, detail="maxSkewSeconds 应在 0～600 之间")
    if (cfg.get("auto_user_role") or "employee") not in ("employee", "sub_admin"):
        raise HTTPException(status_code=400, detail="autoUserRole 仅可为 employee 或 sub_admin")
    if not (cfg.get("employee_id_claim") or "").strip():
        raise HTTPException(status_code=400, detail="employeeIdClaim 不能为空")


def _sso_public(cfg: dict):
    secret = (cfg.get("shared_secret") or "").strip()
    has_secret = bool(secret)
    return {
        "enabled": bool(cfg.get("enabled")),
        "algorithm": cfg.get("algorithm") or "HS256",
        "issuer": cfg.get("issuer") or "",
        "audience": cfg.get("audience") or "",
        "employeeIdClaim": cfg.get("employee_id_claim") or "employeeId",
        "maxSkewSeconds": int(cfg.get("max_skew_seconds") or 120),
        "autoCreateUser": bool(cfg.get("auto_create_user")),
        "autoUserRole": cfg.get("auto_user_role") or "employee",
        "devTicketEnabled": bool(cfg.get("dev_ticket_enabled")),
        "hasSecret": has_secret,
        "sharedSecret": "***" if has_secret else "",
    }


def _save_sso_config(cfg: dict):
    db.set_config_batch({
        "SSO_ENABLED": "true" if cfg["enabled"] else "false",
        "SSO_ALGORITHM": cfg["algorithm"],
        "SSO_SHARED_SECRET": cfg["shared_secret"],
        "SSO_ISSUER": cfg["issuer"],
        "SSO_AUDIENCE": cfg["audience"],
        "SSO_EMPLOYEE_ID_CLAIM": cfg["employee_id_claim"],
        "SSO_MAX_SKEW_SECONDS": str(int(cfg["max_skew_seconds"])),
        "SSO_AUTO_CREATE_USER": "true" if cfg["auto_create_user"] else "false",
        "SSO_AUTO_USER_ROLE": cfg["auto_user_role"],
        "SSO_DEV_TICKET_ENABLED": "true" if cfg["dev_ticket_enabled"] else "false",
    })


def _encode_auth_token(user_id: str):
    secret = get_system_config().get("JWT_SECRET") or JWT_SECRET
    expire_days = int(get_system_config().get("JWT_EXPIRE_DAYS") or "7")
    return jwt.encode(
        {
            "userId": str(user_id),
            "exp": datetime.datetime.utcnow() + datetime.timedelta(days=expire_days),
        },
        secret,
        algorithm="HS256",
    )


def _effective_upload_dir() -> Path:
    """实际上传目录：与系统配置（DB）中的 UPLOAD_DIR 一致；相对路径相对于 server 目录。"""
    cfg = get_system_config()
    raw = (cfg.get("UPLOAD_DIR") or "").strip()
    if not raw:
        return UPLOAD_DIR
    p = Path(raw) if Path(raw).is_absolute() else (Path(__file__).resolve().parent / raw)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _course_cache_base() -> Path:
    COURSE_FILE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return COURSE_FILE_CACHE_DIR


def _course_cache_expiry_seconds() -> int:
    cfg = get_system_config()
    raw = (cfg.get("FILE_CACHE_EXPIRY_SECONDS") or str(COURSE_FILE_CACHE_EXPIRY_SECONDS_DEFAULT)).strip()
    try:
        val = int(raw)
    except ValueError:
        val = COURSE_FILE_CACHE_EXPIRY_SECONDS_DEFAULT
    return max(60, val)


def get_upload_config():
    """合并 DB 系统配置与 .env defaults，返回上传相关配置。"""
    cfg = get_system_config()
    st = (cfg.get("STORAGE_TYPE") or "local").strip().lower() or "local"
    if st == "s3":
        st = "oss"
    if st not in ("local", "oss"):
        st = "local"
    return {
        "STORAGE_TYPE": st,
        "UPLOAD_DIR": (cfg.get("UPLOAD_DIR") or "uploads").strip(),
        "OSS_ACCESS_KEY_ID": (cfg.get("OSS_ACCESS_KEY_ID") or "").strip(),
        "OSS_ACCESS_KEY_SECRET": (cfg.get("OSS_ACCESS_KEY_SECRET") or "").strip(),
        "OSS_REGION": (cfg.get("OSS_REGION") or "cn-beijing").strip(),
        "OSS_BUCKET_NAME": (cfg.get("OSS_BUCKET_NAME") or "ai-development").strip(),
        "OSS_OBJECT_PREFIX": (cfg.get("OSS_OBJECT_PREFIX") or "trainexam").strip(),
        "FILE_CACHE_EXPIRY_SECONDS": str(cfg.get("FILE_CACHE_EXPIRY_SECONDS") or COURSE_FILE_CACHE_EXPIRY_SECONDS_DEFAULT),
    }


def _download_source_bytes(
    url: str = "",
    oss_object_key: Optional[str] = None,
    oss_bucket_name: Optional[str] = None,
    oss_region: Optional[str] = None,
) -> bytes:
    """与当前存储配置一致时优先用 OSS SDK 下载；否则 HTTP GET（兼容历史外链）。"""
    upload_cfg = get_upload_config()
    if upload_cfg.get("STORAGE_TYPE") == "oss":
        from oss_storage import download_url_to_bytes, get_object_bytes

        if oss_object_key and oss_bucket_name:
            oss_cfg = dict(upload_cfg)
            oss_cfg["OSS_BUCKET_NAME"] = oss_bucket_name
            if oss_region:
                oss_cfg["OSS_REGION"] = oss_region
            return get_object_bytes(oss_cfg, oss_object_key)
        try:
            return download_url_to_bytes(upload_cfg, url)
        except ValueError:
            pass
    if not url:
        raise ValueError("缺少下载地址")
    r = requests.get(url, timeout=120, stream=True)
    r.raise_for_status()
    return r.content


def convert_to_pdf(input_path: Path, out_dir: Optional[Path] = None) -> Optional[Path]:
    ext = input_path.suffix.lower()
    if ext not in NEED_CONVERT_EXTS:
        return None
    out_dir = out_dir or _effective_upload_dir()
    cmd = [
        "soffice", "--headless", "--convert-to", "pdf",
        "--outdir", str(out_dir), str(input_path),
    ]
    # 禁用 DISPLAY，避免 LibreOffice 在服务器上弹窗
    env = {k: v for k, v in os.environ.items()}
    env["DISPLAY"] = ""
    try:
        subprocess.run(cmd, check=True, capture_output=True, timeout=60, env=env)
        pdf_path = out_dir / (input_path.stem + ".pdf")
        return pdf_path if pdf_path.exists() else None
    except (subprocess.CalledProcessError, FileNotFoundError, subprocess.TimeoutExpired):
        return None


def get_current_user(authorization: Optional[str] = Header(default=None, alias="Authorization")):
    token = None
    if authorization:
        auth = authorization
        if auth.startswith("Bearer "):
            token = auth[7:]
    return _verify_jwt_token(token)


def get_stream_user(authorization: Optional[str] = Header(default=None, alias="Authorization"), token: Optional[str] = Query(default=None)):
    """用于媒体流（video/audio 标签不支持自定义 header，可通过 ?token= 传参）。"""
    auth_token = None
    if authorization and authorization.startswith("Bearer "):
        auth_token = authorization[7:]
    return _verify_jwt_token(auth_token or token)


def _verify_jwt_token(token: Optional[str]) -> dict:
    if not token:
        raise HTTPException(status_code=401, detail="未登录或登录已过期")
    secret = get_system_config().get("JWT_SECRET") or JWT_SECRET
    try:
        payload = jwt.decode(token, secret, algorithms=["HS256"])
        user_id = payload.get("userId")
        if not user_id:
            raise HTTPException(status_code=401, detail="登录已过期，请重新登录")
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="登录已过期，请重新登录")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="登录凭证无效，请重新登录")
    user = db.find_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=401, detail="用户不存在")
    return db.user_from_row(user)


def admin_only(user: dict = Depends(get_current_user)):
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="仅主管理员可操作")
    return user


def admin_or_subadmin(user: dict = Depends(get_current_user)):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    return user


def _normalize_shared_sub_admin_ids(shared_ids_raw) -> list[int]:
    vals = shared_ids_raw if isinstance(shared_ids_raw, list) else []
    sub_admin_ids = {
        int(u["id"]) for u in db.list_users() if (u.get("role") == "sub_admin" and str(u.get("id", "")).isdigit())
    }
    out: list[int] = []
    for v in vals:
        try:
            n = int(v)
        except (TypeError, ValueError):
            continue
        if n in sub_admin_ids and n not in out:
            out.append(n)
    return out


def _can_manage_shared_folder(folder: dict, user: dict) -> bool:
    if not folder or not user:
        return False
    if user.get("role") == "admin":
        return True
    uid = str(user.get("id"))
    if str(folder.get("ownerId")) == uid:
        return True
    shared = folder.get("sharedWithIds") or []
    return uid in {str(x) for x in shared}


def _can_manage_course(course: dict, user: dict) -> bool:
    if not course or not user:
        return False
    if user.get("role") == "admin":
        return True
    uid = str(user.get("id"))
    if str(course.get("ownerId") or "") == uid:
        return True
    folder_id = course.get("folderId")
    if folder_id:
        folder = db.get_course_folder(int(folder_id))
        if folder and _can_manage_shared_folder(folder, user):
            return True
    return False


def _can_manage_exam(exam: dict, user: dict) -> bool:
    if not exam or not user:
        return False
    if user.get("role") == "admin":
        return True
    uid = str(user.get("id"))
    if str(exam.get("ownerId") or "") == uid:
        return True
    folder_id = exam.get("folderId")
    if folder_id:
        folder = db.get_exam_folder(int(folder_id))
        if folder and _can_manage_shared_folder(folder, user):
            return True
    course_id = exam.get("courseId")
    if course_id:
        course = db.get_course(int(course_id))
        if course and _can_manage_course(course, user):
            return True
    return False


def _can_employee_access_exam(exam: dict, user: dict) -> bool:
    """员工访问考试权限：独立考试看考试分配；课时考试看课程分配。"""
    if not exam or not user:
        return False
    if user.get("role") != "employee":
        return True
    uid = str(user.get("id"))
    if exam.get("lessonId"):
        course = db.get_course(int(exam["courseId"]))
        return bool(course) and uid in {str(x) for x in (course.get("assignedEmployees") or [])}
    assigned = {str(x) for x in (exam.get("assignedEmployees") or [])}
    return bool(exam.get("published")) and uid in assigned


def _can_view_course_via_shared_exam(course_id: int, user: dict) -> bool:
    """允许通过已共享的考试目录查看课程维度统计数据。"""
    if not user or user.get("role") == "employee":
        return False
    if user.get("role") == "admin":
        return True
    exams = db.list_exams(course_id, scope="standalone")
    return any(_can_manage_exam(exam, user) for exam in exams)


# ---------- 健康检查 ----------
@app.get("/api/health")
def health():
    return {"status": "ok"}


# ---------- 文件上传 ----------
@app.post("/api/upload")
async def upload(
    file: UploadFile = File(...),
    path: str = Form(default=""),
    autoConvertVideo: str = Form(default="0"),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="No file uploaded")
    cfg = get_upload_config()
    storage_type = cfg["STORAGE_TYPE"] if cfg["STORAGE_TYPE"] in ("local", "oss") else "local"
    ext = Path(file.filename).suffix.lower()
    unique = f"{uuid.uuid4().hex[:12]}{ext}"
    content = await file.read()
    final_type = file.content_type or "application/octet-stream"

    auto_convert_video = _to_bool(autoConvertVideo)

    if storage_type == "oss":
        from oss_storage import build_object_key, put_object_bytes

        if not cfg.get("OSS_ACCESS_KEY_ID") or not cfg.get("OSS_ACCESS_KEY_SECRET"):
            raise HTTPException(status_code=500, detail="OSS 未配置完整（OSS_ACCESS_KEY_ID、OSS_ACCESS_KEY_SECRET）")
        if not cfg.get("OSS_BUCKET_NAME"):
            raise HTTPException(status_code=500, detail="OSS 未配置 OSS_BUCKET_NAME")
        try:
            object_key = build_object_key(str(path or "").strip(), unique, cfg.get("OSS_OBJECT_PREFIX") or "trainexam")
            put_object_bytes(cfg, object_key, content, content_type=final_type)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"OSS 上传失败: {e}") from e
        # 知识库上传：直接存对象存储，不做本地缓冲；课时/考试在使用时再下载/缓冲
        is_knowledge_upload = str(path or "").strip().startswith("knowledge/")
        # OSS 模式下：非知识库视频可额外缓冲一份到本地缓存目录，便于学习时命中本地文件
        local_cache_path = None
        if (not is_knowledge_upload) and ext in VIDEO_EXTS:
            cache_base = _course_cache_base()
            cached_name = f"{uuid.uuid4().hex[:20]}_upload{ext}"
            cached_full = cache_base / cached_name
            try:
                cached_full.write_bytes(content)
                # 统一约定：localCachePath 始终返回绝对路径（便于后端直接读取）
                local_cache_path = str(cached_full.resolve())
                # 仅勾选“上传后自动转换”时才启动后台转换
                if auto_convert_video:
                    _schedule_aac_fix_async(local_cache_path)
            except Exception:
                local_cache_path = None
        return {
            "id": unique,
            "originalName": file.filename,
            "size": len(content),
            "type": final_type,
            "url": "",
            "ossObjectKey": object_key,
            "ossBucketName": cfg.get("OSS_BUCKET_NAME") or "",
            "ossRegion": cfg.get("OSS_REGION") or "cn-beijing",
            "localCachePath": local_cache_path,
            "autoConvertVideo": auto_convert_video,
        }
    # 本地存储：保留原始文件路径；PPT/Word 上传时即转 PDF，首学可直接用 preview_path
    eff_upload = _effective_upload_dir()
    dest = eff_upload / unique
    dest.write_bytes(content)
    public_url = f"/uploads/{unique}"
    preview_path = None
    if ext in NEED_CONVERT_EXTS:
        pdf_path = convert_to_pdf(dest, out_dir=eff_upload)
        if pdf_path:
            preview_path = f"/uploads/{pdf_path.name}"
    # 仅勾选“上传后自动转换”时才启动后台转换
    if ext in VIDEO_EXTS and auto_convert_video:
        _schedule_aac_fix_async(str(dest.resolve()))
    return {
        "id": unique,
        "originalName": file.filename,
        "size": len(content),
        "type": final_type,
        "url": public_url,
        "previewPath": preview_path,
        "localCachePath": str(dest.resolve()),  # 本地存储：绝对磁盘路径
        "autoConvertVideo": auto_convert_video,
    }


# ---------- 课程文件预览（OSS 等外链先缓冲到本地再返回，便于页内预览）----------
def _media_type_from_path(path_or_url: str) -> str:
    path = path_or_url.split("?")[0].lower()
    if path.endswith(".pdf"):
        return "application/pdf"
    if path.endswith(".mp4"):
        return "video/mp4"
    if path.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if path.endswith(".png"):
        return "image/png"
    if path.endswith(".gif"):
        return "image/gif"
    if path.endswith(".webp"):
        return "image/webp"
    return "application/octet-stream"


def _normalize_local_upload_url(url: str) -> str:
    """将前端拼上 API 基址后的 ``http(s)://host/uploads/...`` 规范为 ``/uploads/...``，走本地文件分支。"""
    u = (url or "").strip()
    if not u:
        return u
    if u.startswith("http://") or u.startswith("https://"):
        try:
            from urllib.parse import urlparse

            path = (urlparse(u).path or "").split("?")[0]
            if path.startswith("/uploads/"):
                return path
        except Exception:
            pass
    return u


def _schedule_lesson_video_checks(course_id: int, files: list):
    """课时保存后立即检查视频音轨，必要时启动后台转换。"""
    if not files:
        return
    upload_root = _effective_upload_dir().resolve()
    for fobj in files:
        try:
            if not _to_bool(fobj.get("autoConvertVideo", False)):
                continue
            url = _normalize_local_upload_url((fobj.get("url") or "").strip())
            local_cache = str(fobj.get("localCachePath") or "").strip()
            candidate: Optional[Path] = None
            if local_cache and local_cache.startswith("/"):
                p = Path(local_cache).resolve()
                if p.exists():
                    candidate = p
            elif url.startswith("/") and not url.startswith("//"):
                base = url.split("?")[0].strip("/")
                if base.startswith("uploads/"):
                    base = base[len("uploads/"):]
                p = (upload_root / Path(base).name).resolve()
                if p.is_relative_to(upload_root) and p.exists():
                    candidate = p
            if candidate and candidate.suffix.lower() == ".mp4":
                _schedule_aac_fix_async(str(candidate), course_id=course_id)
        except Exception:
            continue


def _to_bool(value: object) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


@app.get("/api/file/preview")
def file_preview(
    url: str = "",
    user: dict = Depends(get_current_user),
):
    """对外链（如阿里云 OSS）先下载到本地缓冲再以 inline 方式返回，供页内预览；本地 /uploads 不经过此接口。"""
    from urllib.parse import unquote, urlparse

    if not url or not url.strip():
        raise HTTPException(status_code=400, detail="缺少 url 参数")
    raw = unquote(url.strip())
    if not raw.startswith("http://") and not raw.startswith("https://"):
        raise HTTPException(status_code=400, detail="仅支持 http(s) 外链缓冲预览")
    parsed = urlparse(raw)
    expiry_sec = _course_cache_expiry_seconds()
    cache_base = _course_cache_base()
    ext = Path(parsed.path).suffix or ".bin"
    if len(ext) > 16:
        ext = ".bin"
    safe_ext = "".join(c for c in ext if c.isalnum() or c in "._-") or ".bin"
    # 使用稳定键：OSS 虚拟主机 URL 用 object key，其它用完整 URL
    upload_cfg = get_upload_config()
    cache_key_stem = raw
    if upload_cfg.get("STORAGE_TYPE") == "oss":
        from oss_storage import object_key_from_public_url

        bk = (upload_cfg.get("OSS_BUCKET_NAME") or "").strip()
        rgn = (upload_cfg.get("OSS_REGION") or "cn-beijing").strip()
        okey = object_key_from_public_url(raw, bk, rgn)
        if okey:
            cache_key_stem = okey
    cache_key = hashlib.sha256(cache_key_stem.encode()).hexdigest()[:32] + safe_ext
    cache_path = cache_base / cache_key
    # 若是 PPT/Word，则预览一律转为 PDF，避免浏览器直接下载原文件导致无法预览
    is_doc_like = ext.lower() in NEED_CONVERT_EXTS
    if is_doc_like:
        pdf_name = Path(cache_key).stem + ".pdf"
        preview_target = cache_base / pdf_name
    else:
        preview_target = cache_path
    now = time.time()
    if preview_target.exists() and (now - preview_target.stat().st_mtime) < expiry_sec:
        return FileResponse(
            str(preview_target),
            media_type=_media_type_from_path(str(preview_target)),
            headers={"Content-Disposition": "inline"},
        )
    try:
        data = _download_source_bytes(raw)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"从源站拉取文件失败: {e}") from e
    cache_path.write_bytes(data)

    target_path: Path = cache_path
    if is_doc_like:
        # 对象存储中的 PPT/Word 首次访问时立即转为 PDF，后续直接使用 PDF 做预览，避免自动下载
        pdf_path = convert_to_pdf(cache_path, out_dir=cache_base)
        if pdf_path and pdf_path.exists():
            target_path = pdf_path

    return FileResponse(
        str(target_path),
        media_type=_media_type_from_path(str(target_path)),
        headers={"Content-Disposition": "inline"},
    )


# ---------- 课程分类（DB）----------
@app.get("/api/course-folders")
def api_list_course_folders(
    user: dict = Depends(get_current_user),
):
    """列表：管理员与子管理员均可见全部分类（与考试分类行为一致）。"""
    return db.list_course_folders()


@app.post("/api/course-folders")
def api_create_course_folder(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    name = (body.get("name") or "").strip() or "未命名"
    parent_id = None
    if body.get("parentId") is not None:
        try:
            pid = int(body["parentId"])
            if 1 <= pid <= 2147483647:
                parent_id = pid
        except (TypeError, ValueError):
            pass
    return db.create_course_folder(name=name, owner_id=int(user["id"]), parent_id=parent_id)


@app.delete("/api/course-folders/{folder_id}")
def api_delete_course_folder(
    folder_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    """删除分类：主管理员可删任意；子管理员可删自己创建或被分享的分类。"""
    folder = db.get_course_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限删除该分类")
    # 非空分类不允许删除（有子分类或课程则 400）
    all_folders = db.list_course_folders()
    children = [f for f in all_folders if str(f.get("parentId")) == str(folder_id)]
    all_courses = db.list_courses()
    in_folder = [c for c in all_courses if str(c.get("folderId")) == str(folder_id)]
    if children or in_folder:
        raise HTTPException(
            status_code=400,
            detail=f"该分类下还有 {len(in_folder)} 门课程、{len(children)} 个子分类，请先移出或删除后再删分类",
        )
    if not db.delete_course_folder(folder_id):
        raise HTTPException(status_code=404, detail="分类不存在")
    return {"ok": True}


@app.put("/api/course-folders/{folder_id}/share")
def api_share_course_folder(
    folder_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_course_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限分享该分类")
    body = body or {}
    shared_ids = _normalize_shared_sub_admin_ids(body.get("sharedWithIds") or [])
    updated = db.update_course_folder_shares(folder_id, shared_ids)
    if not updated:
        raise HTTPException(status_code=404, detail="分类不存在")
    return updated


# ---------- 考试分类（DB）----------
@app.get("/api/exam-folders")
def api_list_exam_folders(user: dict = Depends(get_current_user)):
    """列表：管理员与子管理员均可见全部分类。"""
    return db.list_exam_folders()


@app.post("/api/exam-folders")
def api_create_exam_folder(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    name = (body.get("name") or "").strip() or "未命名"
    parent_id = None
    if body.get("parentId") is not None:
        try:
            pid = int(body["parentId"])
            if 1 <= pid <= 2147483647:
                parent_id = pid
        except (TypeError, ValueError):
            pass
    if parent_id and user.get("role") == "sub_admin":
        parent_folder = db.get_exam_folder(parent_id)
        if not parent_folder or not _can_manage_shared_folder(parent_folder, user):
            raise HTTPException(status_code=403, detail="无权限在该分类下新建")
    return db.create_exam_folder(name=name, owner_id=int(user["id"]), parent_id=parent_id)


@app.delete("/api/exam-folders/{folder_id}")
def api_delete_exam_folder(
    folder_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    """删除分类：主管理员可删任意；子管理员可删自己创建或被分享的；非空不可删。"""
    folder = db.get_exam_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限删除该分类")
    all_folders = db.list_exam_folders()
    children = [f for f in all_folders if str(f.get("parentId")) == str(folder_id)]
    exam_count = db.count_exams_in_exam_folder(folder_id)
    if children or exam_count > 0:
        raise HTTPException(
            status_code=400,
            detail=f"该分类下还有 {exam_count} 场考试、{len(children)} 个子分类，请先移出或删除后再删分类",
        )
    if not db.delete_exam_folder(folder_id):
        raise HTTPException(status_code=404, detail="分类不存在")
    return {"ok": True}


@app.put("/api/exam-folders/{folder_id}/share")
def api_share_exam_folder(
    folder_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_exam_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限分享该分类")
    body = body or {}
    shared_ids = _normalize_shared_sub_admin_ids(body.get("sharedWithIds") or [])
    updated = db.update_exam_folder_shares(folder_id, shared_ids)
    if not updated:
        raise HTTPException(status_code=404, detail="分类不存在")
    return updated


# ---------- 题库分类 / 题库（独立分表，树与课程/考试/知识库无关）----------
def _can_manage_question_bank_row(bank: dict, user: dict) -> bool:
    if not bank or not user:
        return False
    if user.get("role") == "admin":
        return True
    uid = str(user.get("id"))
    if str(bank.get("ownerId") or "") == uid:
        return True
    fid = bank.get("folderId")
    if fid:
        folder = db.get_question_bank_folder(int(fid))
        if folder and _can_manage_shared_folder(folder, user):
            return True
    return False


@app.get("/api/question-bank-folders")
def api_list_question_bank_folders(user: dict = Depends(get_current_user)):
    return db.list_question_bank_folders()


@app.post("/api/question-bank-folders")
def api_create_question_bank_folder(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    name = (body.get("name") or "").strip() or "未命名"
    parent_id = None
    if body.get("parentId") is not None:
        try:
            pid = int(body["parentId"])
            if 1 <= pid <= 2147483647:
                parent_id = pid
        except (TypeError, ValueError):
            pass
    if parent_id and user.get("role") == "sub_admin":
        parent_folder = db.get_question_bank_folder(parent_id)
        if not parent_folder or not _can_manage_shared_folder(parent_folder, user):
            raise HTTPException(status_code=403, detail="无权限在该分类下新建")
    return db.create_question_bank_folder(name=name, owner_id=int(user["id"]), parent_id=parent_id)


@app.delete("/api/question-bank-folders/{folder_id}")
def api_delete_question_bank_folder(
    folder_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_question_bank_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限删除该分类")
    all_folders = db.list_question_bank_folders()
    children = [f for f in all_folders if str(f.get("parentId")) == str(folder_id)]
    bank_count = db.count_question_banks_in_folder(folder_id)
    if children or bank_count > 0:
        raise HTTPException(
            status_code=400,
            detail=f"该分类下还有 {bank_count} 个题库、{len(children)} 个子分类，请先移出或删除后再删分类",
        )
    if not db.delete_question_bank_folder(folder_id):
        raise HTTPException(status_code=404, detail="分类不存在")
    return {"ok": True}


@app.put("/api/question-bank-folders/{folder_id}/share")
def api_share_question_bank_folder(
    folder_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_question_bank_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限分享该分类")
    body = body or {}
    shared_ids = _normalize_shared_sub_admin_ids(body.get("sharedWithIds") or [])
    updated = db.update_question_bank_folder_shares(folder_id, shared_ids)
    if not updated:
        raise HTTPException(status_code=404, detail="分类不存在")
    return updated


@app.get("/api/question-banks")
def api_list_question_banks(user: dict = Depends(get_current_user)):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_question_banks()


@app.post("/api/question-banks")
def api_create_question_bank(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    folder_id = None
    if body.get("folderId") is not None and str(body.get("folderId")).strip() != "":
        try:
            folder_id = int(body["folderId"])
        except (TypeError, ValueError):
            folder_id = None
    if folder_id is not None and user.get("role") == "sub_admin":
        fobj = db.get_question_bank_folder(folder_id)
        if not fobj or not _can_manage_shared_folder(fobj, user):
            raise HTTPException(status_code=403, detail="无权限在该分类下新建题库")
    questions = body.get("questions") or []
    if not isinstance(questions, list):
        questions = []
    try:
        return db.create_question_bank(
            owner_id=int(user["id"]),
            folder_id=folder_id,
            title=(body.get("title") or "").strip(),
            description=(body.get("description") or ""),
            difficulty=(body.get("difficulty") or "medium")[:32],
            questions=questions,
        )
    except ValueError as e:
        if str(e) == "duplicate_title":
            raise HTTPException(status_code=400, detail="该分类下已存在同名题库")
        raise


@app.get("/api/question-banks/{bank_id}")
def api_get_question_bank(
    bank_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    row = db.get_question_bank(bank_id)
    if not row:
        raise HTTPException(status_code=404, detail="题库不存在")
    return row


@app.put("/api/question-banks/{bank_id}")
def api_update_question_bank(
    bank_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    row = db.get_question_bank(bank_id)
    if not row:
        raise HTTPException(status_code=404, detail="题库不存在")
    if not _can_manage_question_bank_row(row, user):
        raise HTTPException(status_code=403, detail="无权限修改该题库")
    patch = {}
    for k in ("folderId", "title", "description", "difficulty"):
        if k in body:
            patch[k] = body[k]
    questions = body.get("questions")
    if questions is not None and not isinstance(questions, list):
        raise HTTPException(status_code=400, detail="questions 须为数组")
    try:
        updated = db.update_question_bank(bank_id, patch, questions=questions if isinstance(questions, list) else None)
    except ValueError as e:
        if str(e) == "duplicate_title":
            raise HTTPException(status_code=400, detail="该分类下已存在同名题库")
        raise
    if not updated:
        raise HTTPException(status_code=404, detail="题库不存在")
    return updated


@app.delete("/api/question-banks/{bank_id}")
def api_delete_question_bank(
    bank_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    row = db.get_question_bank(bank_id)
    if not row:
        raise HTTPException(status_code=404, detail="题库不存在")
    if not _can_manage_question_bank_row(row, user):
        raise HTTPException(status_code=403, detail="无权限删除该题库")
    if not db.delete_question_bank(bank_id):
        raise HTTPException(status_code=404, detail="题库不存在")
    return {"ok": True}


@app.get("/api/question-banks/{bank_id}/questions")
def api_list_question_bank_questions(
    bank_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    row = db.get_question_bank(bank_id)
    if not row:
        raise HTTPException(status_code=404, detail="题库不存在")
    return db.list_question_bank_questions(bank_id)


# ---------- 知识库分类 / 素材（与课程/考试一致：列表返回全部分类，前端「只查看可操作分类」过滤；删除/上传校验 owner）----------
@app.get("/api/knowledge/folders")
def api_list_knowledge_folders(user: dict = Depends(get_current_user)):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_knowledge_folders()


@app.post("/api/knowledge/folders")
def api_create_knowledge_folder(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    name = (body.get("name") or "").strip() or "未命名"
    parent_id = None
    if body.get("parentId") is not None:
        try:
            pid = int(body["parentId"])
            if 1 <= pid <= 2147483647:
                parent_id = pid
        except (TypeError, ValueError):
            pass
    if parent_id and user.get("role") == "sub_admin":
        parent_folder = db.get_knowledge_folder(parent_id)
        if not parent_folder or not _can_manage_shared_folder(parent_folder, user):
            raise HTTPException(status_code=403, detail="无权限在该分类下新建")
    return db.create_knowledge_folder(name=name, owner_id=int(user["id"]), parent_id=parent_id)


@app.delete("/api/knowledge/folders/{folder_id}")
def api_delete_knowledge_folder(
    folder_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_knowledge_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限删除该分类")
    all_folders = db.list_knowledge_folders()
    all_assets = db.list_knowledge_assets()
    children = [f for f in all_folders if str(f.get("parentId")) == str(folder_id)]
    assets = [a for a in all_assets if str(a.get("folderId")) == str(folder_id)]
    if children or assets:
        raise HTTPException(status_code=400, detail=f"该分类下还有 {len(assets)} 个素材、{len(children)} 个子分类，请先清空后再删除")
    if not db.delete_knowledge_folder(folder_id):
        raise HTTPException(status_code=404, detail="分类不存在")
    return {"ok": True}


@app.put("/api/knowledge/folders/{folder_id}/share")
def api_share_knowledge_folder(
    folder_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    folder = db.get_knowledge_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="分类不存在")
    if user.get("role") == "sub_admin" and not _can_manage_shared_folder(folder, user):
        raise HTTPException(status_code=403, detail="无权限分享该分类")
    body = body or {}
    shared_ids = _normalize_shared_sub_admin_ids(body.get("sharedWithIds") or [])
    updated = db.update_knowledge_folder_shares(folder_id, shared_ids)
    if not updated:
        raise HTTPException(status_code=404, detail="分类不存在")
    return updated


@app.get("/api/knowledge/assets")
def api_list_knowledge_assets(
    folder_id: Optional[int] = None,
    user: dict = Depends(get_current_user),
):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    assets = db.list_knowledge_assets(folder_id=folder_id)
    # 兼容历史数据：本地存储模式下，若 localCachePath 为空且 url 为 /uploads/*，补齐绝对路径
    cfg = get_upload_config()
    if cfg.get("STORAGE_TYPE") == "local":
        eff_upload = _effective_upload_dir()
        for a in assets:
            if (a.get("localCachePath") or "").strip():
                continue
            url = (a.get("url") or "").strip()
            if not url.startswith("/uploads/"):
                continue
            name = Path(url).name
            if not name:
                continue
            full = (eff_upload / name).resolve()
            if full.is_relative_to(eff_upload.resolve()) and full.exists():
                a["localCachePath"] = str(full)
    return assets


@app.post("/api/knowledge/assets")
def api_create_knowledge_asset(
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    body = body or {}
    url = (body.get("url") or "").strip()
    if not url and body.get("ossObjectKey") and body.get("ossBucketName"):
        url = f"oss://{str(body.get('ossBucketName')).strip()}/{str(body.get('ossObjectKey')).strip()}"
    if not url:
        raise HTTPException(status_code=400, detail="缺少素材地址")
    # folderId 归一化：空、"none"、非法值均视为根目录
    raw_fid = body.get("folderId")
    folder_id = None
    if raw_fid not in (None, "", "none", "null"):
        try:
            fid = int(raw_fid)
            if 1 <= fid <= 2147483647:
                folder_id = fid
        except (TypeError, ValueError):
            pass
    if folder_id and user.get("role") == "sub_admin":
        parent_folder = db.get_knowledge_folder(folder_id)
        if not parent_folder or not _can_manage_shared_folder(parent_folder, user):
            raise HTTPException(status_code=403, detail="无权限在该分类下添加素材")
    payload = {
        "name": body.get("name") or "未命名",
        "type": body.get("type") or "application/octet-stream",
        "size": int(body.get("size") or 0),
        "url": url,
        "previewPath": body.get("previewPath"),
        "localCachePath": body.get("localCachePath"),
        "folderId": folder_id,
        "ownerId": int(user["id"]),
    }
    return db.create_knowledge_asset(payload)


@app.post("/api/knowledge/upload")
async def api_upload_knowledge_asset(
    file: UploadFile = File(...),
    folderId: Optional[str] = Form(default=None),
    name: Optional[str] = Form(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    try:
        # 统一流程：先上传（OSS/本地），再写入 knowledge_assets，确保刷新可见
        target_folder = None
        if folderId not in (None, "", "none", "null"):
            try:
                fid = int(folderId)
                if 1 <= fid <= 2147483647:
                    target_folder = fid
            except (TypeError, ValueError):
                target_folder = None
        if target_folder and user.get("role") == "sub_admin":
            kf = db.get_knowledge_folder(target_folder)
            if not kf or not _can_manage_shared_folder(kf, user):
                raise HTTPException(status_code=403, detail="无权限在该分类下上传")
        upload_meta = await upload(file=file, path=f"knowledge/{target_folder or 'root'}")
        display_name = (name or "").strip() or upload_meta.get("originalName") or file.filename or "未命名"
        asset_url = (upload_meta.get("url") or "").strip()
        if not asset_url and upload_meta.get("ossObjectKey") and upload_meta.get("ossBucketName"):
            asset_url = f"oss://{str(upload_meta.get('ossBucketName')).strip()}/{str(upload_meta.get('ossObjectKey')).strip()}"
        payload = {
            "name": display_name,
            "type": upload_meta.get("type") or "application/octet-stream",
            "size": int(upload_meta.get("size") or 0),
            "url": asset_url,
            "previewPath": upload_meta.get("previewPath"),
            "localCachePath": upload_meta.get("localCachePath"),
            "folderId": target_folder,
            "ownerId": int(user["id"]),
        }
        if not payload["url"]:
            raise HTTPException(status_code=500, detail="上传成功但未获取文件地址")
        return db.create_knowledge_asset(payload)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"知识库上传失败: {str(e)}")


@app.delete("/api/knowledge/assets/{asset_id}")
def api_delete_knowledge_asset(
    asset_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    assets = db.list_knowledge_assets()
    target = next((a for a in assets if str(a.get("id")) == str(asset_id)), None)
    if not target:
        raise HTTPException(status_code=404, detail="素材不存在")
    if user.get("role") == "sub_admin":
        folder_id = target.get("folderId")
        if folder_id:
            folder = db.get_knowledge_folder(int(folder_id))
            if not folder or not _can_manage_shared_folder(folder, user):
                raise HTTPException(status_code=403, detail="无权限删除该素材")
        elif str(target.get("ownerId")) != str(user.get("id")):
            # 根目录素材无分享语义，维持仅创建者可删
            raise HTTPException(status_code=403, detail="无权限删除该素材")
    if not db.delete_knowledge_asset(asset_id):
        raise HTTPException(status_code=404, detail="素材不存在")
    return {"ok": True}


@app.get("/api/knowledge/assets/{asset_id}/download")
def api_download_knowledge_asset(
    asset_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    if user.get("role") not in ("admin", "sub_admin"):
        raise HTTPException(status_code=403, detail="无权限")
    asset = db.get_knowledge_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="素材不存在")
    src_url = (asset.get("url") or "").strip()
    if not src_url:
        raise HTTPException(status_code=404, detail="素材地址缺失")

    filename = asset.get("name") or f"asset-{asset_id}"
    media_type = _media_type_from_path(filename)
    if src_url.startswith("/uploads/"):
        local = (_effective_upload_dir() / Path(src_url).name).resolve()
        if not local.exists():
            raise HTTPException(status_code=404, detail="素材文件不存在")
        return FileResponse(str(local), media_type=media_type, filename=filename)

    if src_url.startswith("oss://"):
        rest = src_url[len("oss://"):]
        if "/" not in rest:
            raise HTTPException(status_code=400, detail="oss 地址格式无效")
        bucket, key = rest.split("/", 1)
        cfg = get_upload_config()
        data = _download_source_bytes(
            url="",
            oss_object_key=key,
            oss_bucket_name=bucket,
            oss_region=(cfg.get("OSS_REGION") or "cn-beijing"),
        )
        headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
        return Response(content=data, media_type=media_type, headers=headers)

    try:
        data = _download_source_bytes(src_url)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"下载失败: {e}") from e
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    return Response(content=data, media_type=media_type, headers=headers)


# ---------- 课程 / 课时（DB 管理，含文件缓冲逻辑）----------
@app.get("/api/courses")
def api_list_courses(
    user: dict = Depends(get_current_user),
    assigned_only: bool = False,
):
    """列表：管理员全部；员工仅已分配。"""
    if assigned_only or user.get("role") == "employee":
        return db.list_courses(assigned_to_user_id=user.get("id"))
    return db.list_courses()


@app.get("/api/courses/{course_id}")
def api_get_course(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限访问该课程")
    return c


@app.post("/api/courses")
def api_create_course(body: dict = Body(default=None), user: dict = Depends(admin_or_subadmin)):
    body = body or {}
    return db.create_course({
        "title": body.get("title") or "",
        "description": body.get("description") or "",
        "folderId": body.get("folderId"),
        "ownerId": str(user["id"]),
        "published": bool(body.get("published", False)),
        "allowResumeExit": bool(body.get("allowResumeExit", False)),
        "assignedEmployees": body.get("assignedEmployees") or [],
        "category": body.get("category") or "",
    })


@app.put("/api/courses/{course_id}")
def api_update_course(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    data = {k: body[k] for k in ("title", "description", "folderId", "ownerId", "published", "publishedAt", "allowResumeExit", "assignedEmployees", "category", "expectedUpdatedAt") if k in body}
    updated = db.update_course(course_id, data)
    if not updated:
        raise HTTPException(status_code=409, detail="课程已被其他用户修改，请刷新后重试")
    return updated


@app.delete("/api/courses/{course_id}")
def api_delete_course(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    lessons_before_delete = db.list_lessons(course_id)
    _cancel_aac_fix_for_course(course_id)
    if not db.delete_course(course_id):
        raise HTTPException(status_code=404, detail="课程不存在")
    try:
        _cleanup_course_local_files(course_id, lessons_before_delete)
    except Exception as e:
        # 课程删除成功优先，文件清理失败仅记录日志，避免影响业务操作
        print(f"[course-delete-cleanup] course={course_id} failed: {e}")
    return {"ok": True}


@app.get("/api/courses/{course_id}/lessons")
def api_list_lessons(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_lessons(course_id)


@app.post("/api/courses/{course_id}/lessons")
def api_create_lesson(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    created = db.create_lesson(course_id, {
        "title": body.get("title") or "",
        "content": body.get("content") or "",
        "duration": int(body.get("duration") or 0),
        "tabSwitchCheckEnabled": bool(body.get("tabSwitchCheckEnabled", True)),
        "tabSwitchLimit": max(0, int(body.get("tabSwitchLimit") if body.get("tabSwitchLimit") is not None else 3)),
        "files": body.get("files") or [],
    })
    _schedule_lesson_video_checks(course_id, created.get("files") or [])
    return created


@app.put("/api/lessons/{lesson_id}")
def api_update_lesson(
    lesson_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    lesson = db.get_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课时不存在")
    c = db.get_course(int(lesson["courseId"]))
    if c and user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    data = {
        k: body[k]
        for k in ("title", "content", "duration", "tabSwitchCheckEnabled", "tabSwitchLimit", "files", "expectedUpdatedAt")
        if k in body
    }
    updated = db.update_lesson(lesson_id, data)
    if not updated:
        raise HTTPException(status_code=409, detail="课时已被其他用户修改，请刷新后重试")
    if c:
        _schedule_lesson_video_checks(int(c["id"]), updated.get("files") or [])
    return updated


@app.delete("/api/lessons/{lesson_id}")
def api_delete_lesson(
    lesson_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    lesson = db.get_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课时不存在")
    c = db.get_course(int(lesson["courseId"]))
    if c and user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    if not db.delete_lesson(lesson_id):
        raise HTTPException(status_code=404, detail="课时不存在")
    return {"ok": True}


def _lesson_file_resolve(lesson_id: int, file_index: int, user: dict, for_download: bool, force_aac_fix: bool = False) -> tuple:
    """解析课时第 file_index 个文件，校验权限，返回 (物理路径, media_type) 用于响应。

    约束：员工预览/下载不触发对象存储下载与转换；OSS 外链文件应在「发布课程」时预处理写入 previewPath/localPathOriginal。
    """
    import json
    from urllib.parse import urlparse

    lesson = db.get_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课时不存在")
    course = db.get_course(int(lesson["courseId"]))
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (course.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限访问")
    files = lesson.get("files") or []
    if file_index < 0 or file_index >= len(files):
        raise HTTPException(
            status_code=404,
            detail="课时尚未关联课件或列表为空，请在管理端上传文件后保存课时（编辑课时需点「保存修改」）",
        )
    file_obj = files[file_index]
    url = _normalize_local_upload_url((file_obj.get("url") or "").strip())
    oss_object_key = (file_obj.get("ossObjectKey") or "").strip()
    oss_bucket_name = (file_obj.get("ossBucketName") or "").strip()
    oss_region = (file_obj.get("ossRegion") or "").strip()
    if not url:
        if not (oss_object_key and oss_bucket_name):
            raise HTTPException(status_code=404, detail="文件地址缺失")

    expiry_sec = _course_cache_expiry_seconds()
    cache_base = _course_cache_base()
    now = time.time()

    # 本地存储：url 为 /uploads/xxx 或相对路径
    if url.startswith("/") and not url.startswith("//"):
        upload_root = _effective_upload_dir()
        base = url.split("?")[0].strip("/")
        if base.startswith("uploads/"):
            base = base[len("uploads/"):]
        local_path = (upload_root / Path(base).name).resolve()
        if not local_path.is_relative_to(upload_root.resolve()):
            raise HTTPException(status_code=403, detail="非法文件路径")
        preview_path = _normalize_local_upload_url((file_obj.get("previewPath") or url or "").strip()) or url
        prev_base = preview_path.split("?")[0].strip("/")
        if prev_base.startswith("uploads/"):
            prev_base = prev_base[len("uploads/"):]
        prev_full = (upload_root / Path(prev_base).name).resolve()
        if not prev_full.is_relative_to(upload_root.resolve()):
            raise HTTPException(status_code=403, detail="非法文件路径")

        if for_download:
            if not local_path.exists():
                raise HTTPException(status_code=404, detail="文件不存在")
            return (str(local_path), _media_type_from_path(url), Path(base).name)

        # 预览：优先已转换的 PDF（previewPath）。仅保留 PDF、原 PPT 已删时仍可预览（旧逻辑先校验 pptx 会直接 404）
        # 视频文件：重编码 AAC 音轨以兼容 Chrome 解码器
        if prev_full.exists():
            resolved = prev_full
        elif local_path.exists():
            resolved = local_path
        else:
            raise HTTPException(status_code=404, detail="文件不存在")
        media_type = _media_type_from_path(preview_path)
        if Path(resolved).suffix.lower() == ".mp4":
            src_video = Path(resolved)
            prebuilt = _aac_fix_output_path(src_video)
            if prebuilt.exists():
                resolved = prebuilt
                media_type = _media_type_from_path(str(resolved))
            elif force_aac_fix:
                fixed_path, pending = _ensure_aac_fix_started(
                    src_video,
                    course_id=int(course["id"]),
                    force_fix=True,
                )
                if pending:
                    raise HTTPException(status_code=409, detail="视频正在转换中，请稍候重试")
                resolved = fixed_path
                media_type = _media_type_from_path(str(resolved))
        return (str(resolved), media_type, None)

    # OSS / 其它 http(s) 外链：支持缓存过期后自动重缓冲（重新下载并刷新 bufferedAt）
    if not url.startswith("http://") and not url.startswith("https://") and not (oss_object_key and oss_bucket_name):
        raise HTTPException(status_code=400, detail="不支持的文件地址")
    preview_path = file_obj.get("previewPath")
    local_path_original = file_obj.get("localPathOriginal")
    buffered_at = file_obj.get("bufferedAt")
    upload_cfg = get_upload_config()

    def _resolve_cached_path(rel: str) -> Path:
        safe_name = Path(rel).name or rel.replace("..", "").strip("/").split("/")[-1]
        return cache_base / safe_name

    def _rebuffer_now() -> tuple:
        """即时重缓冲：返回 (new_preview_path, new_local_original)。"""
        from urllib.parse import urlparse

        parsed = urlparse(url) if url else None
        ext_hint = (parsed.path if parsed and parsed.path else (file_obj.get("name") or ""))
        ext = Path(ext_hint).suffix.lower() or ".bin"
        if len(ext) > 16:
            ext = ".bin"
        safe_ext = "".join(c for c in ext if c.isalnum() or c in "._-") or ".bin"
        stem = oss_object_key or url
        raw_name = hashlib.sha256(stem.encode()).hexdigest()[:24]
        orig_path = cache_base / f"{raw_name}_orig{safe_ext}"
        try:
            data = _download_source_bytes(
                url=url,
                oss_object_key=oss_object_key or None,
                oss_bucket_name=oss_bucket_name or None,
                oss_region=oss_region or None,
            )
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"缓存重建失败：下载失败 {e}") from e
        orig_path.write_bytes(data)

        preview_full = orig_path
        if ext in NEED_CONVERT_EXTS:
            pdf = convert_to_pdf(orig_path, out_dir=cache_base)
            if not pdf:
                raise HTTPException(status_code=502, detail="缓存重建失败：文档转 PDF 失败")
            preview_full = pdf
        new_preview = preview_full.name
        new_local = orig_path.name
        files2 = list(files)
        files2[file_index] = {
            **file_obj,
            "previewPath": new_preview,
            "localPathOriginal": new_local,
            "bufferedAt": now,
        }
        db.update_lesson_files_json(lesson_id, files2)
        return (new_preview, new_local)

    # 若缓存过期：先清理，再即时重缓冲
    if buffered_at:
        try:
            bt = float(buffered_at) if isinstance(buffered_at, (int, float)) else time.mktime(time.strptime(str(buffered_at)[:19], "%Y-%m-%dT%H:%M:%S"))
        except Exception:
            bt = 0
        if bt and (now - bt) >= expiry_sec:
            for rel_path in (preview_path, local_path_original):
                if not rel_path:
                    continue
                pp = Path(rel_path)
                fp = cache_base / (pp.name or rel_path.replace("..", "").strip("/").split("/")[-1])
                if fp.exists():
                    try:
                        fp.unlink()
                    except Exception:
                        pass
            files = list(files)
            files[file_index] = {**file_obj, "previewPath": None, "localPathOriginal": None, "bufferedAt": None}
            db.update_lesson_files_json(lesson_id, files)
            preview_path = None
            local_path_original = None
            try:
                preview_path, local_path_original = _rebuffer_now()
            except Exception as e:
                raise HTTPException(status_code=502, detail=f"缓存重建失败: {e}")

    if for_download:
        original_ref = local_path_original or preview_path
        if original_ref:
            po = _resolve_cached_path(original_ref)
            if po.exists():
                return (str(po), _media_type_from_path(str(po)), None)
        try:
            preview_path, local_path_original = _rebuffer_now()
            po = _resolve_cached_path(local_path_original or preview_path)
            if po.exists():
                return (str(po), _media_type_from_path(str(po)), None)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"缓存重建失败: {e}")
        raise HTTPException(status_code=409, detail="文件缓冲失败，请稍后重试")

    if not preview_path:
        try:
            preview_path, local_path_original = _rebuffer_now()
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"缓存重建失败: {e}")
    pp = _resolve_cached_path(preview_path)
    if not pp.exists():
        try:
            preview_path, local_path_original = _rebuffer_now()
            pp = _resolve_cached_path(preview_path)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"缓存重建失败: {e}")
    if not pp.exists():
        raise HTTPException(status_code=409, detail="本地缓冲文件不存在")
    resolved = pp
    media_type = _media_type_from_path(str(resolved))
    if resolved.suffix.lower() == ".mp4":
        prebuilt = _aac_fix_output_path(resolved)
        if prebuilt.exists():
            resolved = prebuilt
            media_type = _media_type_from_path(str(resolved))
        elif force_aac_fix:
            fixed_path, pending = _ensure_aac_fix_started(
                resolved,
                course_id=int(course["id"]),
                force_fix=True,
            )
            if pending:
                raise HTTPException(status_code=409, detail="视频正在转换中，请稍候重试")
            resolved = fixed_path
            media_type = _media_type_from_path(str(resolved))
    return (str(resolved), media_type, None)


def _prebuffer_course_files(course_id: int) -> dict:
    """发布课程时：批量下载课时文件到缓冲目录，并将 PPT/Word 转为 PDF。写回 lessons.files_json。"""
    from urllib.parse import urlparse

    cache_base = _course_cache_base()
    now = time.time()

    upload_cfg = get_upload_config()

    lessons = db.list_lessons(course_id)
    total = 0
    ok = 0
    failed = []

    for lesson in lessons:
        files = lesson.get("files") or []
        changed = False
        for idx, fobj in enumerate(files):
            total += 1
            url = _normalize_local_upload_url((fobj.get("url") or "").strip())
            oss_object_key = (fobj.get("ossObjectKey") or "").strip()
            oss_bucket_name = (fobj.get("ossBucketName") or "").strip()
            oss_region = (fobj.get("ossRegion") or "").strip()
            if not url and not (oss_object_key and oss_bucket_name):
                failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": "url 缺失"})
                continue
 
            # 本地存储：确保 doc/ppt 有 previewPath
            if url.startswith("/") and not url.startswith("//"):
                try:
                    eff = _effective_upload_dir()
                    ext = Path(url.split("?")[0]).suffix.lower()
                    if ext in NEED_CONVERT_EXTS and not fobj.get("previewPath"):
                        base = url.split("?")[0].strip("/")
                        if base.startswith("uploads/"):
                            base = base[len("uploads/"):]
                        orig = (eff / Path(base).name).resolve()
                        if not orig.is_relative_to(eff.resolve()):
                            failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": "非法文件路径"})
                            continue
                        pdf = convert_to_pdf(orig, out_dir=eff)
                        if not pdf:
                            failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": "本地文件转 PDF 失败"})
                            continue
                        files[idx] = {**fobj, "previewPath": f"/uploads/{pdf.name}", "localPathOriginal": f"/uploads/{orig.name}", "bufferedAt": now}
                        changed = True
                    ok += 1
                except Exception as e:
                    failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": f"本地处理失败: {e}"})
                continue

            # OSS / 其它 http(s) 外链：下载到缓冲目录并必要时转 PDF
            if not url.startswith("http://") and not url.startswith("https://") and not (oss_object_key and oss_bucket_name):
                failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": "不支持的 url"})
                continue

            try:
                parsed = urlparse(url) if url else None
                ext_hint = (parsed.path if parsed and parsed.path else (fobj.get("name") or ""))
                ext = Path(ext_hint).suffix.lower() or ".bin"
                if len(ext) > 16:
                    ext = ".bin"
                safe_ext = "".join(c for c in ext if c.isalnum() or c in "._-") or ".bin"
                stem = oss_object_key or url
                raw_name = hashlib.sha256(stem.encode()).hexdigest()[:24]
                orig_path = cache_base / f"{raw_name}_orig{safe_ext}"
                preview_path = orig_path

                # 若已有未过期缓冲且文件存在，则跳过
                bt = fobj.get("bufferedAt")
                if bt:
                    try:
                        bt_val = float(bt) if isinstance(bt, (int, float)) else time.mktime(time.strptime(str(bt)[:19], "%Y-%m-%dT%H:%M:%S"))
                    except Exception:
                        bt_val = 0
                    expiry_sec = _course_cache_expiry_seconds()
                    if bt_val and (now - bt_val) < expiry_sec and fobj.get("previewPath"):
                        prev = Path(str(fobj["previewPath"]))
                        prev_full = prev if prev.is_absolute() else cache_base / prev.name
                        if prev_full.exists():
                            ok += 1
                            continue

                data = _download_source_bytes(
                    url=url,
                    oss_object_key=oss_object_key or None,
                    oss_bucket_name=oss_bucket_name or None,
                    oss_region=oss_region or None,
                )
                orig_path.write_bytes(data)

                local_original = orig_path.name
                if ext in NEED_CONVERT_EXTS:
                    pdf = convert_to_pdf(orig_path, out_dir=cache_base)
                    if not pdf:
                        failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": "PPT/Word 转 PDF 失败"})
                        continue
                    preview_path = pdf
                files[idx] = {
                    **fobj,
                    "previewPath": preview_path.name,
                    "localPathOriginal": local_original,
                    "bufferedAt": now,
                }
                changed = True
                ok += 1
            except Exception as e:
                failed.append({"lessonId": lesson["id"], "fileIndex": idx, "reason": f"外链缓冲失败: {e}"})

        if changed:
            db.update_lesson_files_json(int(lesson["id"]), files)

    return {"total": total, "ok": ok, "failed": failed}


@app.post("/api/courses/{course_id}/publish")
def api_publish_course(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    """发布课程：先批量缓冲/转换课时文件成功后，再将课程设为已发布并写入分配员工。"""
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    assigned = body.get("assignedEmployees") or []
    scheduled_at = body.get("scheduledPublishAt")

    if scheduled_at:
        updated = db.update_course(course_id, {
            "published": False,
            "publishedAt": None,
            "scheduledPublishAt": scheduled_at,
            "assignedEmployees": assigned,
            "expectedUpdatedAt": body.get("expectedUpdatedAt"),
        })
        if not updated:
            raise HTTPException(status_code=409, detail="课程已被其他用户修改，请刷新后重试")
        return {"ok": True, "scheduled": True, "course": updated}

    result = _prebuffer_course_files(course_id)
    if result["failed"]:
        raise HTTPException(status_code=400, detail={"msg": "发布失败：部分文件缓冲/转换失败", "result": result})

    now_iso = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time()))
    updated = db.update_course(course_id, {
        "published": True,
        "publishedAt": now_iso,
        "assignedEmployees": assigned,
        "expectedUpdatedAt": body.get("expectedUpdatedAt"),
    })
    if not updated:
        raise HTTPException(status_code=409, detail="课程已被其他用户修改，请刷新后重试")
    return {"ok": True, "course": updated, "buffer": result}


# ---------- 考试 / 题目 / 考试结果（DB）----------
@app.get("/api/courses/{course_id}/exams")
def api_list_exams(
    course_id: int = PathParam(..., ge=1),
    scope: Optional[str] = None,
    user: dict = Depends(get_current_user),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    if scope not in (None, "all", "lesson", "standalone"):
        raise HTTPException(status_code=400, detail="scope 仅支持 all/lesson/standalone")
    db_scope = None if scope in (None, "all") else scope
    return db.list_exams(course_id, scope=db_scope)


@app.get("/api/me/exams")
def api_my_exams(
    scope: Optional[str] = "standalone",
    user: dict = Depends(get_current_user),
):
    if scope not in (None, "all", "lesson", "standalone"):
        raise HTTPException(status_code=400, detail="scope 仅支持 all/lesson/standalone")
    db_scope = None if scope in (None, "all") else scope
    return db.list_exams_for_employee(int(user["id"]), scope=db_scope)


@app.post("/api/courses/{course_id}/exams")
def api_create_exam(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(course, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    body["courseId"] = str(course_id)
    body["ownerId"] = str(user.get("id"))
    return db.create_exam(body)


@app.get("/api/exams/{exam_id}")
def api_get_exam(
    exam_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    c = db.get_course(int(exam["courseId"]))
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if not _can_employee_access_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    return exam


@app.put("/api/exams/{exam_id}")
def api_update_exam(
    exam_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    if user.get("role") == "sub_admin" and not _can_manage_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    return db.update_exam(exam_id, body)


@app.delete("/api/exams/{exam_id}")
def api_delete_exam(
    exam_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    if user.get("role") == "sub_admin" and not _can_manage_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    if not db.delete_exam(exam_id):
        raise HTTPException(status_code=404, detail="考试不存在")
    return {"ok": True}


@app.get("/api/exams/{exam_id}/questions")
def api_list_questions(
    exam_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    c = db.get_course(int(exam["courseId"]))
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if not _can_employee_access_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_questions(exam_id)


@app.post("/api/exams/{exam_id}/questions")
def api_set_questions(
    exam_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_or_subadmin),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    if user.get("role") == "sub_admin" and not _can_manage_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    questions = body.get("questions")
    if not isinstance(questions, list):
        raise HTTPException(status_code=400, detail="请提供 questions 数组")
    db.set_questions_batch(exam_id, questions)
    return {"ok": True, "questions": db.list_questions(exam_id)}


@app.post("/api/questions")
def api_create_question(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    body = body or {}
    if not body.get("examId"):
        raise HTTPException(status_code=400, detail="缺少 examId")
    return db.create_question(body)


@app.put("/api/questions/{question_id}")
def api_update_question(
    question_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(admin_only),
):
    out = db.update_question(question_id, body or {})
    if out is None:
        raise HTTPException(status_code=404, detail="题目不存在")
    return out


@app.delete("/api/questions/{question_id}")
def api_delete_question(
    question_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_only),
):
    if not db.delete_question(question_id):
        raise HTTPException(status_code=404, detail="题目不存在")
    return {"ok": True}


# 考试结果：当前用户某次考试结果
@app.get("/api/exams/{exam_id}/result")
def api_get_exam_result(
    exam_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    c = db.get_course(int(exam["courseId"]))
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if not _can_employee_access_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    result = db.get_exam_result(exam_id, int(user["id"]))
    return result if result else {"examId": str(exam_id), "userId": str(user["id"]), "score": 0, "totalScore": 0, "passed": False, "answers": {}, "completedAt": None}


@app.post("/api/exams/{exam_id}/submit")
def api_submit_exam(
    exam_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(get_current_user),
):
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    c = db.get_course(int(exam["courseId"]))
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if not _can_employee_access_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    score = float(body.get("score", 0))
    total_score = float(body.get("totalScore", 0))
    answers = body.get("answers")
    if not isinstance(answers, dict):
        answers = {}
    passed = bool(body.get("passed", False))
    return db.upsert_exam_result(exam_id, int(user["id"]), score, total_score, answers, passed)


@app.get("/api/me/exam-results")
def api_my_exam_results(user: dict = Depends(get_current_user)):
    """当前用户的全部考试结果。"""
    return db.list_exam_results_by_user(int(user["id"]))


@app.get("/api/exams/{exam_id}/results")
def api_exam_results_by_exam(exam_id: int, user: dict = Depends(admin_or_subadmin)):
    """某场考试的全部作答结果（管理端统计用）。"""
    exam = db.get_exam(exam_id)
    if not exam:
        raise HTTPException(status_code=404, detail="考试不存在")
    if user.get("role") == "sub_admin" and not _can_manage_exam(exam, user):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_exam_results_by_exam(exam_id)


@app.post("/api/admin/reset-data")
def api_reset_business_data(user: dict = Depends(admin_only)):
    """
    清空与课程/课时/考试/题目/考试结果/学习进度/分类相关的所有业务数据。
    - 不删除用户与系统配置
    - 仅主管理员可操作
    """
    db.reset_all_business_data()
    return {"ok": True}


@app.post("/api/admin/backfill-learning-durations")
def api_backfill_learning_durations(
    body: dict = Body(default=None),
    user: dict = Depends(admin_only),
):
    """
    历史数据修复：`learning_progress.lesson_durations_json` 列是后加的，老数据默认 {}，
    会导致前端单课时进度条显示 0（即使课程整体已标记完成）。

    本接口扫描 learning_progress，对每条记录里 `completed_lessons_json` 包含、
    但 `lesson_durations_json` 缺失或为 0 的课时，按 lesson.duration*60 补齐秒数，
    同时把 total_duration_seconds 取两者较大值以保留管理端原有汇总。幂等。

    可选请求体：
      - userId / employeeId：仅修复指定用户（任选其一）
    """
    body = body or {}
    user_id: Optional[int] = None
    raw_uid = body.get("userId")
    if raw_uid is not None and str(raw_uid).strip():
        try:
            user_id = int(str(raw_uid).strip())
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="userId 非法")
    emp_id = body.get("employeeId")
    if user_id is None and emp_id is not None and str(emp_id).strip():
        u = db.find_user_by_employee_id(str(emp_id).strip())
        if not u:
            raise HTTPException(status_code=404, detail=f"工号不存在：{emp_id}")
        try:
            user_id = int(u["id"])
        except (TypeError, ValueError, KeyError):
            raise HTTPException(status_code=500, detail="用户 id 解析失败")
    return db.backfill_learning_progress_durations(user_id=user_id)


@app.get("/api/lesson/{lesson_id}/file/{file_index}/preview")
def api_lesson_file_preview(
    lesson_id: int = PathParam(..., ge=1),
    file_index: int = PathParam(..., ge=0),
    force_aac_fix: bool = Query(default=False),
    conversion_status_only: bool = Query(default=False),
    user: dict = Depends(get_stream_user),
):
    path, media_type, _ = _lesson_file_resolve(lesson_id, file_index, user, for_download=False, force_aac_fix=force_aac_fix)
    if conversion_status_only:
        is_video = media_type == "video/mp4" or str(path).lower().endswith(".mp4")
        converted = False
        converting = False
        if is_video:
            p = Path(path)
            status = "idle"
            progress_percent = 0.0
            if p.name.startswith("aacfix_") and p.parent.resolve() == COURSE_FILE_CACHE_DIR.resolve():
                converted = True
                status = "done"
                progress_percent = 100.0
            else:
                out = _aac_fix_output_path(p)
                converted = out.exists()
                converting = str(out.resolve()) in _aac_fix_in_progress
                pr = _aac_fix_progress.get(str(out.resolve())) or {}
                status = str(pr.get("status") or ("done" if converted else ("running" if converting else "idle")))
                progress_percent = float(pr.get("percent") or (100.0 if converted else 0.0))
        return JSONResponse({
            "isVideo": bool(is_video),
            "converted": bool(converted),
            "converting": bool(converting),
            "status": status if is_video else "idle",
            "progressPercent": progress_percent if is_video else 0.0,
        })
    return FileResponse(path, media_type=media_type, headers={"Content-Disposition": "inline"})


@app.get("/api/lesson/{lesson_id}/file/{file_index}/download")
def api_lesson_file_download(
    lesson_id: int = PathParam(..., ge=1),
    file_index: int = PathParam(..., ge=0),
    user: dict = Depends(get_stream_user),
):
    path, media_type, _ = _lesson_file_resolve(lesson_id, file_index, user, for_download=True)
    return FileResponse(path, media_type=media_type, headers={"Content-Disposition": "attachment"})


# ---------- 课时点赞/点踩（与评论无关）----------
def _ensure_lesson_access(lesson_id: int, user: dict):
    """校验用户有权限访问该课时所在课程。"""
    lesson = db.get_lesson(lesson_id)
    if not lesson:
        raise HTTPException(status_code=404, detail="课时不存在")
    c = db.get_course(int(lesson["courseId"]))
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    return lesson


@app.get("/api/lessons/{lesson_id}/reaction")
def api_get_lesson_reaction(
    lesson_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    _ensure_lesson_access(lesson_id, user)
    return db.get_lesson_reaction_summary(lesson_id, current_user_id=int(user["id"]))


@app.post("/api/lessons/{lesson_id}/reaction")
def api_set_lesson_reaction(
    lesson_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(get_current_user),
):
    _ensure_lesson_access(lesson_id, user)
    body = body or {}
    reaction = body.get("reaction")
    if reaction is not None and reaction not in ("like", "dislike"):
        reaction = None
    return db.set_lesson_reaction(lesson_id, int(user["id"]), reaction)


@app.get("/api/learning-progress/{course_id}")
def api_get_learning_progress(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    prog = db.get_learning_progress(int(user["id"]), course_id)
    return prog or {"completedLessons": [], "lessonDurations": {}, "lastStudyAt": None, "totalDurationSeconds": 0}


@app.post("/api/learning-progress/{course_id}")
def api_set_learning_progress(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(get_current_user),
):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    body = body or {}
    db.set_learning_progress(
        int(user["id"]),
        course_id,
        body.get("completedLessons") or [],
        int(body.get("totalDurationSeconds") or 0),
        body.get("lessonDurations") or {},
    )
    return {"ok": True}


@app.get("/api/courses/{course_id}/learning-progress")
def api_list_course_learning_progress(
    course_id: int,
    user: dict = Depends(admin_or_subadmin),
):
    """课程学习进度列表（管理端统计用）。"""
    course = db.get_course(course_id)
    if not course:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not (
        _can_manage_course(course, user) or _can_view_course_via_shared_exam(course_id, user)
    ):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_learning_progress_by_course(course_id)


# ---------- 课程评论（发布/查看/点赞点踩/导出）----------
def _ensure_course_access(course_id: int, user: dict):
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "employee" and str(user.get("id")) not in (c.get("assignedEmployees") or []):
        raise HTTPException(status_code=403, detail="无权限")
    return c


@app.get("/api/courses/{course_id}/comments")
def api_list_course_comments(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(get_current_user),
):
    _ensure_course_access(course_id, user)
    return db.list_course_comments(course_id, current_user_id=int(user["id"]))


@app.post("/api/courses/{course_id}/comments")
def api_create_course_comment(
    course_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(get_current_user),
):
    _ensure_course_access(course_id, user)
    body = body or {}
    content = (body.get("content") or "").strip()
    if not content:
        raise HTTPException(status_code=400, detail="评论内容不能为空")
    return db.create_course_comment(course_id, int(user["id"]), content)


@app.post("/api/courses/{course_id}/comments/{comment_id}/reaction")
def api_set_comment_reaction(
    course_id: int = PathParam(..., ge=1),
    comment_id: int = PathParam(..., ge=1),
    body: dict = Body(default=None),
    user: dict = Depends(get_current_user),
):
    _ensure_course_access(course_id, user)
    body = body or {}
    reaction = body.get("reaction")  # 'like' | 'dislike' | null
    if reaction is not None and reaction not in ("like", "dislike"):
        reaction = None
    try:
        return db.set_comment_reaction(comment_id, int(user["id"]), reaction)
    except ValueError:
        raise HTTPException(status_code=404, detail="评论不存在")


@app.get("/api/courses/{course_id}/comments/export")
def api_export_course_comments(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    """管理员导出课程评论（JSON）。"""
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    comments = db.list_course_comments(course_id)
    from fastapi.responses import JSONResponse
    return JSONResponse(content=comments, media_type="application/json", headers={
        "Content-Disposition": f'attachment; filename="course-{course_id}-comments.json"',
    })


# ---------- 课时点赞/点踩（管理员查看与导出）----------
@app.get("/api/courses/{course_id}/lesson-reactions/export")
def api_export_lesson_reactions(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    """管理员导出课程下各课时的点赞/点踩汇总（JSON）。"""
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    data = db.list_lesson_reactions_by_course(course_id)
    from fastapi.responses import JSONResponse
    return JSONResponse(content=data, media_type="application/json", headers={
        "Content-Disposition": f'attachment; filename="course-{course_id}-lesson-reactions.json"',
    })


@app.get("/api/courses/{course_id}/lesson-reactions")
def api_list_lesson_reactions(
    course_id: int = PathParam(..., ge=1),
    user: dict = Depends(admin_or_subadmin),
):
    """管理员查看课程下各课时的点赞/点踩汇总。"""
    c = db.get_course(course_id)
    if not c:
        raise HTTPException(status_code=404, detail="课程不存在")
    if user.get("role") == "sub_admin" and not _can_manage_course(c, user):
        raise HTTPException(status_code=403, detail="无权限")
    return db.list_lesson_reactions_by_course(course_id)


# ---------- 认证 ----------
@app.post("/api/auth/login")
def login(body: dict = Body(default=None)):
    body = body or {}
    login_str = (body.get("email") or body.get("login") or "").strip()
    password = body.get("password")
    if not login_str or not password:
        raise HTTPException(status_code=400, detail="请填写工号/邮箱和密码")
    user = db.find_user_by_login(login_str)
    if not user:
        raise HTTPException(status_code=401, detail="工号/邮箱或密码错误")
    if not db.validate_password(password, user["password"]):
        raise HTTPException(status_code=401, detail="工号/邮箱或密码错误")
    token = _encode_auth_token(str(user["id"]))
    return {
        "user": db.user_from_row(user),
        "token": token,
    }


@app.get("/api/auth/me")
def me(user: dict = Depends(get_current_user)):
    return user


@app.post("/api/auth/register")
def register(body: dict = Body(default=None)):
    body = body or {}
    name = (body.get("name") or "").strip()
    email = (body.get("email") or "").strip()
    password = body.get("password")
    if not name or not email or not password:
        raise HTTPException(status_code=400, detail="请填写姓名、邮箱和密码")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="密码长度不能少于6位")
    role = body.get("role")
    if role not in ("admin", "sub_admin", "employee"):
        role = "employee"
    if db.email_exists(email):
        raise HTTPException(status_code=400, detail="该邮箱已被注册")
    user = db.create_user(name=name, email=email, password=password, role=role)
    return user


# ---------- 用户列表与创建 ----------
@app.get("/api/users")
def list_users(user: dict = Depends(get_current_user)):
    return db.list_users()


@app.post("/api/users")
def create_user(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    body = body or {}
    name = (body.get("name") or "").strip()
    email = (body.get("email") or "").strip()
    password = body.get("password")
    if not name or not email or not password:
        raise HTTPException(status_code=400, detail="请填写姓名、邮箱和密码")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="密码长度不能少于6位")
    role = body.get("role") or "employee"
    if role not in ("admin", "sub_admin", "employee"):
        raise HTTPException(status_code=400, detail="角色无效")
    if db.email_exists(email):
        raise HTTPException(status_code=400, detail="该邮箱已存在")
    center = (body.get("center") or "").strip()
    department = (body.get("department") or "").strip()
    sub_department = (body.get("subDepartment") or body.get("sub_department") or "").strip()
    job_title = (body.get("jobTitle") or body.get("job_title") or "").strip()
    employee_id = (body.get("employeeId") or body.get("employee_id") or "").strip() or None
    show_watermark = body.get("showWatermark")
    if show_watermark is None:
        show_watermark = body.get("show_watermark")
    if show_watermark is None:
        show_watermark = True
    return db.create_user(
        name=name, email=email, password=password, role=role,
        employee_id=employee_id, center=center, department=department,
        sub_department=sub_department, job_title=job_title,
        show_watermark=bool(show_watermark),
    )


@app.post("/api/users/import")
def batch_import_users(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    """批量导入用户：CSV 数据 [{employeeId, name, email, jobTitle, center, department, subDepartment}]，默认密码=工号，角色=employee"""
    body = body or {}
    rows = body.get("users") or []
    if not rows:
        raise HTTPException(status_code=400, detail="导入列表为空")
    created = 0
    skipped = []
    for r in rows:
        eid = (r.get("employeeId") or "").strip()
        email = (r.get("email") or "").strip()
        display_name = (r.get("name") or "").strip()
        center = (r.get("center") or "").strip()
        department = (r.get("department") or "").strip()
        sub_department = (r.get("subDepartment") or "").strip()
        job_title = (r.get("jobTitle") or "").strip()
        if not eid or not email:
            skipped.append({"employeeId": eid, "email": email, "reason": "工号或邮箱为空"})
            continue
        if db.email_exists(email):
            skipped.append({"employeeId": eid, "email": email, "reason": "邮箱已存在"})
            continue
        existing = db.find_user_by_employee_id(eid)
        if existing:
            skipped.append({"employeeId": eid, "email": email, "reason": "工号已存在"})
            continue
        db.create_user(
            name=display_name or eid,
            email=email,
            password=eid,
            role="employee",
            employee_id=eid,
            center=center,
            department=department,
            sub_department=sub_department,
            job_title=job_title,
            must_change_password=True,
        )
        created += 1
    return {"created": created, "skipped": skipped}


@app.post("/api/users/batch-role")
def batch_update_user_role(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    """批量修改用户角色"""
    body = body or {}
    user_ids = body.get("userIds") or []
    role = body.get("role") or "employee"
    if role not in ("admin", "sub_admin", "employee"):
        raise HTTPException(status_code=400, detail="角色无效")
    if not user_ids:
        raise HTTPException(status_code=400, detail="未选择用户")
    count = db.batch_update_role(user_ids, role)
    return {"updated": count}


@app.put("/api/users/{user_id}")
def update_user_api(user_id: int, body: dict = Body(default=None), user: dict = Depends(admin_only)):
    """更新用户信息（主管理员）"""
    body = body or {}
    updates = {}
    for k in ("name", "email", "role", "employee_id", "center", "department", "sub_department", "job_title", "show_watermark"):
        if k in body:
            updates[k] = body[k]
    if "subDepartment" in body:
        updates["sub_department"] = body["subDepartment"]
    if "jobTitle" in body:
        updates["job_title"] = body["jobTitle"]
    if "showWatermark" in body:
        updates["show_watermark"] = bool(body["showWatermark"])
    result = db.update_user(user_id, updates)
    if not result:
        raise HTTPException(status_code=404, detail="用户不存在")
    return result


@app.delete("/api/users/{user_id}")
def delete_user_api(user_id: int, user: dict = Depends(admin_only)):
    """删除用户（主管理员）"""
    if str(user_id) == str(user.get("id")):
        raise HTTPException(status_code=400, detail="不能删除自己")
    if not db.delete_user(user_id):
        raise HTTPException(status_code=404, detail="用户不存在")
    return {"ok": True}


@app.post("/api/auth/change-password")
def change_password(body: dict = Body(default=None), user: dict = Depends(get_current_user)):
    """修改密码"""
    body = body or {}
    new_password = body.get("newPassword") or ""
    if len(new_password) < 6:
        raise HTTPException(status_code=400, detail="密码长度不能少于6位")
    db.update_user(user["id"], {"password": new_password, "must_change_password": False})
    return {"ok": True}


@app.post("/api/auth/dismiss-password-prompt")
def dismiss_password_prompt(user: dict = Depends(get_current_user)):
    """跳过修改密码提示"""
    db.update_user(user["id"], {"must_change_password": False})
    return {"ok": True}


@app.get("/api/auth/sso-status")
def sso_status():
    cfg = _get_sso_internal_config()
    return {"enabled": bool(cfg.get("enabled"))}


@app.post("/api/auth/sso-login")
def sso_login(body: dict = Body(default=None)):
    body = body or {}
    ticket = (body.get("ticket") or "").strip()
    if not ticket:
        raise HTTPException(status_code=400, detail="缺少 ticket")
    cfg = _get_sso_internal_config()
    if not cfg.get("enabled"):
        raise HTTPException(status_code=404, detail="SSO 未启用")
    if (cfg.get("algorithm") or "HS256") != "HS256":
        raise HTTPException(status_code=501, detail="当前仅支持 HS256")
    secret = (cfg.get("shared_secret") or "").strip()
    if not secret:
        raise HTTPException(status_code=503, detail="未配置共享密钥")

    iss = (cfg.get("issuer") or "").strip() or None
    aud = (cfg.get("audience") or "").strip() or None
    leeway = int(cfg.get("max_skew_seconds") or 0)
    try:
        payload = jwt.decode(
            ticket,
            secret,
            algorithms=["HS256"],
            issuer=iss,
            audience=aud,
            leeway=leeway,
            options={"require": ["exp"]},
        )
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="SSO ticket 无效或已过期")

    claim_key = (cfg.get("employee_id_claim") or "employeeId").strip() or "employeeId"
    raw_eid = payload.get(claim_key)
    employee_id = str(raw_eid).strip() if raw_eid is not None else ""
    if not employee_id:
        raise HTTPException(status_code=400, detail=f"ticket 缺少 claim: {claim_key}")

    row = db.find_user_by_employee_id(employee_id)
    if not row:
        if not cfg.get("auto_create_user"):
            raise HTTPException(status_code=403, detail="用户不存在，请先在用户管理中创建账号或开启自动创建用户")
        name = str(payload.get("name") or employee_id).strip() or employee_id
        email_raw = str(payload.get("email") or "").strip().lower()
        email = email_raw or f"{employee_id}@sso.local"
        while db.email_exists(email):
            email = f"{employee_id}.{int(time.time())}@sso.local"
        role = cfg.get("auto_user_role") or "employee"
        if role not in ("employee", "sub_admin"):
            role = "employee"
        user = db.create_user(
            name=name,
            email=email,
            password=secrets.token_urlsafe(24),
            role=role,
            employee_id=employee_id,
            must_change_password=False,
        )
        return {"user": user, "token": _encode_auth_token(str(user["id"]))}

    user = db.user_from_row(row)
    if not user:
        raise HTTPException(status_code=401, detail="用户不存在")
    return {"user": user, "token": _encode_auth_token(str(user["id"]))}


@app.post("/api/auth/sso/dev-ticket")
def sso_dev_ticket(body: dict = Body(default=None)):
    cfg = _get_sso_internal_config()
    if not cfg.get("dev_ticket_enabled"):
        raise HTTPException(status_code=404, detail="dev ticket 未启用")
    secret = (cfg.get("shared_secret") or "").strip()
    if not secret:
        raise HTTPException(status_code=503, detail="未配置共享密钥")
    body = body or {}
    employee_id = str(body.get("employeeId") or "").strip()
    if not employee_id:
        raise HTTPException(status_code=400, detail="employeeId 不能为空")
    claim_key = (cfg.get("employee_id_claim") or "employeeId").strip() or "employeeId"
    now = datetime.datetime.utcnow()
    exp_sec = int(body.get("expiresInSec") or 120)
    exp_sec = max(10, min(exp_sec, 600))
    payload = {
        claim_key: employee_id,
        "name": str(body.get("name") or employee_id).strip() or employee_id,
        "iss": (cfg.get("issuer") or "external-system").strip(),
        "aud": (cfg.get("audience") or "training-exam").strip(),
        "iat": now,
        "exp": now + datetime.timedelta(seconds=exp_sec),
        "jti": secrets.token_hex(8),
    }
    email = str(body.get("email") or "").strip()
    if email:
        payload["email"] = email
    ticket = jwt.encode(payload, secret, algorithm="HS256")
    return {
        "ticket": ticket,
        "payload": {k: (v.isoformat() if isinstance(v, datetime.datetime) else v) for k, v in payload.items()},
    }


# ---------- 系统配置管理（仅主管理员）----------
@app.get("/api/admin/config")
def admin_get_config(user: dict = Depends(admin_only)):
    """获取当前系统配置（用于系统配置管理页展示）。"""
    return get_system_config()


@app.post("/api/admin/config")
def save_system_config(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    """保存系统配置（仅允许 CONFIG_KEYS 内的键）。"""
    body = body or {}
    allowed = {k: str(v).strip() if v is not None else "" for k, v in body.items() if k in CONFIG_KEYS}
    db.set_config_batch(allowed)
    return {"ok": True}


@app.get("/api/admin/sso-settings")
def get_sso_settings(user: dict = Depends(admin_only)):
    return _sso_public(_get_sso_internal_config())


@app.put("/api/admin/sso-settings")
def put_sso_settings(body: dict = Body(default=None), user: dict = Depends(admin_only)):
    body = body or {}
    cur = _get_sso_internal_config()
    nxt = dict(cur)
    if "enabled" in body:
        nxt["enabled"] = bool(body["enabled"])
    if "algorithm" in body:
        nxt["algorithm"] = str(body.get("algorithm") or "HS256").strip()
    if "issuer" in body:
        nxt["issuer"] = str(body.get("issuer") or "").strip()
    if "audience" in body:
        nxt["audience"] = str(body.get("audience") or "").strip()
    claim = body.get("employeeIdClaim") if "employeeIdClaim" in body else body.get("employee_id_claim")
    if claim is not None:
        nxt["employee_id_claim"] = str(claim or "").strip()
    if "maxSkewSeconds" in body or "max_skew_seconds" in body:
        v = body.get("maxSkewSeconds", body.get("max_skew_seconds"))
        nxt["max_skew_seconds"] = int(v)
    if "autoCreateUser" in body or "auto_create_user" in body:
        nxt["auto_create_user"] = bool(body.get("autoCreateUser", body.get("auto_create_user")))
    if "autoUserRole" in body or "auto_user_role" in body:
        nxt["auto_user_role"] = str(body.get("autoUserRole") or body.get("auto_user_role") or "employee").strip()
    if "devTicketEnabled" in body or "dev_ticket_enabled" in body:
        nxt["dev_ticket_enabled"] = bool(body.get("devTicketEnabled", body.get("dev_ticket_enabled")))
    shared_secret = body.get("sharedSecret") if "sharedSecret" in body else body.get("shared_secret")
    if shared_secret is not None:
        s = str(shared_secret).strip()
        if s:
            nxt["shared_secret"] = s

    _validate_sso_config(nxt)
    _save_sso_config(nxt)
    return _sso_public(nxt)


@app.get("/api/admin/sso-settings/secret")
def get_sso_settings_secret(user: dict = Depends(admin_only)):
    cfg = _get_sso_internal_config()
    secret = (cfg.get("shared_secret") or "").strip()
    return {"hasSecret": bool(secret), "sharedSecret": secret}


@app.post("/api/admin/restart")
def restart_service(user: dict = Depends(admin_only)):
    """重启当前服务（主管理员可选，依赖进程管理器拉起重启）。"""
    import sys
    os._exit(0)
    return {"ok": True}


# ---------- AI 出题（后端代理大模型，API Key 不暴露给前端）----------
def _ai_job_set(job_id: str, patch: dict):
    with _AI_JOBS_LOCK:
        if job_id in _AI_JOBS:
            _AI_JOBS[job_id].update(patch)


def _ai_job_get(job_id: str):
    with _AI_JOBS_LOCK:
        return _AI_JOBS.get(job_id)


@app.post("/api/ai/generate-questions")
def ai_generate_questions(body: dict = Body(default=None), user: dict = Depends(get_current_user)):
    body = body or {}
    try:
        questions = llm_generate_questions(body)
        return {"questions": questions}
    except ValueError as e:
        import logging
        logging.warning("AI generate-questions 400: %s", e)
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        import logging
        logging.exception("AI generate-questions 500")
        raise HTTPException(status_code=500, detail="AI服务暂时不可用，请稍后重试")


@app.post("/api/ai/generate-questions/start")
def ai_generate_questions_start(body: dict = Body(default=None), user: dict = Depends(get_current_user)):
    """启动 AI 出题任务，前端可轮询 jobs/{id} 获取分批进度。"""
    body = body or {}
    job_id = uuid.uuid4().hex
    with _AI_JOBS_LOCK:
        _AI_JOBS[job_id] = {
            "id": job_id,
            "status": "running",
            "createdAt": int(time.time()),
            "updatedAt": int(time.time()),
            "generated": 0,
            "total": 0,
            "questions": [],
            "missing": {},
            "error": None,
        }

    def _run():
        try:
            def _progress(payload: dict):
                qs = payload.get("questions") or []
                target = payload.get("target") or {}
                missing = payload.get("missing") or {}
                total = int(target.get("single", 0) or 0) + int(target.get("multiple", 0) or 0) + int(target.get("true_false", 0) or 0)
                _ai_job_set(job_id, {
                    "updatedAt": int(time.time()),
                    "generated": len(qs),
                    "total": total,
                    "questions": qs,
                    "missing": missing,
                })

            questions = llm_generate_questions(body, progress_cb=_progress)
            total_target = (body.get("questionTypes") or {})
            total = int(total_target.get("single", 0) or 0) + int(total_target.get("multiple", 0) or 0) + int(total_target.get("trueFalse", 0) or 0)
            _ai_job_set(job_id, {
                "status": "done",
                "updatedAt": int(time.time()),
                "generated": len(questions),
                "total": total,
                "questions": questions,
                "missing": {},
                "error": None,
            })
        except Exception as e:
            _ai_job_set(job_id, {
                "status": "error",
                "updatedAt": int(time.time()),
                "error": str(e),
            })

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return {"jobId": job_id}


@app.get("/api/ai/generate-questions/jobs/{job_id}")
def ai_generate_questions_job(job_id: str, user: dict = Depends(get_current_user)):
    job = _ai_job_get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在或已过期")
    return job


# ---------- SPA 前端静态资源 ----------
# Vite 构建产物结构: dist/index.html, dist/assets/*.js|css, dist/favicon.ico 等
# 使用 StaticFiles 挂载 dist 下的静态资源（含 assets/）
if _DIST_DIR.exists():
    app.mount("/", StaticFiles(directory=str(_DIST_DIR), html=False), name="static-dist")


def _serve_index_html():
    """返回 dist/index.html，让前端 React Router 接管路由。"""
    index = _DIST_DIR / "index.html"
    if index.exists():
        return FileResponse(str(index), media_type="text/html")
    return JSONResponse(status_code=404, content={"detail": "Frontend not built. Please build the frontend (npm run build) first."})


@app.exception_handler(StarletteHTTPException)
async def spa_exception_handler(request: Request, exc: StarletteHTTPException):
    """
    拦截 404：对非 /api、非 /uploads 路径返回 index.html（SPA fallback），
    确保浏览器刷新 /admin、/employee/* 等前端路由时不会出现 JSON 404。
    API 和文件路径的 404/其他错误照常返回 JSON。
    """
    path = request.url.path
    if exc.status_code == 404 and not path.startswith("/api/") and not path.startswith("/uploads/"):
        return _serve_index_html()
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
