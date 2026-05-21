"""
大模型调用：仅在后端执行，API Key 不暴露给前端。
兼容 OpenAI 格式的接口（如阿里云 DashScope、OpenAI 等）。

传给大模型的内容包括：
- 难度等级（difficulty）
- 各题型数量（单选题/多选题/判断题数量）
- 自定义要求（若有）
- 上传的文件内容（若有）：本地存储时从 filePaths 读磁盘；上传路径为 OSS 或外链时，
  通过 fileUrls 先下载文件、提取文本后再将内容传给大模型。
"""
import json
import logging
import os
import re
import tempfile
import time
from pathlib import Path
from urllib.parse import urlparse

import requests

from config import LLM_API_KEY, LLM_BASE_URL, LLM_MODEL, UPLOAD_DIR
import db

logger = logging.getLogger(__name__)

try:
    from json_repair import repair_json
except Exception:  # pragma: no cover - 运行环境无该依赖时走降级逻辑
    repair_json = None


def _effective_upload_dir() -> Path:
    """与 app.py 同逻辑：DB → env → 默认 'uploads'，相对路径基于 server 目录。"""
    cfg = db.get_all_config()
    raw = (cfg.get("UPLOAD_DIR") or "").strip()
    if not raw:
        raw = os.getenv("UPLOAD_DIR", "").strip()
    if not raw:
        raw = "uploads"
    if not raw:
        return UPLOAD_DIR
    p = Path(raw) if Path(raw).is_absolute() else (Path(__file__).resolve().parent / raw)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _extract_pdf_text(file_path: Path) -> str:
    """多引擎提取 PDF 文本：PyMuPDF 对中文/嵌入字体更稳，其次 pdfplumber、PyPDF2。"""
    # 1) PyMuPDF（fitz）
    try:
        import fitz

        doc = fitz.open(str(file_path))
        parts: list[str] = []
        try:
            for page in doc:
                parts.append(page.get_text() or "")
        finally:
            doc.close()
        text = "\n".join(parts)
        if text.strip():
            return text
    except Exception:
        pass
    # 2) pdfplumber（表格/部分扫描件略好）
    try:
        import pdfplumber

        parts = []
        with pdfplumber.open(str(file_path)) as pdf:
            for page in pdf.pages:
                t = page.extract_text()
                if t:
                    parts.append(t)
        text = "\n".join(parts)
        if text.strip():
            return text
    except Exception:
        pass
    # 3) PyPDF2 兜底
    try:
        import PyPDF2

        with open(file_path, "rb") as f:
            reader = PyPDF2.PdfReader(f)
            parts = []
            for page in reader.pages:
                parts.append(page.extract_text() or "")
        return "\n".join(parts)
    except Exception:
        return ""


def _extract_text_from_file(file_path: Path) -> str:
    """从文件提取文本：PDF/Word/Excel/PPT 用对应库，TXT 按 UTF-8 读取。供大模型参考。"""
    if not file_path.exists():
        logger.warning("文件不存在: %s", file_path)
        return ""
    suffix = file_path.suffix.lower()
    file_size = file_path.stat().st_size
    logger.info("开始提取文本: %s (大小: %.1fKB, 类型: %s)", file_path.name, file_size / 1024, suffix)
    try:
        if suffix == ".pdf":
            text = _extract_pdf_text(file_path)
            logger.info("PDF 提取结果: %s 字符", len(text))
            return text
        if suffix in (".docx", ".doc"):
            try:
                from docx import Document
                doc = Document(file_path)
                text = "\n".join(p.text for p in doc.paragraphs)
                logger.info("Word 提取结果: %s 字符", len(text))
                return text
            except Exception as e:
                logger.warning("Word 提取失败: %s", e)
                return ""
        if suffix in (".pptx", ".ppt"):
            try:
                from pptx import Presentation
                prs = Presentation(file_path)
                parts = []
                for slide in prs.slides:
                    for shape in slide.shapes:
                        if hasattr(shape, "text") and shape.text:
                            parts.append(shape.text)
                text = "\n".join(parts)
                logger.info("PPT 提取结果: %s 字符", len(text))
                return text
            except Exception as e:
                logger.warning("PPT 提取失败: %s", e)
                return ""
        if suffix in (".xlsx", ".xls"):
            try:
                import openpyxl
                wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
                parts = []
                for sheet in wb.worksheets:
                    for row in sheet.iter_rows(values_only=True):
                        parts.append("\t".join(str(c) if c is not None else "" for c in row))
                wb.close()
                text = "\n".join(parts)
                logger.info("Excel 提取结果: %s 字符", len(text))
                return text
            except Exception as e:
                logger.warning("Excel 提取失败: %s", e)
                return ""
        with open(file_path, "r", encoding="utf-8", errors="replace") as f:
            text = f.read()
            logger.info("TXT 提取结果: %s 字符", len(text))
            return text
    except Exception as e:
        logger.warning("文件提取异常: %s, 错误: %s", file_path.name, e)
        return ""


