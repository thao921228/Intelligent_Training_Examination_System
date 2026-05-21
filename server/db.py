"""
PostgreSQL 数据库访问，与现有 API 兼容（用户 id 以字符串形式返回前端）。
"""
import json
from typing import Any, List, Optional

import psycopg2
from psycopg2 import OperationalError, InterfaceError
from psycopg2 import pool
from psycopg2.extras import RealDictCursor
import bcrypt

from config import DATABASE_URL

_pool = None


def get_pool():
    global _pool
    if _pool is None:
        if not DATABASE_URL:
            raise RuntimeError("DATABASE_URL 未配置，请在 .env 中设置 DB_* 或 DATABASE_URL")
        _pool = pool.SimpleConnectionPool(
            minconn=1, maxconn=10, dsn=DATABASE_URL
        )
    return _pool


def get_conn():
    """
    从连接池获取可用连接。
    处理 PostgreSQL 重启/断连后池内“僵尸连接”导致的 OperationalError。
    """
    p = get_pool()
    last_err = None
    for _ in range(2):
        conn = p.getconn()
        try:
            if conn.closed != 0:
                p.putconn(conn, close=True)
                continue
            # 轻量探活，确保连接可用
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
                cur.fetchone()
            return conn
        except (OperationalError, InterfaceError) as e:
            last_err = e
            try:
                p.putconn(conn, close=True)
            except Exception:
                pass
            continue
    if last_err:
        raise last_err
    raise RuntimeError("无法获取数据库连接")


def put_conn(conn):
    if conn is None:
        return
    try:
        # 断开连接不回池，避免污染连接池
        if getattr(conn, "closed", 1) != 0:
            get_pool().putconn(conn, close=True)
        else:
            get_pool().putconn(conn)
    except Exception:
        try:
            get_pool().putconn(conn, close=True)
        except Exception:
            pass


def init_db():
    """确保连接可用、system_config 表存在，并填充默认管理员（无用户时）。课程/课时表请先执行 server/sql/schema.sql。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS system_config (
                    key   VARCHAR(255) PRIMARY KEY,
                    value TEXT NOT NULL DEFAULT ''
                )
            """)
            # 多用户并发写入：为核心业务表补充 updated_at（乐观锁版本字段）
            cur.execute("ALTER TABLE courses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now()")
            cur.execute("ALTER TABLE courses ADD COLUMN IF NOT EXISTS allow_resume_exit BOOLEAN NOT NULL DEFAULT false")
            cur.execute("ALTER TABLE courses ADD COLUMN IF NOT EXISTS scheduled_publish_at TIMESTAMPTZ")
            cur.execute("ALTER TABLE lessons ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now()")
            cur.execute("ALTER TABLE lessons ADD COLUMN IF NOT EXISTS tab_switch_check_enabled BOOLEAN NOT NULL DEFAULT true")
            cur.execute("ALTER TABLE lessons ADD COLUMN IF NOT EXISTS tab_switch_limit INTEGER NOT NULL DEFAULT 3")
            cur.execute("ALTER TABLE exams ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now()")
            cur.execute("ALTER TABLE exams ADD COLUMN IF NOT EXISTS tab_switch_check_enabled BOOLEAN NOT NULL DEFAULT true")
            cur.execute("ALTER TABLE exams ADD COLUMN IF NOT EXISTS tab_switch_limit INTEGER NOT NULL DEFAULT 3")
            cur.execute("ALTER TABLE exams ADD COLUMN IF NOT EXISTS scheduled_publish_at TIMESTAMPTZ")
            cur.execute("ALTER TABLE learning_progress ADD COLUMN IF NOT EXISTS lesson_durations_json JSONB NOT NULL DEFAULT '{}'::jsonb")
            # 课程评论表（若 schema 未执行过则自动创建，避免 500）
            cur.execute("""
                CREATE TABLE IF NOT EXISTS course_comments (
                    id         SERIAL PRIMARY KEY,
                    course_id  INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    content    TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS course_comment_reactions (
                    comment_id INTEGER NOT NULL REFERENCES course_comments(id) ON DELETE CASCADE,
                    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    reaction   VARCHAR(16) NOT NULL CHECK (reaction IN ('like', 'dislike')),
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    PRIMARY KEY (comment_id, user_id)
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS knowledge_folders (
                    id         SERIAL PRIMARY KEY,
                    name       VARCHAR(255) NOT NULL,
                    parent_id  INTEGER REFERENCES knowledge_folders(id) ON DELETE SET NULL,
                    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("ALTER TABLE course_folders ADD COLUMN IF NOT EXISTS shared_with_json JSONB NOT NULL DEFAULT '[]'::jsonb")
            cur.execute("ALTER TABLE exam_folders ADD COLUMN IF NOT EXISTS shared_with_json JSONB NOT NULL DEFAULT '[]'::jsonb")
            cur.execute("ALTER TABLE knowledge_folders ADD COLUMN IF NOT EXISTS shared_with_json JSONB NOT NULL DEFAULT '[]'::jsonb")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS knowledge_assets (
                    id               SERIAL PRIMARY KEY,
                    name             VARCHAR(512) NOT NULL,
                    file_type        VARCHAR(64) NOT NULL,
                    size             BIGINT NOT NULL DEFAULT 0,
                    url              TEXT NOT NULL,
                    preview_path     TEXT,
                    local_cache_path TEXT,
                    folder_id        INTEGER REFERENCES knowledge_folders(id) ON DELETE SET NULL,
                    owner_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS lesson_reactions (
                    lesson_id  INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
                    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    reaction   VARCHAR(16) NOT NULL CHECK (reaction IN ('like', 'dislike')),
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    PRIMARY KEY (lesson_id, user_id)
                )
            """)
            # users 表扩展：工号 + 首次登录需改密码 + 中心/部门
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64) UNIQUE")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS center VARCHAR(128) NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS department VARCHAR(128) NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_department VARCHAR(128) NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title VARCHAR(128) NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS show_watermark BOOLEAN NOT NULL DEFAULT true")
            cur.execute("ALTER TABLE questions ADD COLUMN IF NOT EXISTS score NUMERIC(10,2)")
            cur.execute("ALTER TABLE exams ADD COLUMN IF NOT EXISTS exam_kind VARCHAR(32) NOT NULL DEFAULT 'exam'")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS question_bank_folders (
                    id         SERIAL PRIMARY KEY,
                    name       VARCHAR(255) NOT NULL,
                    parent_id  INTEGER REFERENCES question_bank_folders(id) ON DELETE SET NULL,
                    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    shared_with_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS question_banks (
                    id                      SERIAL PRIMARY KEY,
                    folder_id               INTEGER REFERENCES question_bank_folders(id) ON DELETE SET NULL,
                    owner_id                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    title                   VARCHAR(500) NOT NULL,
                    description             TEXT,
                    difficulty              VARCHAR(32) NOT NULL DEFAULT 'medium',
                    question_types_json     JSONB NOT NULL DEFAULT '{"single":0,"multiple":0,"trueFalse":0}',
                    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS question_bank_questions (
                    id                  SERIAL PRIMARY KEY,
                    bank_id             INTEGER NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
                    type                VARCHAR(32) NOT NULL CHECK (type IN ('single', 'multiple', 'true_false', 'short_answer')),
                    content             TEXT NOT NULL,
                    options_json        JSONB NOT NULL DEFAULT '[]',
                    correct_answer_json JSONB NOT NULL,
                    difficulty          VARCHAR(32) NOT NULL DEFAULT 'medium',
                    score               NUMERIC(10,2),
                    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """)
            cur.execute("ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_bank_id INTEGER REFERENCES question_banks(id) ON DELETE SET NULL")
            cur.execute("ALTER TABLE questions ADD COLUMN IF NOT EXISTS source_bank_question_id INTEGER REFERENCES question_bank_questions(id) ON DELETE SET NULL")
            # 考试结果：同一用户同一考试可多次作答，每次独立一条记录（移除旧版 UNIQUE 覆盖写入）
            cur.execute(
                "ALTER TABLE exam_results DROP CONSTRAINT IF EXISTS exam_results_exam_id_user_id_key"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS ix_exam_results_user_exam_completed ON exam_results(user_id, exam_id, completed_at DESC)"
            )
            conn.commit()
            cur.execute("SELECT id FROM users LIMIT 1")
            if cur.fetchone() is None:
                hashed = bcrypt.hashpw("admin123".encode(), bcrypt.gensalt(rounds=10)).decode()
                cur.execute(
                    "INSERT INTO users (name, email, password, role, created_at) VALUES (%s, %s, %s, %s, now())",
                    ("管理员", "admin@company.com", hashed, "admin"),
                )
                conn.commit()
                print("已创建默认管理员账号: admin@company.com / admin123")
    finally:
        put_conn(conn)


def get_config(key: str) -> Optional[str]:
    """获取系统配置项，不存在返回 None。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT value FROM system_config WHERE key = %s", (key,))
            row = cur.fetchone()
            return row["value"] if row else None
    finally:
        put_conn(conn)


def get_all_config() -> dict:
    """获取全部系统配置，返回 { key: value }。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT key, value FROM system_config")
            return {r["key"]: r["value"] for r in cur.fetchall()}
    finally:
        put_conn(conn)


def set_config(key: str, value: str) -> None:
    """设置单条系统配置。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO system_config (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                (key, value),
            )
            conn.commit()
    finally:
        put_conn(conn)


def set_config_batch(pairs: dict) -> None:
    """批量设置系统配置。"""
    if not pairs:
        return
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            for k, v in pairs.items():
                if k is None or k == "":
                    continue
                cur.execute(
                    "INSERT INTO system_config (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
                    (str(k).strip(), str(v) if v is not None else ""),
                )
            conn.commit()
    finally:
        put_conn(conn)


def _user_row_to_dict(row):
    if not row:
        return None
    d = {
        "id": str(row["id"]),
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "center": row.get("center") or "",
        "department": row.get("department") or "",
        "subDepartment": row.get("sub_department") or "",
        "jobTitle": row.get("job_title") or "",
        "showWatermark": bool(row.get("show_watermark", True)),
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }
    if "employee_id" in row and row["employee_id"]:
        d["employeeId"] = row["employee_id"]
    if "must_change_password" in row:
        d["mustChangePassword"] = bool(row["must_change_password"])
    return d


def find_user_by_email(email):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE email = %s", (email,))
            return cur.fetchone()
    finally:
        put_conn(conn)


def find_user_by_employee_id(eid):
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE employee_id = %s", (eid,))
            return cur.fetchone()
    finally:
        put_conn(conn)


def find_user_by_login(login_str):
    """按邮箱或工号查找用户（登录时使用）"""
    user = find_user_by_email(login_str)
    if user:
        return user
    return find_user_by_employee_id(login_str)


def find_user_by_id(id_val):
    try:
        uid = int(id_val)
    except (TypeError, ValueError):
        return None
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM users WHERE id = %s", (uid,))
            return cur.fetchone()
    finally:
        put_conn(conn)


def validate_password(plain: str, hash_str: str) -> bool:
    return bcrypt.checkpw(plain.encode(), hash_str.encode())


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode(), bcrypt.gensalt(rounds=10)).decode()


def list_users():
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT id, name, email, employee_id, role, center, department, sub_department, job_title, show_watermark, must_change_password, created_at FROM users ORDER BY created_at ASC")
            rows = cur.fetchall()
            return [_user_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def create_user(*, name, email, password, role, employee_id=None, center="", department="", sub_department="", job_title="", show_watermark=True, must_change_password=False):
    conn = get_conn()
    try:
        hashed = hash_password(password)
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """INSERT INTO users (name, email, employee_id, password, role, center, department, sub_department, job_title, show_watermark, must_change_password, created_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                   RETURNING id, name, email, employee_id, role, center, department, sub_department, job_title, show_watermark, must_change_password, created_at""",
                (name, email, employee_id or None, hashed, role, center or "", department or "", sub_department or "", job_title or "", bool(show_watermark), must_change_password),
            )
            row = cur.fetchone()
            conn.commit()
            return _user_row_to_dict(row)
    finally:
        put_conn(conn)


def email_exists(email):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM users WHERE email = %s", (email,))
            return cur.fetchone() is not None
    finally:
        put_conn(conn)


def update_user(id_val, updates):
    try:
        uid = int(id_val)
    except (TypeError, ValueError):
        return None
    allowed = {"name", "email", "password", "role", "employee_id", "center", "department", "sub_department", "job_title", "show_watermark", "must_change_password"}
    set_parts = []
    values = []
    for k, v in updates.items():
        if k in allowed and v is not None:
            set_parts.append(f"{k} = %s")
            values.append(hash_password(v) if k == "password" else v)
    if not set_parts:
        row = find_user_by_id(id_val)
        return _user_row_to_dict(row) if row else None
    values.append(uid)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                f"UPDATE users SET {', '.join(set_parts)} WHERE id = %s",
                values,
            )
            conn.commit()
            cur.execute("SELECT id, name, email, employee_id, role, center, department, sub_department, job_title, show_watermark, must_change_password, created_at FROM users WHERE id = %s", (uid,))
            row = cur.fetchone()
            return _user_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def batch_update_role(user_ids, role):
    """批量修改用户角色"""
    if not user_ids:
        return 0
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE users SET role = %s WHERE id = ANY(%s::int[])",
                (role, user_ids),
            )
            conn.commit()
            return cur.rowcount
    finally:
        put_conn(conn)


