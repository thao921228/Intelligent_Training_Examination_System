"""
阿里云 OSS 上传/下载（alibabacloud-oss-v2）。
对象键必须以 {prefix}/ 开头，默认 trainexam/。
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urlparse

_client_cache: dict[str, object] = {}


def oss_public_url(bucket: str, region: str, object_key: str) -> str:
    key = (object_key or "").lstrip("/")
    b = (bucket or "").strip()
    r = (region or "").strip()
    return f"https://{b}.oss-{r}.aliyuncs.com/{key}"


def _cache_key(cfg: dict) -> str:
    return "|".join(
        [
            (cfg.get("OSS_ACCESS_KEY_ID") or "").strip(),
            (cfg.get("OSS_ACCESS_KEY_SECRET") or "").strip(),
            (cfg.get("OSS_REGION") or "").strip(),
        ]
    )


def get_oss_client(cfg: dict):
    """懒加载 OSS Client（按 access_key + region 缓存）。"""
    import alibabacloud_oss_v2 as oss

    ak = (cfg.get("OSS_ACCESS_KEY_ID") or "").strip()
    sk = (cfg.get("OSS_ACCESS_KEY_SECRET") or "").strip()
    region = (cfg.get("OSS_REGION") or "cn-beijing").strip()
    if not ak or not sk:
        raise ValueError("OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET 未配置")

    ck = _cache_key(cfg)
    if ck in _client_cache:
        return _client_cache[ck]

    credentials_provider = oss.credentials.StaticCredentialsProvider(ak, sk)
    ocfg = oss.config.load_default()
    ocfg.credentials_provider = credentials_provider
    ocfg.region = region
    client = oss.Client(ocfg)
    _client_cache[ck] = client
    return client


def build_object_key(form_path: str, unique_name: str, object_prefix: str = "trainexam") -> str:
    """生成 OSS 对象键：{prefix}/.../unique_name。"""
    raw = (form_path or "").strip().replace("\\", "/")
    safe = re.sub(r"[^a-zA-Z0-9/_\-.]", "", raw).strip("/")
    prefix = re.sub(r"[^a-zA-Z0-9/_\-.]", "", (object_prefix or "trainexam")).strip("/") or "trainexam"
    parts = [prefix]
    if safe:
        for seg in safe.split("/"):
            if seg and seg not in ("..", "."):
                parts.append(seg)
    u = (unique_name or "").strip()
    if not u or ".." in u or "/" in u:
        raise ValueError("非法文件名")
    parts.append(u)
    return "/".join(parts)


def put_object_bytes(cfg: dict, object_key: str, body: bytes, content_type: Optional[str] = None) -> str:
    """上传字节到 OSS，返回公网访问 URL（虚拟主机风格）。"""
    import alibabacloud_oss_v2 as oss

    bucket = (cfg.get("OSS_BUCKET_NAME") or "").strip()
    region = (cfg.get("OSS_REGION") or "cn-beijing").strip()
    if not bucket:
        raise ValueError("OSS_BUCKET_NAME 未配置")
    key = (object_key or "").lstrip("/")
    prefix = re.sub(r"[^a-zA-Z0-9/_\-.]", "", (cfg.get("OSS_OBJECT_PREFIX") or "trainexam")).strip("/") or "trainexam"
    if not key.startswith(f"{prefix}/"):
        raise ValueError(f"OSS 对象键必须以 {prefix}/ 开头")

    client = get_oss_client(cfg)
    req = oss.PutObjectRequest(bucket=bucket, key=key, body=body)
    # 部分版本支持 content_type 字段，忽略失败则仅上传二进制
    if content_type:
        try:
            req.content_type = content_type  # type: ignore[attr-defined]
        except Exception:
            pass
    client.put_object(req)
    return oss_public_url(bucket, region, key)


def object_key_from_public_url(url: str, bucket: str, region: str) -> Optional[str]:
    """从虚拟主机风格 URL 解析 object key；不匹配返回 None。"""
    if not url or not bucket or not region:
        return None
    try:
        p = urlparse(url.strip())
        host = (p.netloc or "").lower()
        expected = f"{bucket.strip().lower()}.oss-{region.strip()}.aliyuncs.com"
        if host != expected:
            return None
        path = unquote(p.path or "")
        if path.startswith("/"):
            path = path[1:]
        return path if path else None
    except Exception:
        return None


def get_object_bytes(cfg: dict, object_key: str) -> bytes:
    import alibabacloud_oss_v2 as oss

    bucket = (cfg.get("OSS_BUCKET_NAME") or "").strip()
    if not bucket:
        raise ValueError("OSS_BUCKET_NAME 未配置")
    key = (object_key or "").lstrip("/")
    client = get_oss_client(cfg)
    result = client.get_object(oss.GetObjectRequest(bucket=bucket, key=key))
    body = result.body
    if hasattr(body, "read"):
        return body.read()
    return bytes(body)


def download_url_to_bytes(cfg: dict, url: str) -> bytes:
    """若为本账号 OSS 公网 URL 则用 SDK 下载；否则抛出由调用方改用 HTTP。"""
    bucket = (cfg.get("OSS_BUCKET_NAME") or "").strip()
    region = (cfg.get("OSS_REGION") or "cn-beijing").strip()
    key = object_key_from_public_url(url, bucket, region)
    if not key:
        raise ValueError("not_oss_url")
    return get_object_bytes(cfg, key)


def write_url_to_file(cfg: dict, url: str, dest: Path) -> None:
    data = download_url_to_bytes(cfg, url)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