def _difficulty_text(difficulty: str) -> str:
    if difficulty == "easy":
        return "简单（考察基本概念和记忆）"
    if difficulty == "hard":
        return "困难（考察深度理解和综合应用）"
    return "中等（考察理解和应用）"


def build_prompt(body: dict) -> str:
    """拼出传给大模型的 prompt，包含：难度等级、各题型数量、自定义要求(若有)、上传的文件内容(若有)。"""
    difficulty = body.get("difficulty", "medium")
    question_types = body.get("questionTypes") or {}
    single = question_types.get("single", 0)
    multiple = question_types.get("multiple", 0)
    true_false = question_types.get("trueFalse", 0)
    custom = body.get("customInstructions", "")
    content = body.get("content", "").strip()

    prompt = f"""你是一位专业的考试题目生成专家。请根据以下要求生成考试题目。

难度: {_difficulty_text(difficulty)}
题目类型和数量:
- 单选题: {single} 道
- 多选题: {multiple} 道
- 判断题: {true_false} 道

"""
    if custom:
        prompt += f"自定义要求: {custom}\n\n"
    if content:
        prompt += """【重要】下方提供了参考文档内容。你必须严格根据该文档内容出题：所有题目的考点、题干与正确答案均须来自文档，不得脱离文档编造或使用文档外的知识。未在文档中出现的知识点不得作为题目或选项。

参考文档内容：
"""
        prompt += content
        prompt += "\n\n（以上为参考文档内容，请仅基于此内容出题。）\n\n"
    else:
        prompt += "（未提供参考文档，可根据通用知识出题。）\n\n"

    prompt += """请严格按照以下JSON格式返回题目，不要包含任何其他内容：

{
  "questions": [
    {
      "type": "single",
      "content": "题目内容",
      "options": ["A. 选项A", "B. 选项B", "C. 选项C", "D. 选项D"],
      "correctAnswer": "A",
      "score": 10
    },
    {
      "type": "multiple",
      "content": "题目内容",
      "options": ["A. 选项A", "B. 选项B", "C. 选项C", "D. 选项D"],
      "correctAnswer": ["A", "C"],
      "score": 15
    },
    {
      "type": "true_false",
      "content": "题目内容",
      "options": ["正确", "错误"],
      "correctAnswer": "正确",
      "score": 5
    }
  ]
}

注意事项：
1. 单选题只有一个正确答案
2. 多选题有2-3个正确答案
3. 判断题只有"正确"或"错误"两个选项
4. 题目难度要符合指定的难度级别
5. 若上方提供了参考文档内容，则所有题目必须严格基于该文档出题，考点与答案均须来自文档；未提供参考内容时才可自拟主题
6. 选项要合理且有区分度
7. 不要生成重复的题目"""
    return prompt


def _normalize_type(raw: str) -> str:
    raw = (raw or "").lower()
    if "single" in raw or "单选" in raw:
        return "single"
    if "multiple" in raw or "多选" in raw:
        return "multiple"
    if "true" in raw or "false" in raw or "判断" in raw:
        return "true_false"
    return "single"


def _strip_option_prefix(opt: str) -> str:
    return re.sub(r"^[A-D][\.\、\:\：]\s*", "", opt).strip()