def delete_user(id_val):
    try:
        uid = int(id_val)
    except (TypeError, ValueError):
        return False
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM users WHERE id = %s", (uid,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def user_from_row(row):
    if not row:
        return None
    d = {
        "id": str(row["id"]),
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "center": row.get("center") or "",
        "department": row.get("department") or "",
        "subDepartment": row.get("sub_department") or "",
        "jobTitle": row.get("job_title") or "",
        "showWatermark": bool(row.get("show_watermark", True)),
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }
    if "employee_id" in row and row["employee_id"]:
        d["employeeId"] = row["employee_id"]
    if "must_change_password" in row:
        d["mustChangePassword"] = bool(row["must_change_password"])
    return d


# ---------- 课程 / 课时（与 schema 中 courses、lessons 表对应）----------
def _course_row_to_dict(row, lessons: Optional[List[dict]] = None) -> Optional[dict]:
    if not row:
        return None
    assigned = row.get("assigned_employees_json")
    if isinstance(assigned, str):
        try:
            assigned = json.loads(assigned) if assigned else []
        except Exception:
            assigned = []
    return {
        "id": str(row["id"]),
        "title": row["title"],
        "description": row["description"] or "",
        "folderId": str(row["folder_id"]) if row.get("folder_id") is not None else None,
        "ownerId": str(row["owner_id"]) if row.get("owner_id") is not None else None,
        "published": bool(row["published"]),
        "publishedAt": row["published_at"].isoformat() if row.get("published_at") else None,
        "scheduledPublishAt": row["scheduled_publish_at"].isoformat() if row.get("scheduled_publish_at") else None,
        "allowResumeExit": bool(row.get("allow_resume_exit", False)),
        "assignedEmployees": assigned if isinstance(assigned, list) else [],
        "category": row.get("category") or "",
        "examKind": row.get("exam_kind") or "exam",
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
        "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") and hasattr(row["updated_at"], "isoformat") else (str(row["updated_at"]) if row.get("updated_at") else None),
        "lessons": lessons if lessons is not None else [],
    }


def _lesson_row_to_dict(row) -> dict:
    files = row.get("files_json")
    if isinstance(files, str):
        try:
            files = json.loads(files) if files else []
        except Exception:
            files = []
    if not isinstance(files, list):
        files = []
    return {
        "id": str(row["id"]),
        "courseId": str(row["course_id"]),
        "title": row["title"],
        "content": row["content"] or "",
        "duration": int(row["duration"]) if row.get("duration") is not None else 0,
        "tabSwitchCheckEnabled": bool(row.get("tab_switch_check_enabled", True)),
        "tabSwitchLimit": int(row.get("tab_switch_limit")) if row.get("tab_switch_limit") is not None else 3,
        "files": files,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
        "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") and hasattr(row["updated_at"], "isoformat") else (str(row["updated_at"]) if row.get("updated_at") else None),
    }


