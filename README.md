# Intelligent Training Examination System

[中文说明](#中文) · English

Enterprise training and examination platform: course management, lesson learning, exams, AI question generation, comments, and progress tracking.

**Stack:** React 18 · TypeScript · Vite · FastAPI · PostgreSQL

**Repository:** https://github.com/thao921228/Intelligent_Training_Examination_System

---

## Screenshots

### Course & lesson management (Admin)

Tree-structured course folders, per-lesson uploads (PDF / Word / PPT / video), optional tab-switch detection during study, and attendance tools.

![Course and lesson management](docs/screenshots/course-lesson-management.png)

### AI exam generation (Admin)

Configure difficulty, question counts, and custom prompts; generate single-choice, multiple-choice, and true/false questions via an OpenAI-compatible LLM API. Also supports manual editing, bulk upload, and question-bank import.

![AI exam generation](docs/screenshots/ai-exam-generation.png)

### Employee learning portal

Video and document preview, learning time tracking, gated lesson exams, and course comments.

![Employee learning portal](docs/screenshots/employee-learning.png)

---

## Features

- **Roles:** admin, sub-admin, employee with JWT authentication
- **Courses:** folders, lessons, file upload (local or Alibaba Cloud OSS), publish with PPT/Word→PDF conversion
- **Exams:** manual or AI-generated questions, assignments, anti-cheat (tab switch detection)
- **Knowledge base:** categorized assets reusable in courses and exams
- **Employee portal:** learning, exams, course comments, lesson feedback

---

## Quick start

### Prerequisites

- Node.js 18+
- Python 3.9+
- PostgreSQL 12+

### 1. Database

```bash
createdb training_exam
psql -U your_user -d training_exam -f server/sql/schema.sql
```

### 2. Configuration

```bash
cp .env.example .env
# Edit DB_*, JWT_SECRET, optional LLM_API_KEY
```

### 3. Backend

```bash
python3 -m venv .venv
.venv/bin/pip install -r server/requirements.txt
.venv/bin/python server/app.py
```

Default API: `http://localhost:4000`. On first run with an empty database, a default admin is created: `admin@company.com` / `admin123` — **change this in production**.

### 4. Frontend

```bash
npm install
npm run dev
```

Open `http://localhost:3000` (Vite proxies `/api` to the backend).

### 5. Production build

```bash
npm run build
# Serve dist/ with the backend or a reverse proxy
```

---

## Docker

```bash
cp .env.example .env
# Set DB_HOST, DB_USER, DB_PASSWORD, etc.
docker compose up -d --build
```

Visit `http://<host>:4000/`. Uploads and file cache are persisted via Docker volumes (see `docker-compose.yml`).

Optional host mount for editable deployments:

```bash
./scripts/prepare-host-dir.sh /data/trainexam
export HOST_DATA_DIR=/data/trainexam
docker compose up -d
```

---

## Sample users

`server/data/users_seed.csv` contains fictional demo rows (`@example.com`). Import after setup:

```bash
.venv/bin/python scripts/import_users_seed.py
```

---

## Documentation

| Document | Description |
|----------|-------------|
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | End-user guide (admin & employee) |
| [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) | Repository layout |
| [docs/file-storage-design.md](docs/file-storage-design.md) | OSS and local cache design |
| [.env.example](.env.example) | Environment variables |
| [SECURITY.md](SECURITY.md) | Security and deployment checklist |

---

## License

MIT — see [LICENSE](LICENSE).

---

## 中文

### 智能培训考试系统

面向企业的培训与考试一体化系统，支持课程/课时、考试与题库、AI 出题、评论与学习进度等。

### 界面预览

| 管理端 · 课时管理 | 管理端 · AI 出题 | 员工端 · 课程学习 |
|:---:|:---:|:---:|
| ![课时管理](docs/screenshots/course-lesson-management.png) | ![AI出题](docs/screenshots/ai-exam-generation.png) | ![课程学习](docs/screenshots/employee-learning.png) |

### 快速开始

1. 创建数据库并执行 `server/sql/schema.sql`
2. `cp .env.example .env` 并填写数据库与可选的大模型 Key
3. 后端：`pip install -r server/requirements.txt` 后运行 `python server/app.py`
4. 前端：`npm install && npm run dev`
5. 生产环境务必修改默认管理员密码与 `JWT_SECRET`（见 [SECURITY.md](SECURITY.md)）

### 示例数据

仓库内 `server/data/users_seed.csv` 仅为虚构示例（`@example.com`），请勿用于真实业务。