def _json_candidates(text: str) -> list[str]:
    """从模型返回中提取可能的 JSON 文本候选。"""
    s = (text or "").strip()
    out = []
    if s:
        out.append(s)
    fenced = re.findall(r"```(?:json)?\s*([\s\S]*?)\s*```", s, flags=re.IGNORECASE)
    out.extend([x.strip() for x in fenced if x and x.strip()])
    m = re.search(r"\{[\s\S]*\}", s)
    if m:
        out.append(m.group(0).strip())
    # 去重（保序）
    uniq = []
    seen = set()
    for c in out:
        if c not in seen:
            uniq.append(c)
            seen.add(c)
    return uniq


def _parse_questions_json(text: str) -> dict:
    """尽量容错地解析模型返回中的 JSON。"""
    last_err = None
    for cand in _json_candidates(text):
        normalized = cand.replace("“", "\"").replace("”", "\"")
        # 常见错误兜底：去掉末尾多余逗号
        normalized = re.sub(r",\s*([}\]])", r"\1", normalized)
        try:
            return json.loads(normalized)
        except Exception as e:
            last_err = e
            # 二级兜底：json-repair 自动修复缺逗号/引号等结构错误
            if repair_json is not None:
                try:
                    repaired = repair_json(normalized)
                    return json.loads(repaired)
                except Exception as e2:
                    last_err = e2
            continue
    if last_err:
        raise last_err
    raise ValueError("无法解析AI响应")


def _repair_questions_json_via_llm(*, base_url: str, api_key: str, model: str, broken_text: str) -> str:
    """
    二次调用模型修复非标准 JSON，要求仅输出合法 JSON。
    仅在首次解析失败时触发，避免前端 400。
    """
    prompt = (
        "请将下面文本修复为严格合法 JSON，且保持语义不变。"
        "要求：\n"
        "1) 仅输出一个 JSON 对象，不要代码块标记，不要解释文字；\n"
        "2) 顶层必须是 {\"questions\": [...]}；\n"
        "3) 保留 type/content/options/correctAnswer/score 字段；\n"
        "4) 修复缺失逗号、非法引号、尾逗号、转义问题。\n\n"
        "待修复文本如下：\n"
        f"{broken_text}"
    )
    url = f"{base_url}/chat/completions"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "max_tokens": 2400,
    }
    resp = requests.post(
        url,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        json=payload,
        timeout=60,
    )
    if not resp.ok:
        raise ValueError(f"AI响应修复失败: HTTP {resp.status_code}")
    data = resp.json()
    repaired = (data.get("choices") or [{}])[0].get("message", {}).get("content", "")
    if not repaired:
        raise ValueError("AI响应修复失败: 空响应")
    return repaired


def _call_chat_completion(*, base_url: str, api_key: str, model: str, prompt: str, temperature: float = 0.7, max_tokens: int = 2000) -> str:
    """统一调用大模型聊天接口，返回 message.content。"""
    url = f"{base_url}/chat/completions"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    resp = requests.post(
        url,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        json=payload,
        timeout=60,
    )
    if not resp.ok:
        err_body = resp.text
        if len(err_body) > 500:
            err_body = err_body[:500] + "..."
        raise ValueError(f"大模型 API 调用失败: HTTP {resp.status_code}，响应: {err_body}")
    data = resp.json()
    content = (data.get("choices") or [{}])[0].get("message", {}).get("content", "")
    if not content:
        raise ValueError("大模型未返回有效内容")
    return content


def _normalize_target_counts(question_types: dict) -> dict:
    q = question_types or {}
    return {
        "single": max(0, int(q.get("single", 0) or 0)),
        "multiple": max(0, int(q.get("multiple", 0) or 0)),
        "true_false": max(0, int(q.get("trueFalse", 0) or 0)),
    }


def _pick_questions_to_target(questions: list, target: dict) -> tuple[list, dict]:
    """
    按请求数量选题（超出则截断，不足则统计 missing）。
    返回: (picked, missing)
    """
    by_type = {"single": [], "multiple": [], "true_false": []}
    for q in questions:
        t = q.get("type")
        if t in by_type:
            by_type[t].append(q)
    picked = []
    missing = {}
    for t in ("single", "multiple", "true_false"):
        need = target[t]
        chosen = by_type[t][:need]
        picked.extend(chosen)
        if len(chosen) < need:
            missing[t] = need - len(chosen)
    return picked, missing


def _normalize_question_stem(text: str) -> str:
    s = (text or "").strip().lower()
    s = re.sub(r"\s+", "", s)
    s = re.sub(r"[，。！？、,.!?;；:\"'“”‘’（）()\[\]{}\-_/|]", "", s)
    return s