def list_courses(owner_id: Optional[str] = None, assigned_to_user_id: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if assigned_to_user_id:
                cur.execute(
                    """
                    SELECT c.* FROM courses c
                    WHERE c.assigned_employees_json @> jsonb_build_array(%s::text)
                      AND c.published = TRUE
                    ORDER BY c.id DESC
                    """,
                    (str(assigned_to_user_id),),
                )
            elif owner_id:
                cur.execute(
                    "SELECT * FROM courses WHERE owner_id = %s ORDER BY id DESC",
                    (int(owner_id),),
                )
            else:
                cur.execute("SELECT * FROM courses ORDER BY id DESC")
            rows = cur.fetchall()
        out = []
        for r in rows:
            lessons = list_lessons(r["id"])
            out.append(_course_row_to_dict(r, lessons))
        return out
    finally:
        put_conn(conn)


def get_course(course_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM courses WHERE id = %s", (course_id,))
            row = cur.fetchone()
        if not row:
            return None
        lessons = list_lessons(row["id"])
        return _course_row_to_dict(row, lessons)
    finally:
        put_conn(conn)


def _course_folder_row_to_dict(row) -> dict:
    shared = row.get("shared_with_json")
    shared_ids = []
    if isinstance(shared, list):
        shared_ids = [str(x) for x in shared if str(x).strip()]
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "parentId": str(row["parent_id"]) if row.get("parent_id") is not None else None,
        "ownerId": str(row["owner_id"]),
        "sharedWithIds": shared_ids,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_course_folders(owner_id: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if owner_id:
                cur.execute(
                    "SELECT * FROM course_folders WHERE owner_id = %s ORDER BY id ASC",
                    (int(owner_id),),
                )
            else:
                cur.execute("SELECT * FROM course_folders ORDER BY id ASC")
            rows = cur.fetchall()
        return [_course_folder_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def get_course_folder(folder_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM course_folders WHERE id = %s", (folder_id,))
            row = cur.fetchone()
        return _course_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def create_course_folder(name: str, owner_id: int, parent_id: Optional[int] = None) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO course_folders (name, parent_id, owner_id, shared_with_json, created_at)
                VALUES (%s, %s, %s, '[]'::jsonb, now())
                RETURNING id, name, parent_id, owner_id, shared_with_json, created_at
                """,
                (name.strip() or "未命名", parent_id, owner_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _course_folder_row_to_dict(row)
    finally:
        put_conn(conn)


def delete_course_folder(folder_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM course_folders WHERE id = %s", (folder_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def _exam_folder_row_to_dict(row) -> dict:
    shared = row.get("shared_with_json")
    shared_ids = []
    if isinstance(shared, list):
        shared_ids = [str(x) for x in shared if str(x).strip()]
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "parentId": str(row["parent_id"]) if row.get("parent_id") is not None else None,
        "ownerId": str(row["owner_id"]),
        "sharedWithIds": shared_ids,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_exam_folders(owner_id: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if owner_id:
                cur.execute(
                    "SELECT * FROM exam_folders WHERE owner_id = %s ORDER BY id ASC",
                    (int(owner_id),),
                )
            else:
                cur.execute("SELECT * FROM exam_folders ORDER BY id ASC")
            rows = cur.fetchall()
        return [_exam_folder_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def get_exam_folder(folder_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM exam_folders WHERE id = %s", (folder_id,))
            row = cur.fetchone()
        return _exam_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def create_exam_folder(name: str, owner_id: int, parent_id: Optional[int] = None) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO exam_folders (name, parent_id, owner_id, shared_with_json, created_at)
                VALUES (%s, %s, %s, '[]'::jsonb, now())
                RETURNING id, name, parent_id, owner_id, shared_with_json, created_at
                """,
                (name.strip() or "未命名", parent_id, owner_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _exam_folder_row_to_dict(row)
    finally:
        put_conn(conn)


def delete_exam_folder(folder_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM exam_folders WHERE id = %s", (folder_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def count_exams_in_exam_folder(folder_id: int) -> int:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 考试管理目录仅统计“独立考试”（lesson_id 为空），避免与课时考试混用。
            cur.execute("SELECT COUNT(*) FROM exams WHERE folder_id = %s AND lesson_id IS NULL", (folder_id,))
            return cur.fetchone()[0] or 0
    finally:
        put_conn(conn)


def _knowledge_folder_row_to_dict(row) -> dict:
    shared = row.get("shared_with_json")
    shared_ids = []
    if isinstance(shared, list):
        shared_ids = [str(x) for x in shared if str(x).strip()]
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "parentId": str(row["parent_id"]) if row.get("parent_id") is not None else None,
        "ownerId": str(row["owner_id"]),
        "sharedWithIds": shared_ids,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_knowledge_folders(owner_id: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if owner_id:
                cur.execute("SELECT * FROM knowledge_folders WHERE owner_id = %s ORDER BY id ASC", (int(owner_id),))
            else:
                cur.execute("SELECT * FROM knowledge_folders ORDER BY id ASC")
            rows = cur.fetchall()
        return [_knowledge_folder_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def create_knowledge_folder(name: str, owner_id: int, parent_id: Optional[int] = None) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO knowledge_folders (name, parent_id, owner_id, shared_with_json, created_at)
                VALUES (%s, %s, %s, '[]'::jsonb, now())
                RETURNING id, name, parent_id, owner_id, shared_with_json, created_at
                """,
                (name.strip() or "未命名", parent_id, owner_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _knowledge_folder_row_to_dict(row)
    finally:
        put_conn(conn)


def update_course_folder_shares(folder_id: int, shared_with_ids: List[int]) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "UPDATE course_folders SET shared_with_json = %s::jsonb WHERE id = %s RETURNING *",
                (json.dumps(shared_with_ids or []), folder_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _course_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def update_exam_folder_shares(folder_id: int, shared_with_ids: List[int]) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "UPDATE exam_folders SET shared_with_json = %s::jsonb WHERE id = %s RETURNING *",
                (json.dumps(shared_with_ids or []), folder_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _exam_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def update_knowledge_folder_shares(folder_id: int, shared_with_ids: List[int]) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "UPDATE knowledge_folders SET shared_with_json = %s::jsonb WHERE id = %s RETURNING *",
                (json.dumps(shared_with_ids or []), folder_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _knowledge_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def get_knowledge_folder(folder_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM knowledge_folders WHERE id = %s", (folder_id,))
            row = cur.fetchone()
        return _knowledge_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def delete_knowledge_folder(folder_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM knowledge_folders WHERE id = %s", (folder_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def _knowledge_asset_row_to_dict(row) -> dict:
    raw_url = row.get("url") or ""
    oss_bucket = None
    oss_key = None
    if isinstance(raw_url, str) and raw_url.startswith("oss://"):
        rest = raw_url[len("oss://"):]
        if "/" in rest:
            oss_bucket, oss_key = rest.split("/", 1)
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "type": row.get("file_type") or "application/octet-stream",
        "size": int(row.get("size") or 0),
        "url": raw_url,
        "ossBucketName": oss_bucket,
        "ossObjectKey": oss_key,
        "previewPath": row.get("preview_path"),
        "localCachePath": row.get("local_cache_path"),
        "folderId": str(row["folder_id"]) if row.get("folder_id") is not None else None,
        "ownerId": str(row["owner_id"]) if row.get("owner_id") is not None else None,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_knowledge_assets(folder_id: Optional[int] = None, owner_id: Optional[int] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            sql = "SELECT * FROM knowledge_assets WHERE 1=1"
            params: List[Any] = []
            if folder_id is not None:
                sql += " AND folder_id = %s"
                params.append(folder_id)
            if owner_id is not None:
                sql += " AND owner_id = %s"
                params.append(owner_id)
            sql += " ORDER BY id DESC"
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()
        return [_knowledge_asset_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def create_knowledge_asset(data: dict) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO knowledge_assets (
                    name, file_type, size, url, preview_path, local_cache_path, folder_id, owner_id, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING id, name, file_type, size, url, preview_path, local_cache_path, folder_id, owner_id, created_at
                """,
                (
                    data.get("name") or "未命名",
                    str(data.get("type") or "application/octet-stream")[:64],
                    int(data.get("size") or 0),
                    data.get("url") or "",
                    data.get("previewPath"),
                    data.get("localCachePath"),
                    _safe_folder_id(data.get("folderId")),
                    int(data["ownerId"]),
                ),
            )
            row = cur.fetchone()
            conn.commit()
        return _knowledge_asset_row_to_dict(row)
    finally:
        put_conn(conn)


def delete_knowledge_asset(asset_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM knowledge_assets WHERE id = %s", (asset_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def get_knowledge_asset(asset_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM knowledge_assets WHERE id = %s", (asset_id,))
            row = cur.fetchone()
        return _knowledge_asset_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def _safe_folder_id(value: Any) -> Optional[int]:
    """将 folderId 转为合法 INTEGER（1..2147483647），否则返回 None，避免前端时间戳或非法值导致 500。"""
    if value is None:
        return None
    try:
        n = int(value)
        if 1 <= n <= 2147483647:
            return n
    except (TypeError, ValueError):
        pass
    return None


def _resolve_course_folder_id(conn, folder_id: Optional[int]) -> Optional[int]:
    """若 folder_id 在 course_folders 中存在则返回，否则返回 None，避免外键约束 500。表不存在时也返回 None。"""
    if folder_id is None:
        return None
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM course_folders WHERE id = %s", (folder_id,))
            if cur.fetchone():
                return folder_id
    except Exception:
        pass
    return None


def _safe_owner_id(value: Any) -> Optional[int]:
    """安全转为 owner_id 整数，非法则返回 None。"""
    if value is None:
        return None
    try:
        n = int(value)
        if 1 <= n <= 2147483647:
            return n
    except (TypeError, ValueError):
        pass
    return None


def create_course(data: dict) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            raw_fid = _safe_folder_id(data.get("folderId"))
            folder_id = _resolve_course_folder_id(conn, raw_fid)
            owner_id = _safe_owner_id(data.get("ownerId"))
            cur.execute(
                """
                INSERT INTO courses (title, description, folder_id, owner_id, published, published_at, scheduled_publish_at, allow_resume_exit, assigned_employees_json, category, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(), now())
                RETURNING id, title, description, folder_id, owner_id, published, published_at, scheduled_publish_at, allow_resume_exit, assigned_employees_json, category, created_at, updated_at
                """,
                (
                    data.get("title") or "",
                    data.get("description") or "",
                    folder_id,
                    owner_id,
                    bool(data.get("published", False)),
                    None,  # published_at
                    data.get("scheduledPublishAt"),
                    bool(data.get("allowResumeExit", False)),
                    json.dumps(data.get("assignedEmployees") or []),
                    (data.get("category") or "")[:128],
                ),
            )
            row = cur.fetchone()
            conn.commit()
        return _course_row_to_dict(row, [])
    finally:
        put_conn(conn)


def update_course(course_id: int, data: dict) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            expected_updated_at = data.get("expectedUpdatedAt")
            where_sql = "id = %s"
            where_params: list = [course_id]
            if expected_updated_at is not None:
                where_sql += " AND updated_at = %s::timestamptz"
                where_params.append(str(expected_updated_at))

            set_parts: list[str] = []
            values: list = []
            if "title" in data:
                set_parts.append("title = %s")
                values.append(data.get("title") or "")
            if "description" in data:
                set_parts.append("description = %s")
                values.append(data.get("description") or "")
            if "folderId" in data:
                set_parts.append("folder_id = %s")
                values.append(_safe_folder_id(data.get("folderId")))
            if "ownerId" in data:
                set_parts.append("owner_id = %s")
                oid = data.get("ownerId")
                values.append(int(oid) if oid is not None and str(oid).strip() != "" else None)
            if "published" in data:
                set_parts.append("published = %s")
                values.append(bool(data["published"]))
                if not data["published"]:
                    set_parts.append("published_at = NULL")
            elif "publishedAt" in data:
                if data["publishedAt"] is None:
                    set_parts.append("published_at = NULL")
                else:
                    set_parts.append("published_at = %s")
                    values.append(data["publishedAt"])
            if "scheduledPublishAt" in data:
                if data["scheduledPublishAt"] is None:
                    set_parts.append("scheduled_publish_at = NULL")
                else:
                    set_parts.append("scheduled_publish_at = %s")
                    values.append(data["scheduledPublishAt"])
            if "allowResumeExit" in data:
                set_parts.append("allow_resume_exit = %s")
                values.append(bool(data.get("allowResumeExit")))
            if "assignedEmployees" in data:
                set_parts.append("assigned_employees_json = %s")
                values.append(json.dumps(data["assignedEmployees"] or []))
            if "category" in data:
                set_parts.append("category = %s")
                values.append((data.get("category") or "")[:128])

            if not set_parts:
                cur.execute(
                    "SELECT * FROM courses WHERE " + where_sql,
                    where_params,
                )
                row = cur.fetchone()
            else:
                set_parts.append("updated_at = now()")
                values.extend(where_params)
                cur.execute(
                    """
                    UPDATE courses SET
                    """
                    + ", ".join(set_parts)
                    + " WHERE "
                    + where_sql
                    + """
                    RETURNING id, title, description, folder_id, owner_id, published, published_at, scheduled_publish_at, allow_resume_exit, assigned_employees_json, category, created_at, updated_at
                    """,
                    values,
                )
                row = cur.fetchone()
            conn.commit()
        if not row:
            return None
        lessons = list_lessons(row["id"])
        return _course_row_to_dict(row, lessons)
    finally:
        put_conn(conn)


def delete_course(course_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM courses WHERE id = %s", (course_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def list_lessons(course_id: int) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM lessons WHERE course_id = %s ORDER BY id ASC", (course_id,))
            rows = cur.fetchall()
        return [_lesson_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def get_lesson(lesson_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM lessons WHERE id = %s", (lesson_id,))
            row = cur.fetchone()
        return _lesson_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def create_lesson(course_id: int, data: dict) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO lessons (
                    course_id, title, content, duration, tab_switch_check_enabled, tab_switch_limit, files_json, created_at, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, now(), now())
                RETURNING id, course_id, title, content, duration, tab_switch_check_enabled, tab_switch_limit, files_json, created_at, updated_at
                """,
                (
                    course_id,
                    data.get("title") or "",
                    data.get("content") or "",
                    int(data.get("duration") or 0),
                    bool(data.get("tabSwitchCheckEnabled", True)),
                    max(0, int(data.get("tabSwitchLimit") if data.get("tabSwitchLimit") is not None else 3)),
                    json.dumps(data.get("files") or []),
                ),
            )
            row = cur.fetchone()
            conn.commit()
        return _lesson_row_to_dict(row)
    finally:
        put_conn(conn)


def update_lesson(lesson_id: int, data: dict) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            updates = []
            values = []
            if "title" in data:
                updates.append("title = %s")
                values.append(data["title"])
            if "content" in data:
                updates.append("content = %s")
                values.append(data["content"])
            if "duration" in data:
                updates.append("duration = %s")
                values.append(int(data["duration"]))
            if "tabSwitchCheckEnabled" in data:
                updates.append("tab_switch_check_enabled = %s")
                values.append(bool(data["tabSwitchCheckEnabled"]))
            if "tabSwitchLimit" in data:
                updates.append("tab_switch_limit = %s")
                values.append(max(0, int(data["tabSwitchLimit"])))
            if "files" in data:
                updates.append("files_json = %s")
                values.append(json.dumps(data["files"]))
            updates.append("updated_at = now()")
            if not updates:
                return get_lesson(lesson_id)
            expected_updated_at = data.get("expectedUpdatedAt")
            where_sql = "id = %s"
            values.append(lesson_id)
            if expected_updated_at is not None:
                where_sql += " AND updated_at = %s::timestamptz"
                values.append(str(expected_updated_at))
            cur.execute(
                f"UPDATE lessons SET {', '.join(updates)} WHERE {where_sql} RETURNING id, course_id, title, content, duration, tab_switch_check_enabled, tab_switch_limit, files_json, created_at, updated_at",
                values,
            )
            row = cur.fetchone()
            conn.commit()
        return _lesson_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def update_lesson_files_json(lesson_id: int, files_json: list) -> bool:
    """仅更新课时的 files_json（用于 S3 缓冲后写回 local_path 等）。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("UPDATE lessons SET files_json = %s, updated_at = now() WHERE id = %s", (json.dumps(files_json), lesson_id))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def delete_lesson(lesson_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM lessons WHERE id = %s", (lesson_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def get_learning_progress(user_id: int, course_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT completed_lessons_json, lesson_durations_json, last_study_at, total_duration_seconds FROM learning_progress WHERE user_id = %s AND course_id = %s",
                (user_id, course_id),
            )
            row = cur.fetchone()
        if not row:
            return None
        completed = row.get("completed_lessons_json")
        lesson_durations = row.get("lesson_durations_json")
        if isinstance(completed, str):
            try:
                completed = json.loads(completed) if completed else []
            except Exception:
                completed = []
        if isinstance(lesson_durations, str):
            try:
                lesson_durations = json.loads(lesson_durations) if lesson_durations else {}
            except Exception:
                lesson_durations = {}
        if not isinstance(lesson_durations, dict):
            lesson_durations = {}
        return {
            "completedLessons": completed if isinstance(completed, list) else [],
            "lessonDurations": {str(k): int(v or 0) for k, v in lesson_durations.items()},
            "lastStudyAt": row["last_study_at"].isoformat() if row.get("last_study_at") else None,
            "totalDurationSeconds": int(row.get("total_duration_seconds") or 0),
        }
    finally:
        put_conn(conn)


def set_learning_progress(
    user_id: int,
    course_id: int,
    completed_lessons: list,
    total_duration_seconds: int = 0,
    lesson_durations: Optional[dict] = None,
) -> None:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO learning_progress (user_id, course_id, completed_lessons_json, lesson_durations_json, last_study_at, total_duration_seconds)
                VALUES (%s, %s, %s, %s, now(), %s)
                ON CONFLICT (user_id, course_id) DO UPDATE SET
                    completed_lessons_json = EXCLUDED.completed_lessons_json,
                    lesson_durations_json = EXCLUDED.lesson_durations_json,
                    last_study_at = now(),
                    total_duration_seconds = EXCLUDED.total_duration_seconds
                """,
                (
                    user_id,
                    course_id,
                    json.dumps(completed_lessons),
                    json.dumps(lesson_durations or {}),
                    total_duration_seconds,
                ),
            )
            conn.commit()
    finally:
        put_conn(conn)


def list_learning_progress_by_course(course_id: int) -> List[dict]:
    """按课程获取所有用户学习进度（管理员统计用）。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT user_id, completed_lessons_json, lesson_durations_json, last_study_at, total_duration_seconds
                FROM learning_progress
                WHERE course_id = %s
                """,
                (course_id,),
            )
            rows = cur.fetchall()
        out: List[dict] = []
        for row in rows:
            completed = row.get("completed_lessons_json")
            lesson_durations = row.get("lesson_durations_json")
            if isinstance(completed, str):
                try:
                    completed = json.loads(completed) if completed else []
                except Exception:
                    completed = []
            if isinstance(lesson_durations, str):
                try:
                    lesson_durations = json.loads(lesson_durations) if lesson_durations else {}
                except Exception:
                    lesson_durations = {}
            if not isinstance(lesson_durations, dict):
                lesson_durations = {}
            out.append({
                "userId": str(row.get("user_id")),
                "completedLessons": completed if isinstance(completed, list) else [],
                "lessonDurations": {str(k): int(v or 0) for k, v in lesson_durations.items()},
                "lastStudyAt": row["last_study_at"].isoformat() if row.get("last_study_at") else None,
                "totalDurationSeconds": int(row.get("total_duration_seconds") or 0),
            })
        return out
    finally:
        put_conn(conn)


def backfill_learning_progress_durations(user_id: Optional[int] = None) -> dict:
    """
    历史数据修复：`learning_progress.lesson_durations_json` 列后加，老数据默认 {}。
    对每条记录，若某课时已在 `completed_lessons_json` 中、但 `lesson_durations_json`
    缺失或为 0，则按该课时的应学秒数（lessons.duration * 60）补齐。
    幂等：不修改已有正值；仅 update 实际需要修复的行。
    可选 user_id：仅修复指定用户。
    返回：{"scanned": N, "updated": M, "filledLessons": K}
    """
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if user_id is None:
                cur.execute(
                    "SELECT user_id, course_id, completed_lessons_json, lesson_durations_json, total_duration_seconds "
                    "FROM learning_progress"
                )
            else:
                cur.execute(
                    "SELECT user_id, course_id, completed_lessons_json, lesson_durations_json, total_duration_seconds "
                    "FROM learning_progress WHERE user_id = %s",
                    (int(user_id),),
                )
            rows = cur.fetchall()

            course_ids = sorted({int(row["course_id"]) for row in rows if row.get("course_id") is not None})
            lessons_by_course: dict[int, list[tuple[int, int]]] = {}
            if course_ids:
                cur.execute(
                    "SELECT id, course_id, duration FROM lessons WHERE course_id = ANY(%s)",
                    (course_ids,),
                )
                for r in cur.fetchall():
                    cid = int(r["course_id"])
                    lessons_by_course.setdefault(cid, []).append(
                        (int(r["id"]), max(0, int(r["duration"] or 0)) * 60)
                    )

        scanned = len(rows)
        updated = 0
        filled_lessons = 0

        with conn.cursor() as cur:
            for row in rows:
                cid = int(row["course_id"]) if row.get("course_id") is not None else None
                if cid is None:
                    continue
                lessons = lessons_by_course.get(cid, [])
                if not lessons:
                    continue

                completed_raw = row.get("completed_lessons_json")
                if isinstance(completed_raw, str):
                    try:
                        completed_raw = json.loads(completed_raw) if completed_raw else []
                    except Exception:
                        completed_raw = []
                completed_keys = {str(x) for x in (completed_raw or [])}

                durations_raw = row.get("lesson_durations_json")
                if isinstance(durations_raw, str):
                    try:
                        durations_raw = json.loads(durations_raw) if durations_raw else {}
                    except Exception:
                        durations_raw = {}
                if not isinstance(durations_raw, dict):
                    durations_raw = {}

                new_durations = {str(k): int(v or 0) for k, v in durations_raw.items()}
                row_filled = 0
                for lesson_id, required_seconds in lessons:
                    key = str(lesson_id)
                    if key not in completed_keys:
                        continue
                    if int(new_durations.get(key, 0) or 0) > 0:
                        continue
                    if required_seconds <= 0:
                        continue
                    new_durations[key] = required_seconds
                    row_filled += 1

                if row_filled == 0:
                    continue

                new_total = sum(int(v or 0) for v in new_durations.values())
                old_total = int(row.get("total_duration_seconds") or 0)
                effective_total = max(old_total, new_total)

                cur.execute(
                    """
                    UPDATE learning_progress
                    SET lesson_durations_json = %s::jsonb,
                        total_duration_seconds = %s
                    WHERE user_id = %s AND course_id = %s
                    """,
                    (json.dumps(new_durations), effective_total, int(row["user_id"]), cid),
                )
                updated += 1
                filled_lessons += row_filled
            conn.commit()
        return {"scanned": scanned, "updated": updated, "filledLessons": filled_lessons}
    finally:
        put_conn(conn)


# ---------- 题库分类 / 题库（与课程、考试、知识库分表，树结构独立）----------

def _question_bank_folder_row_to_dict(row) -> dict:
    shared = row.get("shared_with_json")
    shared_ids: List[str] = []
    if isinstance(shared, list):
        shared_ids = [str(x) for x in shared if str(x).strip()]
    return {
        "id": str(row["id"]),
        "name": row["name"],
        "parentId": str(row["parent_id"]) if row.get("parent_id") is not None else None,
        "ownerId": str(row["owner_id"]),
        "sharedWithIds": shared_ids,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_question_bank_folders(owner_id: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if owner_id:
                cur.execute(
                    "SELECT * FROM question_bank_folders WHERE owner_id = %s ORDER BY id ASC",
                    (int(owner_id),),
                )
            else:
                cur.execute("SELECT * FROM question_bank_folders ORDER BY id ASC")
            rows = cur.fetchall()
        return [_question_bank_folder_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def get_question_bank_folder(folder_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM question_bank_folders WHERE id = %s", (folder_id,))
            row = cur.fetchone()
        return _question_bank_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def create_question_bank_folder(name: str, owner_id: int, parent_id: Optional[int] = None) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO question_bank_folders (name, parent_id, owner_id, shared_with_json, created_at)
                VALUES (%s, %s, %s, '[]'::jsonb, now())
                RETURNING id, name, parent_id, owner_id, shared_with_json, created_at
                """,
                (name.strip() or "未命名", parent_id, owner_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _question_bank_folder_row_to_dict(row)
    finally:
        put_conn(conn)


def delete_question_bank_folder(folder_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM question_bank_folders WHERE id = %s", (folder_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def update_question_bank_folder_shares(folder_id: int, shared_with_ids: List[int]) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "UPDATE question_bank_folders SET shared_with_json = %s::jsonb WHERE id = %s RETURNING *",
                (json.dumps(shared_with_ids or []), folder_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _question_bank_folder_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def count_question_banks_in_folder(folder_id: int) -> int:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM question_banks WHERE folder_id = %s", (folder_id,))
            return int(cur.fetchone()[0] or 0)
    finally:
        put_conn(conn)


def _question_bank_row_to_dict(row) -> dict:
    qt = row.get("question_types_json")
    if isinstance(qt, str):
        try:
            qt = json.loads(qt) if qt else {}
        except Exception:
            qt = {}
    return {
        "id": str(row["id"]),
        "folderId": str(row["folder_id"]) if row.get("folder_id") is not None else None,
        "ownerId": str(row["owner_id"]) if row.get("owner_id") is not None else None,
        "title": row["title"],
        "description": row.get("description") or "",
        "difficulty": row.get("difficulty") or "medium",
        "questionTypes": qt if isinstance(qt, dict) else {},
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
        "updatedAt": row["updated_at"].isoformat() if hasattr(row.get("updated_at"), "isoformat") and row.get("updated_at") else None,
    }


def _compute_bank_question_types(questions: list) -> dict:
    single = sum(1 for q in questions if (q.get("type") or "") == "single")
    multiple = sum(1 for q in questions if (q.get("type") or "") == "multiple")
    true_false = sum(1 for q in questions if (q.get("type") or "") == "true_false")
    return {"single": single, "multiple": multiple, "trueFalse": true_false}


def _question_bank_title_exists(folder_id: Optional[int], title: str, exclude_bank_id: Optional[int] = None) -> bool:
    t = (title or "").strip()
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            if exclude_bank_id is not None:
                cur.execute(
                    """
                    SELECT 1 FROM question_banks
                    WHERE (folder_id IS NOT DISTINCT FROM %s) AND TRIM(title) = %s AND id <> %s
                    LIMIT 1
                    """,
                    (folder_id, t, exclude_bank_id),
                )
            else:
                cur.execute(
                    """
                    SELECT 1 FROM question_banks
                    WHERE (folder_id IS NOT DISTINCT FROM %s) AND TRIM(title) = %s
                    LIMIT 1
                    """,
                    (folder_id, t),
                )
            return cur.fetchone() is not None
    finally:
        put_conn(conn)


def list_question_banks() -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM question_banks ORDER BY id DESC")
            rows = cur.fetchall()
        return [_question_bank_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def get_question_bank(bank_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM question_banks WHERE id = %s", (bank_id,))
            row = cur.fetchone()
        return _question_bank_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def _qb_question_row_to_dict(row) -> dict:
    opts = row.get("options_json")
    if isinstance(opts, str):
        try:
            opts = json.loads(opts) if opts else []
        except Exception:
            opts = []
    ans = row.get("correct_answer_json")
    if isinstance(ans, str):
        try:
            ans = json.loads(ans) if ans else None
        except Exception:
            ans = ans
    qtype = row.get("type") or "single"
    ans_norm = _normalize_correct_answer_api(qtype, ans)
    return {
        "id": str(row["id"]),
        "bankId": str(row["bank_id"]),
        "type": qtype,
        "content": row.get("content") or "",
        "options": opts if isinstance(opts, list) else [],
        "correctAnswer": ans_norm,
        "difficulty": row.get("difficulty") or "medium",
        "score": float(row["score"]) if row.get("score") is not None else None,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_question_bank_questions(bank_id: int) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM question_bank_questions WHERE bank_id = %s ORDER BY id ASC",
                (bank_id,),
            )
            rows = cur.fetchall()
        return [_qb_question_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def set_question_bank_questions_batch(bank_id: int, questions: list) -> None:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM question_bank_questions WHERE bank_id = %s", (bank_id,))
            for q in questions:
                cur.execute(
                    """
                    INSERT INTO question_bank_questions (bank_id, type, content, options_json, correct_answer_json, difficulty, score, created_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, now())
                    """,
                    (
                        bank_id,
                        (q.get("type") or "single")[:32],
                        q.get("content") or "",
                        json.dumps(q.get("options") or []),
                        json.dumps(q.get("correctAnswer") if q.get("correctAnswer") is not None else []),
                        (q.get("difficulty") or "medium")[:32],
                        float(q["score"]) if q.get("score") is not None else None,
                    ),
                )
            conn.commit()
    finally:
        put_conn(conn)


def create_question_bank(
    owner_id: int,
    folder_id: Optional[int],
    title: str,
    description: str,
    difficulty: str,
    questions: list,
) -> dict:
    if _question_bank_title_exists(folder_id, title):
        raise ValueError("duplicate_title")
    qt = _compute_bank_question_types(questions)
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO question_banks (folder_id, owner_id, title, description, difficulty, question_types_json, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, now(), now())
                RETURNING id
                """,
                (
                    folder_id,
                    owner_id,
                    (title or "").strip() or "未命名题库",
                    description or "",
                    (difficulty or "medium")[:32],
                    json.dumps(qt),
                ),
            )
            row = cur.fetchone()
            bank_id = int(row["id"])
            cur.execute("DELETE FROM question_bank_questions WHERE bank_id = %s", (bank_id,))
            for q in questions:
                cur.execute(
                    """
                    INSERT INTO question_bank_questions (bank_id, type, content, options_json, correct_answer_json, difficulty, score, created_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, now())
                    """,
                    (
                        bank_id,
                        (q.get("type") or "single")[:32],
                        q.get("content") or "",
                        json.dumps(q.get("options") or []),
                        json.dumps(q.get("correctAnswer") if q.get("correctAnswer") is not None else []),
                        (q.get("difficulty") or "medium")[:32],
                        float(q["score"]) if q.get("score") is not None else None,
                    ),
                )
            conn.commit()
    finally:
        put_conn(conn)
    out = get_question_bank(bank_id)
    assert out is not None
    return out


def update_question_bank(bank_id: int, data: dict, questions: Optional[list] = None) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            new_folder_id: Optional[Any] = None
            folder_touched = False
            if "folderId" in data:
                folder_touched = True
                raw = data.get("folderId")
                new_folder_id = int(raw) if raw not in (None, "") else None
            new_title = None
            if "title" in data:
                new_title = (data.get("title") or "").strip() or "未命名题库"
            cur.execute("SELECT folder_id, title FROM question_banks WHERE id = %s", (bank_id,))
            r0 = cur.fetchone()
            if not r0:
                return None
            if folder_touched or "title" in data:
                fid = new_folder_id if folder_touched else r0["folder_id"]
                tcheck = new_title if new_title is not None else (r0.get("title") or "")
                if _question_bank_title_exists(fid, tcheck, exclude_bank_id=bank_id):
                    raise ValueError("duplicate_title")
            set_parts: list[str] = []
            values: list = []
            if "folderId" in data:
                set_parts.append("folder_id = %s")
                values.append(new_folder_id)
            if "title" in data:
                set_parts.append("title = %s")
                values.append(new_title)
            if "description" in data:
                set_parts.append("description = %s")
                values.append(data.get("description") or "")
            if "difficulty" in data:
                set_parts.append("difficulty = %s")
                values.append((data.get("difficulty") or "medium")[:32])
            if questions is not None:
                qt = _compute_bank_question_types(questions)
                set_parts.append("question_types_json = %s")
                values.append(json.dumps(qt))
            set_parts.append("updated_at = now()")
            if set_parts:
                values.append(bank_id)
                cur.execute(
                    f"UPDATE question_banks SET {', '.join(set_parts)} WHERE id = %s RETURNING id",
                    values,
                )
                if not cur.fetchone():
                    conn.rollback()
                    return None
            if questions is not None:
                set_question_bank_questions_batch(bank_id, questions)
            conn.commit()
    finally:
        put_conn(conn)
    return get_question_bank(bank_id)


def delete_question_bank(bank_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM question_banks WHERE id = %s", (bank_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


# ---------- 考试 / 题目 / 考试结果 ----------
def _exam_row_to_dict(row) -> dict:
    qt = row.get("question_types_json")
    if isinstance(qt, str):
        try:
            qt = json.loads(qt) if qt else {}
        except Exception:
            qt = {}
    st = row.get("scores_per_type_json")
    if isinstance(st, str):
        try:
            st = json.loads(st) if st else {}
        except Exception:
            st = {}
    assigned = row.get("assigned_employees_json")
    if isinstance(assigned, str):
        try:
            assigned = json.loads(assigned) if assigned else []
        except Exception:
            assigned = []
    return {
        "id": str(row["id"]),
        "courseId": str(row["course_id"]),
        "lessonId": str(row["lesson_id"]) if row.get("lesson_id") is not None else None,
        "folderId": str(row["folder_id"]) if row.get("folder_id") is not None else None,
        "ownerId": str(row["owner_id"]) if row.get("owner_id") is not None else None,
        "title": row["title"],
        "description": row.get("description") or "",
        "difficulty": row.get("difficulty") or "medium",
        "questionTypes": qt if isinstance(qt, dict) else {},
        "scoresPerType": st if isinstance(st, dict) else {},
        "passScore": float(row["pass_score"]) if row.get("pass_score") is not None else 60,
        "duration": int(row["duration"]) if row.get("duration") is not None else 60,
        "tabSwitchCheckEnabled": bool(row.get("tab_switch_check_enabled", True)),
        "tabSwitchLimit": int(row.get("tab_switch_limit")) if row.get("tab_switch_limit") is not None else 3,
        "published": bool(row.get("published", False)),
        "publishedAt": row["published_at"].isoformat() if row.get("published_at") else None,
        "scheduledPublishAt": row["scheduled_publish_at"].isoformat() if row.get("scheduled_publish_at") else None,
        "assignedEmployees": assigned if isinstance(assigned, list) else [],
        "category": row.get("category") or "",
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_exams(course_id: int, scope: Optional[str] = None) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            sql = "SELECT * FROM exams WHERE course_id = %s"
            params: list[Any] = [course_id]
            if scope == "lesson":
                sql += " AND lesson_id IS NOT NULL"
            elif scope == "standalone":
                sql += " AND lesson_id IS NULL"
            sql += " ORDER BY id ASC"
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()
        return [_exam_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def list_exams_for_employee(user_id: int, scope: Optional[str] = "standalone") -> List[dict]:
    """员工可见考试：独立考试按考试分配过滤；课时考试按课程分配过滤。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            where = ["e.published = TRUE"]
            params: list[Any] = [str(user_id), str(user_id)]
            # 独立考试：仅看考试分配；课时考试：看课程分配
            access_sql = """
                (
                    (
                        e.lesson_id IS NULL
                        AND EXISTS (
                            SELECT 1
                            FROM jsonb_array_elements_text(COALESCE(e.assigned_employees_json, '[]'::jsonb)) AS ae(v)
                            WHERE ae.v = %s
                        )
                    )
                    OR
                    (
                        e.lesson_id IS NOT NULL
                        AND EXISTS (
                            SELECT 1
                            FROM jsonb_array_elements_text(COALESCE(c.assigned_employees_json, '[]'::jsonb)) AS ce(v)
                            WHERE ce.v = %s
                        )
                    )
                )
            """
            where.append(access_sql)
            if scope == "lesson":
                where.append("e.lesson_id IS NOT NULL")
            elif scope == "standalone":
                where.append("e.lesson_id IS NULL")
            sql = f"""
                SELECT
                    e.*,
                    c.title AS course_title,
                    c.description AS course_description
                FROM exams e
                LEFT JOIN courses c ON c.id = e.course_id
                WHERE {' AND '.join(where)}
                ORDER BY e.id ASC
            """
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()
        out: list[dict] = []
        for r in rows:
            item = _exam_row_to_dict(r)
            item["courseTitle"] = r.get("course_title") or ""
            item["courseDescription"] = r.get("course_description") or ""
            item["courseExpiresAt"] = None
            out.append(item)
        return out
    finally:
        put_conn(conn)


def get_exam(exam_id: int) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM exams WHERE id = %s", (exam_id,))
            row = cur.fetchone()
        return _exam_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def create_exam(data: dict) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            lesson_id = int(data["lessonId"]) if data.get("lessonId") else None
            # 课时考试与考试管理考试在数据层隔离：
            # - 课时考试（lesson_id 非空）不使用 exam folder/category
            # - 考试管理考试（lesson_id 为空）可使用 exam folder/category
            folder_id = None if lesson_id is not None else (int(data["folderId"]) if data.get("folderId") else None)
            category = "" if lesson_id is not None else (data.get("category") or "")[:128]
            cur.execute(
                """
                INSERT INTO exams (course_id, lesson_id, folder_id, owner_id, title, description, difficulty,
                    question_types_json, scores_per_type_json, pass_score, duration, tab_switch_check_enabled, tab_switch_limit, published, published_at, scheduled_publish_at,
                    assigned_employees_json, category, exam_kind, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING id, course_id, lesson_id, folder_id, owner_id, title, description, difficulty,
                    question_types_json, scores_per_type_json, pass_score, duration, tab_switch_check_enabled, tab_switch_limit, published, published_at, scheduled_publish_at,
                    assigned_employees_json, category, exam_kind, created_at
                """,
                (
                    int(data["courseId"]),
                    lesson_id,
                    folder_id,
                    int(data["ownerId"]) if data.get("ownerId") else None,
                    data.get("title") or "",
                    data.get("description") or "",
                    (data.get("difficulty") or "medium")[:32],
                    json.dumps(data.get("questionTypes") or {}),
                    json.dumps(data.get("scoresPerType") or {}),
                    float(data.get("passScore", 60)),
                    int(data.get("duration", 60)),
                    bool(data.get("tabSwitchCheckEnabled", True)),
                    max(0, int(data.get("tabSwitchLimit") if data.get("tabSwitchLimit") is not None else 3)),
                    bool(data.get("published", False)),
                    None,
                    data.get("scheduledPublishAt"),
                    json.dumps(data.get("assignedEmployees") or []),
                    category,
                    (data.get("examKind") or "exam")[:32],
                ),
            )
            row = cur.fetchone()
            conn.commit()
        return _exam_row_to_dict(row)
    finally:
        put_conn(conn)


def update_exam(exam_id: int, data: dict) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            updates = []
            values = []
            for key, col, conv in [
                ("lessonId", "lesson_id", lambda x: int(x) if x else None),
                ("folderId", "folder_id", lambda x: int(x) if x else None),
                ("ownerId", "owner_id", lambda x: int(x) if x else None),
                ("title", "title", lambda x: x),
                ("description", "description", lambda x: x),
                ("difficulty", "difficulty", lambda x: (x or "medium")[:32]),
                ("questionTypes", "question_types_json", lambda x: json.dumps(x) if x is not None else None),
                ("scoresPerType", "scores_per_type_json", lambda x: json.dumps(x) if x is not None else None),
                ("passScore", "pass_score", lambda x: float(x) if x is not None else None),
                ("duration", "duration", lambda x: int(x) if x is not None else None),
                ("tabSwitchCheckEnabled", "tab_switch_check_enabled", lambda x: bool(x) if x is not None else None),
                ("tabSwitchLimit", "tab_switch_limit", lambda x: max(0, int(x)) if x is not None else None),
                ("published", "published", lambda x: bool(x) if x is not None else None),
                ("publishedAt", "published_at", lambda x: x),
                ("scheduledPublishAt", "scheduled_publish_at", lambda x: x),
                ("assignedEmployees", "assigned_employees_json", lambda x: json.dumps(x) if x is not None else None),
                ("category", "category", lambda x: (x or "")[:128] if x is not None else None),
                ("examKind", "exam_kind", lambda x: (x or "exam")[:32] if x is not None else "exam"),
            ]:
                if key not in data:
                    continue
                updates.append(f"{col} = %s")
                values.append(conv(data[key]))
            if not updates:
                return get_exam(exam_id)
            values.append(exam_id)
            cur.execute(
                f"UPDATE exams SET {', '.join(updates)} WHERE id = %s RETURNING id, course_id, lesson_id, folder_id, owner_id, title, description, difficulty, question_types_json, scores_per_type_json, pass_score, duration, tab_switch_check_enabled, tab_switch_limit, published, published_at, scheduled_publish_at, assigned_employees_json, category, exam_kind, created_at",
                values,
            )
            row = cur.fetchone()
            conn.commit()
        return _exam_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def list_due_scheduled_courses() -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM courses
                WHERE published = FALSE
                  AND scheduled_publish_at IS NOT NULL
                  AND scheduled_publish_at <= now()
                ORDER BY scheduled_publish_at ASC
                """
            )
            rows = cur.fetchall()
        out: List[dict] = []
        for r in rows:
            out.append(_course_row_to_dict(r, list_lessons(r["id"])))
        return out
    finally:
        put_conn(conn)


def mark_course_published_now(course_id: int, assigned_employees: list) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE courses
                SET published = TRUE,
                    published_at = now(),
                    scheduled_publish_at = NULL,
                    assigned_employees_json = %s,
                    updated_at = now()
                WHERE id = %s
                RETURNING *
                """,
                (json.dumps(assigned_employees or []), course_id),
            )
            row = cur.fetchone()
            conn.commit()
        return _course_row_to_dict(row, list_lessons(row["id"])) if row else None
    finally:
        put_conn(conn)


def list_due_scheduled_exams() -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM exams
                WHERE published = FALSE
                  AND scheduled_publish_at IS NOT NULL
                  AND scheduled_publish_at <= now()
                ORDER BY scheduled_publish_at ASC
                """
            )
            rows = cur.fetchall()
        return [_exam_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def mark_exam_published_now(exam_id: int) -> Optional[dict]:
    return update_exam(exam_id, {"published": True, "publishedAt": None, "scheduledPublishAt": None})


def delete_exam(exam_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM exams WHERE id = %s", (exam_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def _normalize_correct_answer_api(qtype: str, ans: Any) -> Any:
    """单选/判断统一为单字母字符串；多选为字母数组。兼容 DB 中存成 [\"A\"] 的情况。"""
    t = (qtype or "single").strip() or "single"
    if t == "multiple":
        if isinstance(ans, list):
            out: List[str] = []
            for x in ans:
                s = str(x).strip().upper()
                if s:
                    out.append(s[0])
            return out
        if isinstance(ans, str) and ans.strip():
            parts = [p.strip().upper() for p in ans.replace("，", ",").split(",") if p.strip()]
            return [p[0] for p in parts if p]
        return []
    if isinstance(ans, list):
        if not ans:
            return ""
        s0 = str(ans[0]).strip().upper()
        return s0[0] if s0 else ""
    if ans is None:
        return ""
    s = str(ans).strip().upper()
    return s[0] if s else ""


def _question_row_to_dict(row) -> dict:
    opts = row.get("options_json")
    if isinstance(opts, str):
        try:
            opts = json.loads(opts) if opts else []
        except Exception:
            opts = []
    ans = row.get("correct_answer_json")
    if isinstance(ans, str):
        try:
            ans = json.loads(ans) if ans else None
        except Exception:
            ans = ans
    qtype = row.get("type") or "single"
    ans_norm = _normalize_correct_answer_api(qtype, ans)
    return {
        "id": str(row["id"]),
        "examId": str(row["exam_id"]),
        "sourceBankId": str(row["source_bank_id"]) if row.get("source_bank_id") is not None else None,
        "sourceBankQuestionId": str(row["source_bank_question_id"]) if row.get("source_bank_question_id") is not None else None,
        "type": qtype,
        "content": row.get("content") or "",
        "options": opts if isinstance(opts, list) else [],
        "correctAnswer": ans_norm,
        "difficulty": row.get("difficulty") or "medium",
        "score": float(row["score"]) if row.get("score") is not None else None,
        "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
    }


def list_questions(exam_id: int) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM questions WHERE exam_id = %s ORDER BY id ASC", (exam_id,))
            rows = cur.fetchall()
        return [_question_row_to_dict(r) for r in rows]
    finally:
        put_conn(conn)


def create_question(data: dict) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO questions (exam_id, type, content, options_json, correct_answer_json, difficulty, score, source_bank_id, source_bank_question_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING id, exam_id, type, content, options_json, correct_answer_json, difficulty, score, source_bank_id, source_bank_question_id, created_at
                """,
                (
                    int(data["examId"]),
                    (data.get("type") or "single")[:32],
                    data.get("content") or "",
                    json.dumps(data.get("options") or []),
                    json.dumps(data.get("correctAnswer") if data.get("correctAnswer") is not None else []),
                    (data.get("difficulty") or "medium")[:32],
                    float(data["score"]) if data.get("score") is not None else None,
                    int(data["sourceBankId"]) if data.get("sourceBankId") not in (None, "") else None,
                    int(data["sourceBankQuestionId"]) if data.get("sourceBankQuestionId") not in (None, "") else None,
                ),
            )
            row = cur.fetchone()
            conn.commit()
        return _question_row_to_dict(row)
    finally:
        put_conn(conn)


def update_question(question_id: int, data: dict) -> Optional[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            updates = []
            values = []
            if "type" in data:
                updates.append("type = %s")
                values.append((data["type"] or "single")[:32])
            if "content" in data:
                updates.append("content = %s")
                values.append(data["content"])
            if "options" in data:
                updates.append("options_json = %s")
                values.append(json.dumps(data["options"]))
            if "correctAnswer" in data:
                updates.append("correct_answer_json = %s")
                values.append(json.dumps(data["correctAnswer"]))
            if "difficulty" in data:
                updates.append("difficulty = %s")
                values.append((data["difficulty"] or "medium")[:32])
            if "score" in data:
                updates.append("score = %s")
                values.append(float(data["score"]) if data.get("score") is not None else None)
            if "sourceBankId" in data:
                updates.append("source_bank_id = %s")
                values.append(int(data["sourceBankId"]) if data.get("sourceBankId") not in (None, "") else None)
            if "sourceBankQuestionId" in data:
                updates.append("source_bank_question_id = %s")
                values.append(int(data["sourceBankQuestionId"]) if data.get("sourceBankQuestionId") not in (None, "") else None)
            if not updates:
                cur.execute("SELECT * FROM questions WHERE id = %s", (question_id,))
                row = cur.fetchone()
                return _question_row_to_dict(row) if row else None
            values.append(question_id)
            cur.execute(
                f"UPDATE questions SET {', '.join(updates)} WHERE id = %s RETURNING id, exam_id, type, content, options_json, correct_answer_json, difficulty, score, source_bank_id, source_bank_question_id, created_at",
                values,
            )
            row = cur.fetchone()
            conn.commit()
        return _question_row_to_dict(row) if row else None
    finally:
        put_conn(conn)


def delete_question(question_id: int) -> bool:
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM questions WHERE id = %s", (question_id,))
            conn.commit()
            return cur.rowcount > 0
    finally:
        put_conn(conn)


def set_questions_batch(exam_id: int, questions: list) -> None:
    """替换某考试下全部题目（用于批量保存）。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM questions WHERE exam_id = %s", (exam_id,))
            for q in questions:
                cur.execute(
                    """
                    INSERT INTO questions (exam_id, type, content, options_json, correct_answer_json, difficulty, score, source_bank_id, source_bank_question_id, created_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                    """,
                    (
                        exam_id,
                        (q.get("type") or "single")[:32],
                        q.get("content") or "",
                        json.dumps(q.get("options") or []),
                        json.dumps(q.get("correctAnswer") if q.get("correctAnswer") is not None else []),
                        (q.get("difficulty") or "medium")[:32],
                        float(q["score"]) if q.get("score") is not None else None,
                        int(q["sourceBankId"]) if q.get("sourceBankId") not in (None, "") else None,
                        int(q["sourceBankQuestionId"]) if q.get("sourceBankQuestionId") not in (None, "") else None,
                    ),
                )
            conn.commit()
    finally:
        put_conn(conn)


def get_exam_result(exam_id: int, user_id: int) -> Optional[dict]:
    """返回该用户本场考试的最近一次作答（兼容旧接口 GET /api/exams/:id/result）。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, exam_id, user_id, score, total_score, answers_json, completed_at, passed
                FROM exam_results
                WHERE exam_id = %s AND user_id = %s
                ORDER BY completed_at DESC, id DESC
                LIMIT 1
                """,
                (exam_id, user_id),
            )
            row = cur.fetchone()
        if not row:
            return None
        ans = row.get("answers_json")
        if isinstance(ans, str):
            try:
                ans = json.loads(ans) if ans else {}
            except Exception:
                ans = {}
        return {
            "id": str(row["id"]),
            "examId": str(row["exam_id"]),
            "userId": str(row["user_id"]),
            "score": float(row["score"]),
            "totalScore": float(row["total_score"]),
            "answers": ans if isinstance(ans, dict) else {},
            "completedAt": row["completed_at"].isoformat() if row.get("completed_at") else None,
            "passed": bool(row["passed"]),
        }
    finally:
        put_conn(conn)


def list_exam_results_by_user(user_id: int) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT id, exam_id, user_id, score, total_score, answers_json, completed_at, passed FROM exam_results WHERE user_id = %s ORDER BY completed_at DESC",
                (user_id,),
            )
            rows = cur.fetchall()
        out = []
        for row in rows:
            ans = row.get("answers_json")
            if isinstance(ans, str):
                try:
                    ans = json.loads(ans) if ans else {}
                except Exception:
                    ans = {}
            out.append({
                "id": str(row["id"]),
                "examId": str(row["exam_id"]),
                "userId": str(row["user_id"]),
                "score": float(row["score"]),
                "totalScore": float(row["total_score"]),
                "answers": ans if isinstance(ans, dict) else {},
                "completedAt": row["completed_at"].isoformat() if row.get("completed_at") else None,
                "passed": bool(row["passed"]),
            })
        return out
    finally:
        put_conn(conn)


def list_exam_results_by_exam(exam_id: int) -> List[dict]:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT id, exam_id, user_id, score, total_score, answers_json, completed_at, passed FROM exam_results WHERE exam_id = %s ORDER BY completed_at DESC",
                (exam_id,),
            )
            rows = cur.fetchall()
        out = []
        for row in rows:
            ans = row.get("answers_json")
            if isinstance(ans, str):
                try:
                    ans = json.loads(ans) if ans else {}
                except Exception:
                    ans = {}
            out.append({
                "id": str(row["id"]),
                "examId": str(row["exam_id"]),
                "userId": str(row["user_id"]),
                "score": float(row["score"]),
                "totalScore": float(row["total_score"]),
                "answers": ans if isinstance(ans, dict) else {},
                "completedAt": row["completed_at"].isoformat() if row.get("completed_at") else None,
                "passed": bool(row["passed"]),
            })
        return out
    finally:
        put_conn(conn)


def upsert_exam_result(exam_id: int, user_id: int, score: float, total_score: float, answers: dict, passed: bool) -> dict:
    """每次交卷插入一条新记录，保留完整考试历史（不再按 user+exam 覆盖）。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO exam_results (exam_id, user_id, score, total_score, answers_json, completed_at, passed)
                VALUES (%s, %s, %s, %s, %s, now(), %s)
                RETURNING id, exam_id, user_id, score, total_score, answers_json, completed_at, passed
                """,
                (exam_id, user_id, score, total_score, json.dumps(answers), passed),
            )
            row = cur.fetchone()
            conn.commit()
        ans = row.get("answers_json")
        if isinstance(ans, str):
            try:
                ans = json.loads(ans) if ans else {}
            except Exception:
                ans = {}
        return {
            "id": str(row["id"]),
            "examId": str(row["exam_id"]),
            "userId": str(row["user_id"]),
            "score": float(row["score"]),
            "totalScore": float(row["total_score"]),
            "answers": ans if isinstance(ans, dict) else {},
            "completedAt": row["completed_at"].isoformat() if row.get("completed_at") else None,
            "passed": bool(row["passed"]),
        }
    finally:
        put_conn(conn)


# ---------- 课程评论（点赞/点踩）----------
def list_course_comments(course_id: int, current_user_id: Optional[int] = None) -> List[dict]:
    """列表：含点赞/点踩数及当前用户的反应。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT c.id, c.course_id, c.user_id, c.content, c.created_at,
                       u.name AS user_name
                FROM course_comments c
                JOIN users u ON u.id = c.user_id
                WHERE c.course_id = %s
                ORDER BY c.created_at DESC
                """,
                (course_id,),
            )
            rows = cur.fetchall()
            if not rows:
                return []
            comment_ids = [r["id"] for r in rows]
            cur.execute(
                """
                SELECT comment_id, user_id, reaction
                FROM course_comment_reactions
                WHERE comment_id = ANY(%s)
                """,
                (comment_ids,),
            )
            reactions = cur.fetchall()
        like_counts: dict = {}
        dislike_counts: dict = {}
        my_reactions: dict = {}
        for r in reactions:
            cid = r["comment_id"]
            like_counts[cid] = like_counts.get(cid, 0) + (1 if r["reaction"] == "like" else 0)
            dislike_counts[cid] = dislike_counts.get(cid, 0) + (1 if r["reaction"] == "dislike" else 0)
            if current_user_id and r["user_id"] == current_user_id:
                my_reactions[cid] = r["reaction"]
        out = []
        for r in rows:
            cid = r["id"]
            out.append({
                "id": str(cid),
                "courseId": str(r["course_id"]),
                "userId": str(r["user_id"]),
                "userName": r.get("user_name") or "",
                "content": r["content"],
                "createdAt": r["created_at"].isoformat() if hasattr(r["created_at"], "isoformat") else str(r["created_at"]),
                "likeCount": like_counts.get(cid, 0),
                "dislikeCount": dislike_counts.get(cid, 0),
                "myReaction": my_reactions.get(cid),
            })
        return out
    finally:
        put_conn(conn)


def create_course_comment(course_id: int, user_id: int, content: str) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO course_comments (course_id, user_id, content, created_at)
                VALUES (%s, %s, %s, now())
                RETURNING id, course_id, user_id, content, created_at
                """,
                (course_id, user_id, (content or "").strip()[:2000]),
            )
            row = cur.fetchone()
            conn.commit()
        return {
            "id": str(row["id"]),
            "courseId": str(row["course_id"]),
            "userId": str(row["user_id"]),
            "content": row["content"],
            "createdAt": row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else str(row["created_at"]),
            "likeCount": 0,
            "dislikeCount": 0,
            "myReaction": None,
        }
    finally:
        put_conn(conn)


def set_comment_reaction(comment_id: int, user_id: int, reaction: Optional[str]) -> dict:
    """reaction 为 'like'|'dislike'|None（取消）。返回该评论更新后的 likeCount/dislikeCount/myReaction。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if reaction in ("like", "dislike"):
                cur.execute(
                    """
                    INSERT INTO course_comment_reactions (comment_id, user_id, reaction, created_at)
                    VALUES (%s, %s, %s, now())
                    ON CONFLICT (comment_id, user_id) DO UPDATE SET reaction = EXCLUDED.reaction
                    """,
                    (comment_id, user_id, reaction),
                )
            else:
                cur.execute(
                    "DELETE FROM course_comment_reactions WHERE comment_id = %s AND user_id = %s",
                    (comment_id, user_id),
                )
            cur.execute("SELECT course_id FROM course_comments WHERE id = %s", (comment_id,))
            row = cur.fetchone()
            conn.commit()
        if not row:
            raise ValueError("comment not found")
        course_id = row["course_id"]
        updated = list_course_comments(course_id, current_user_id=user_id)
        for c in updated:
            if c["id"] == str(comment_id):
                return c
        return {"likeCount": 0, "dislikeCount": 0, "myReaction": reaction if reaction in ("like", "dislike") else None}
    finally:
        put_conn(conn)


# ---------- 课时点赞/点踩（与评论无关）----------
def get_lesson_reaction_summary(lesson_id: int, current_user_id: Optional[int] = None) -> dict:
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT user_id, reaction FROM lesson_reactions WHERE lesson_id = %s",
                (lesson_id,),
            )
            rows = cur.fetchall()
        like_count = sum(1 for r in rows if r["reaction"] == "like")
        dislike_count = sum(1 for r in rows if r["reaction"] == "dislike")
        my_reaction = None
        if current_user_id:
            for r in rows:
                if r["user_id"] == current_user_id:
                    my_reaction = r["reaction"]
                    break
        return {"likeCount": like_count, "dislikeCount": dislike_count, "myReaction": my_reaction}
    finally:
        put_conn(conn)


def set_lesson_reaction(lesson_id: int, user_id: int, reaction: Optional[str]) -> dict:
    """reaction 为 'like'|'dislike'|None（取消）。返回该课时更新后的 likeCount/dislikeCount/myReaction。"""
    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            if reaction in ("like", "dislike"):
                cur.execute(
                    """
                    INSERT INTO lesson_reactions (lesson_id, user_id, reaction, created_at)
                    VALUES (%s, %s, %s, now())
                    ON CONFLICT (lesson_id, user_id) DO UPDATE SET reaction = EXCLUDED.reaction
                    """,
                    (lesson_id, user_id, reaction),
                )
            else:
                cur.execute(
                    "DELETE FROM lesson_reactions WHERE lesson_id = %s AND user_id = %s",
                    (lesson_id, user_id),
                )
            conn.commit()
        return get_lesson_reaction_summary(lesson_id, current_user_id=user_id)
    finally:
        put_conn(conn)


def list_lesson_reactions_by_course(course_id: int) -> List[dict]:
    """按课程汇总各课时的点赞/点踩数，供管理员查看与导出。"""
    conn = get_conn()
    try:
        lessons = list_lessons(course_id)
        out = []
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            for les in lessons:
                try:
                    lid = int(les["id"])
                except (TypeError, ValueError):
                    continue
                cur.execute(
                    "SELECT user_id, reaction FROM lesson_reactions WHERE lesson_id = %s",
                    (lid,),
                )
                rows = cur.fetchall()
                like_count = sum(1 for r in rows if r["reaction"] == "like")
                dislike_count = sum(1 for r in rows if r["reaction"] == "dislike")
                out.append({
                    "lessonId": str(les["id"]),
                    "lessonTitle": les.get("title") or "",
                    "likeCount": like_count,
                    "dislikeCount": dislike_count,
                })
        return out
    finally:
        put_conn(conn)


def reset_all_business_data() -> None:
    """清空与课程/课时/考试/题目/考试结果/学习进度/分类相关的业务数据（不删除用户与系统配置）。"""
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            # 注意外键约束顺序：先删 exam_results / questions / exams / learning_progress，再删 lessons / courses / folders
            cur.execute("DELETE FROM exam_results")
            cur.execute("DELETE FROM questions")
            cur.execute("DELETE FROM exams")
            cur.execute("DELETE FROM learning_progress")
            cur.execute("DELETE FROM lesson_reactions")
            cur.execute("DELETE FROM course_comment_reactions")
            cur.execute("DELETE FROM course_comments")
            cur.execute("DELETE FROM knowledge_assets")
            cur.execute("DELETE FROM knowledge_folders")
            cur.execute("DELETE FROM lessons")
            cur.execute("DELETE FROM courses")
            cur.execute("DELETE FROM exam_folders")
            cur.execute("DELETE FROM course_folders")
            conn.commit()
    finally:
        put_conn(conn)