def _dedupe_questions(questions: list) -> list:
    """按（题型 + 题干归一化）去重，保留先出现的题。"""
    seen = set()
    out = []
    for q in questions:
        t = q.get("type") or ""
        stem = _normalize_question_stem(q.get("content") or "")
        if not stem:
            continue
        key = f"{t}|{stem}"
        if key in seen:
            continue
        seen.add(key)
        out.append(q)
    return out


def _build_avoid_duplicates_hint(existing_questions: list, limit: int = 80) -> str:
    """把已生成题干塞回 prompt，提示模型避免重复。"""
    if not existing_questions:
        return ""
    items = []
    for i, q in enumerate(existing_questions[:limit], start=1):
        t = q.get("type") or ""
        label = "单选题" if t == "single" else ("多选题" if t == "multiple" else "判断题")
        stem = (q.get("content") or "").strip().replace("\n", " ")
        if stem:
            items.append(f"{i}. [{label}] {stem}")
    if not items:
        return ""
    return (
        "\n\n【已生成题目（禁止重复）】\n"
        + "\n".join(items)
        + "\n\n请确保新生成题目与以上题干不重复、考点尽量不重复。"
    )


def _is_valid_question_item(q: dict) -> bool:
    """过滤不完整题目：必须有题干、选项与有效正确答案。"""
    qtype = q.get("type")
    content = (q.get("content") or "").strip()
    if not content:
        return False
    # 过滤明显截断/不完整题干（如以逗号、顿号、冒号结尾）
    if len(content) < 6 or re.search(r"[，、,:：;；（\(\-]$", content):
        return False
    options = q.get("options") or []
    correct = q.get("correctAnswer")
    if qtype == "single":
        if not isinstance(correct, str) or correct not in ("A", "B", "C", "D", "E", "F"):
            return False
        idx = ord(correct) - ord("A")
        if not isinstance(options, list) or idx < 0 or idx >= len(options):
            return False
        valid_opts = [str(o).strip() for o in options if str(o).strip()]
        return len(valid_opts) >= 2
    if qtype == "multiple":
        if not isinstance(correct, list) or len(correct) < 2:
            return False
        valid_letters = []
        for c in correct:
            if not isinstance(c, str):
                return False
            c = c.strip().upper()
            if c not in ("A", "B", "C", "D", "E", "F"):
                return False
            valid_letters.append(c)
        for c in valid_letters:
            idx = ord(c) - ord("A")
            if idx < 0 or idx >= len(options):
                return False
        valid_opts = [str(o).strip() for o in options if str(o).strip()]
        return len(valid_opts) >= 2
    if qtype == "true_false":
        return isinstance(correct, str) and correct in ("A", "B")
    return False


def parse_questions(response_text: str, difficulty: str, *, base_url: str = "", api_key: str = "", model: str = "") -> list:
    try:
        parsed = _parse_questions_json(response_text)
        if not isinstance(parsed, dict):
            raise ValueError("AI返回的 JSON 不是对象")
    except Exception as first_err:
        # 首次失败时尝试自动修复，降低“格式不正确”报错概率
        if base_url and api_key and model:
            try:
                repaired = _repair_questions_json_via_llm(
                    base_url=base_url,
                    api_key=api_key,
                    model=model,
                    broken_text=response_text,
                )
                parsed = _parse_questions_json(repaired)
                if not isinstance(parsed, dict):
                    raise ValueError("修复后的 JSON 不是对象")
            except Exception:
                raise ValueError(f"AI生成的题目格式不正确: {first_err}") from first_err
        else:
            raise ValueError(f"AI生成的题目格式不正确: {first_err}") from first_err
    try:
        questions = parsed.get("questions") or []
        result = []
        base_id = int(time.time() * 1000)
        for i, q in enumerate(questions):
            raw_type = (q.get("type") or "").lower()
            norm_type = _normalize_type(raw_type)
            content = q.get("content", "")
            options = q.get("options") or []
            correct = q.get("correctAnswer")

            if norm_type == "true_false":
                if correct in ("正确", "A"):
                    correct = "A"
                elif correct in ("错误", "B"):
                    correct = "B"
                else:
                    correct = "A"
                if not options:
                    options = ["正确", "错误"]
                processed_options = options
            else:
                processed_options = [_strip_option_prefix(str(o)) for o in options]

            result.append({
                "id": f"ai-{base_id}-{i}",
                "type": norm_type,
                "content": content,
                "options": processed_options,
                "correctAnswer": correct,
                "difficulty": difficulty,
                "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
            })
        # 剔除“有题干但无有效答案”等不完整题，避免前端出现“未设置”
        return [x for x in result if _is_valid_question_item(x)]
    except Exception as e:
        raise ValueError(f"AI生成的题目格式不正确: {e}") from e


def generate_questions(body: dict, progress_cb=None) -> list:
    raw = db.get_all_config()
    api_key = (raw.get("LLM_API_KEY") or os.getenv("LLM_API_KEY") or LLM_API_KEY or "").strip()
    base_url = (raw.get("LLM_BASE_URL") or os.getenv("LLM_BASE_URL") or LLM_BASE_URL or "").strip().rstrip("/")
    model = (raw.get("LLM_MODEL") or os.getenv("LLM_MODEL") or LLM_MODEL or "qwen-max").strip()
    if not api_key:
        raise ValueError("未配置大模型 API Key，请在系统配置管理中设置 LLM_API_KEY，或在 .env 中设置")
    # 汇总传给大模型的内容：难度、题型数量、自定义要求在 build_prompt 中拼入；此处准备「上传的文件内容」
    content = (body.get("content") or "").strip()
    # 本地存储绝对路径：前端直接传入 localCachePaths（磁盘绝对路径），后端直接读取，无需 HTTP 下载
    local_cache_paths = body.get("localCachePaths") or []
    failed_files = []  # 记录提取失败的文件名
    if local_cache_paths and isinstance(local_cache_paths, list):
        for abs_path in local_cache_paths:
            if not abs_path or not isinstance(abs_path, str):
                continue
            full = Path(abs_path)
            if full.exists() and full.is_file():
                text = _extract_text_from_file(full)
                if text:
                    content += "\n\n" + text
                else:
                    failed_files.append(full.name)
            else:
                logger.warning("localCachePath 文件不存在: %s", abs_path)
                failed_files.append(full.name or abs_path)
    # 本地存储：从 filePaths（uploads 下文件名）读磁盘并提取文本
    file_paths = body.get("filePaths") or []
    if file_paths and isinstance(file_paths, list):
        for name in file_paths:
            if not name or not isinstance(name, str):
                continue
            safe_name = Path(name).name
            eff_dir = _effective_upload_dir()
            full = eff_dir / safe_name
            if full.resolve().is_relative_to(eff_dir.resolve()):
                text = _extract_text_from_file(full)
                if text:
                    content += "\n\n" + text
                else:
                    failed_files.append(safe_name)
    # 上传路径为 OSS 或知识库外链：通过 fileUrls 先读取（下载）文件，提取文本后再传给大模型
    file_urls = body.get("fileUrls") or []
    if file_urls and isinstance(file_urls, list):
        for url in file_urls:
            if not url or not isinstance(url, str) or not url.strip().startswith(("http://", "https://")):
                continue
            try:
                parsed_path_raw = urlparse(url).path or ""
                parsed_path = parsed_path_raw.lower()
                # 本地存储：URL 路径为 /uploads/xxx，直接读磁盘，避免 HTTP 下载
                if parsed_path.startswith("/uploads/"):
                    eff_dir = _effective_upload_dir()
                    file_name = Path(parsed_path_raw).name
                    full = eff_dir / file_name
                    if full.exists() and full.resolve().is_relative_to(eff_dir.resolve()):
                        text = _extract_text_from_file(full)
                        if text:
                            content += "\n\n" + text
                        else:
                            failed_files.append(file_name)
                        continue
                    # 如果都找不到，记录失败
                    logger.warning("本地文件不存在: %s (解析为 %s)", url, full)
                    failed_files.append(file_name)
                    continue

                # OSS 等外链：通过 HTTP 下载
                resp = requests.get(url.strip(), timeout=30)
                resp.raise_for_status()
                raw_bytes = resp.content
                # 推断后缀：URL 路径或 Content-Type
                suffix = Path(parsed_path).suffix if parsed_path else ""
                if suffix not in (".pdf", ".docx", ".doc", ".pptx", ".ppt", ".xlsx", ".xls", ".txt"):
                    ct = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                    if "pdf" in ct:
                        suffix = ".pdf"
                    elif "word" in ct or "document" in ct:
                        suffix = ".docx"
                    elif "sheet" in ct or "excel" in ct:
                        suffix = ".xlsx"
                    elif "presentation" in ct or "powerpoint" in ct:
                        suffix = ".pptx"
                    else:
                        suffix = ".txt"
                with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                    tmp.write(raw_bytes)
                    tmp_path = Path(tmp.name)
                try:
                    text = _extract_text_from_file(tmp_path)
                    if text:
                        content += "\n\n" + text
                    else:
                        # 从 URL 提取文件名用于错误提示
                        url_name = Path(urlparse(url).path).name or url
                        failed_files.append(url_name)
                finally:
                    tmp_path.unlink(missing_ok=True)
            except Exception as e:
                logger.warning("下载知识库文件失败: %s, 错误: %s", url, e)
                url_name = Path(urlparse(url).path).name or url
                failed_files.append(url_name)
                continue
    body = {**body, "content": content.strip()}
    custom_instructions = (body.get("customInstructions") or "").strip()
    # 若上传了文件却抽不出文本，且也无参考正文/自定义要求，则拒绝（避免无依据出题）
    all_files = local_cache_paths + file_paths + file_urls
    if all_files and not content.strip() and not custom_instructions:
        detail = ""
        if failed_files:
            detail = f" 以下文件无法提取文本：{', '.join(failed_files)}。"
        raise ValueError(
            f"已上传文件但无法从文档中提取文本（请确认文件格式为 PDF/Word/Excel/PPT/TXT 且非纯图片或损坏），请更换文件或填写自定义要求后重试。{detail}"
        )
    if failed_files and content.strip():
        logger.info("部分文件提取失败（%d 个），但仍有 %d 字符文本可供出题: %s",
                     len(failed_files), len(content), ", ".join(failed_files))
    target = _normalize_target_counts(body.get("questionTypes") or {})
    difficulty = body.get("difficulty", "medium")

    # 分批循环生成，直到凑齐目标数量
    all_questions: list = []
    last_err = None
    while True:
        _, missing = _pick_questions_to_target(all_questions, target)
        if not missing:
            break
        batch_body = {
            **body,
            "questionTypes": {
                "single": missing.get("single", 0),
                "multiple": missing.get("multiple", 0),
                "trueFalse": missing.get("true_false", 0),
            },
        }
        prompt = build_prompt(batch_body)
        prompt += _build_avoid_duplicates_hint(all_questions, limit=100)
        prompt += (
            "\n\n【额外要求】本轮只生成仍缺少的题型与数量；"
            "不要输出与已生成题目重复或高度相似的题干；只返回严格 JSON。"
        )
        try:
            content = _call_chat_completion(
                base_url=base_url,
                api_key=api_key,
                model=model,
                prompt=prompt,
                temperature=0.4,
                max_tokens=2200,
            )
            parsed = parse_questions(
                content,
                difficulty,
                base_url=base_url,
                api_key=api_key,
                model=model,
            )
            all_questions = _dedupe_questions(all_questions + parsed)
            if progress_cb:
                selected_now, missing_now = _pick_questions_to_target(all_questions, target)
                try:
                    progress_cb({
                        "questions": selected_now,
                        "missing": missing_now,
                        "target": target,
                    })
                except Exception:
                    pass
        except ValueError as e:
            msg = str(e)
            last_err = e
            if "HTTP 401" in msg:
                raise ValueError(
                    "大模型 API Key 无效或已过期。请在项目根目录 .env 中重新配置 LLM_API_KEY，并在模型服务控制台确认 Key 有效。"
                ) from e
            continue

    selected, missing = _pick_questions_to_target(all_questions, target)

    if missing:
        extra = f"（最后一次错误: {last_err}）" if last_err else ""
        raise ValueError(
            "AI 未按要求生成足够题目数量："
            f"单选缺 {missing.get('single', 0)}、"
            f"多选缺 {missing.get('multiple', 0)}、"
            f"判断缺 {missing.get('true_false', 0)}。请重试或缩小题量。{extra}"
        )
    return selected
