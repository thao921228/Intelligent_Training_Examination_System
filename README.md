# 企业培训考试系统（Antigravity）

基于 React + TypeScript + FastAPI + PostgreSQL 的企业培训与考试系统，支持课程管理、课时学习、考试、评论与课时评价、学习进度等完整流程。

---

## 技术栈

| 层级   | 技术 |
|--------|------|
| 前端   | React 18、TypeScript、Vite、Tailwind CSS、shadcn/ui、React Router、Zustand |
| 后端   | Python 3、FastAPI、PostgreSQL、JWT 认证 |
| 存储   | PostgreSQL（用户、课程、课时、分类、考试、题目、评论、课时点赞/点踩、学习进度等） |

- **前端开发**：`http://localhost:3000`（Vite 将 `/api`、`/uploads` 代理到后端）
- **后端 API**：`http://localhost:4000`（默认）

---

## 功能概览

### 角色与权限

- **主管理员（admin）**：用户与系统配置、全部课程/考试/分类、评论与课时评价查看与导出
- **子管理员（sub_admin）**：自己创建的课程与分类、分配给自己或自己为 owner 的课程管理、评论与课时评价（仅自己课程）
- **员工（employee）**：被分配课程的学习、考试、发布评论、对评论与课时点赞/点踩

> 说明：管理员与子管理员均可查看全部分类树（课程/考试/知识库），但**子管理员仅可操作自己创建的分类与内容**（其余为只读/不可删除）。

### 课程管理（管理员）

- **课程分类**：树形分类（course_folders），支持新建/删除；管理员与子管理员均可查看全部分类，删除仅限本人创建或主管理员
- **课程**：创建、编辑、删除、按分类归档；支持本地文件与 S3 外链
- **课时**：每个课程下多课时，支持标题、时长、课件文件（PDF/PPT/Word 等）
- **发布**：发布时后端统一完成课件转换（PPT/Word→PDF），转换成功后课程才对员工可见，员工学习时无需再等转换
- **查看评论与课时评价**：课程卡片右上角「⋯」→「查看评论」，弹窗内可查看课程评论、各课时点赞/点踩汇总，并支持「导出评论」「导出课时评价」为 JSON

### 考试管理（管理员）

- **考试分类**：树形分类（exam_folders），与课程分类独立
- **考试**：关联课程与可选课时，设置题型、分值、及格分、时长、切屏检测等
- **题目**：手动创建或使用 AI 智能出题（需配置 LLM API）
- **发布**：将考试分配给员工

### 知识库管理（管理员）

- **知识库分类**：树形分类（knowledge_folders），根目录支持「批量删除」与（子管理员）「只查看可操作分类」
- **素材管理**：上传/下载/删除素材，支持在课程与考试中复用
- **权限**：主管理员可操作全部；子管理员仅可操作自己上传/创建的分类与素材

### 员工端

- **课程学习**：按课程→课时学习，课件在线预览；学习计时、切屏检测（可配置）；暂停后不计切屏
- **课时评价**：对当前课时点赞/点踩（与评论无关）
- **课程评论**：发布评论、查看他人评论、对评论点赞/点踩；提示「发布后其他用户可看到，并且可以点赞和点踩」
- **考试**：参加已分配考试、查看成绩与历史

### 数据与存储

- **用户与认证**：PostgreSQL `users` 表，JWT 登录
- **课程与课时**：`courses`、`lessons`、`course_folders`，文件可存本地或 S3
- **考试与题目**：`exams`、`questions`、`exam_folders`、`exam_results`
- **评论与反应**：`course_comments`、`course_comment_reactions`（评论点赞/点踩）、`lesson_reactions`（课时点赞/点踩）
- **学习进度**：`learning_progress`（按用户+课程）

---

## 快速开始

### 1. 环境要求

- Node.js 18+
- Python 3.9+
- PostgreSQL 12+

### 2. 数据库

```bash
# 创建数据库
createdb training_exam

# 执行建表（在项目根目录）
psql -U your_user -d training_exam -f server/sql/schema.sql
```

数据库名需与 `.env` 中 `DB_NAME` 或 `DATABASE_URL` 一致（默认 `training_exam`）。

### 3. 配置

```bash
cp .env.example .env
```

编辑 `.env`，至少配置：

- `DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER`、`DB_PASSWORD`（或直接写 `DATABASE_URL`）
- 可选：`JWT_SECRET`、`CORS_ORIGINS`、`LLM_API_KEY`（AI 出题）、S3 相关（对象存储）

### 4. 后端

```bash
python3 -m venv .venv
.venv/bin/pip install -r server/requirements.txt
.venv/bin/python server/app.py
```

或使用脚本（自动创建 venv 并安装依赖）：

```bash
chmod +x scripts/start-server.sh
./scripts/start-server.sh
```

后端默认：`http://0.0.0.0:4000`。首次无用户时会自动创建默认管理员：`admin@company.com` / `admin123`。

### 5. 前端

```bash
npm install
npm run dev
```

前端：`http://localhost:3000`，API 请求通过 Vite 代理到 4000。

### 6. 生产构建

```bash
npm run build
```

静态产物在 `dist/`，需配合后端或 Nginx 等提供 API 与静态资源。

---

## Docker 单镜像部署（推荐）

前后端打在一个镜像里，一个容器同时提供页面、API、上传文件；**PostgreSQL 使用外部已有实例**，不随镜像启动。

### 1. 配置数据库连接

在项目根目录创建或编辑 `.env`，填写**外部 PostgreSQL** 信息：

```bash
DB_HOST=你的数据库主机
DB_PORT=5432
DB_NAME=training_exam
DB_USER=你的用户
DB_PASSWORD=你的密码
```

其他可选：`JWT_SECRET`、`CORS_ORIGINS`、`LLM_API_KEY` 等（见 `.env.example`）。

### 2. 构建并启动

```bash
docker compose up -d --build
```

访问：`http://<服务器IP>:4000/`。

### 3. 数据持久化（容器重启不丢）

`docker-compose.yml` 已挂载两个卷：

- `uploads_data` → 上传文件（课件、知识库等）
- `file_cache_data` → 课程文件缓冲（S3 模式下的本地缓存）

重启或重建容器后，这些数据仍保留。

### 4. 页面上修改系统配置后如何生效？

**系统配置保存在数据库中**。在管理端「系统配置」里修改后，**重启容器**即可让新配置生效（新进程会从数据库重新读取配置）：

```bash
docker compose restart app
```

### 5. 宿主机目录挂载（代码与数据都在宿主机、便于修改与迁移）

若希望**所有文件与代码都放在宿主机一个目录下**，挂载进容器，便于在宿主机直接改代码、整目录备份/迁移，可：

1. 准备宿主机目录：`./scripts/prepare-host-dir.sh /data/antigravity`（编辑该目录下的 `.env`）
2. 构建镜像：`docker build -t antigravity:latest .`
3. 启动：`docker run -d --name antigravity --restart unless-stopped -p 4000:4000 -v /data/antigravity:/app antigravity:latest`

详细说明、容器内路径、迁移与“改系统配置后重启”的步骤见 **[docs/DOCKER_HOST_MOUNT.md](docs/DOCKER_HOST_MOUNT.md)**。

---

## 前后端分离部署（两台服务器、无域名）

该项目支持前后端分离：前端静态资源部署在服务器 A，后端 API 部署在服务器 B，通过 **IP:端口**互通。

### 前提

- 浏览器能访问：前端服务器（A）
- 浏览器能访问：后端服务器（B）的 API 端口（默认 4000）
- 前端服务器能访问：后端服务器（用于 API 调用）

### 前端（服务器 A）

1. 构建前端：

```bash
npm install
npm run build
```

2. 配置前端环境变量（构建时注入）：

- `VITE_API_URL=http://<后端IP>:4000`

> `VITE_API_URL` 用于告诉前端把 `/api/*` 请求发往哪个后端。未设置时默认为同域（适合单机/Nginx 反代），两台服务器场景建议显式配置。

3. 用任意静态文件服务器/Nginx 托管 `dist/`（确保 SPA 回退到 `index.html`）。

### 后端（服务器 B）

1. 启动后端（见上方“后端”章节）。
2. 在 `.env` 或“系统配置”中设置：

- `HOST=0.0.0.0`
- `PORT=4000`
- `CORS_ORIGINS=http://<前端IP>:<前端端口>`（例如 `http://10.0.0.10` 或 `http://10.0.0.10:8080`）

> 后端会同时提供：
> - API：`/api/*`
> - 上传文件静态访问：`/uploads/*`

### 文件上传与 AI 出题（重要）

- 前端在 AI 出题时仅向后端传递：**难度等级、各题型数量、自定义要求（可选）、上传文件内容（可选）**。
- 若后端存储方式为 **S3/外链**：后端会通过 `fileUrls` **先下载文件并提取文本**，再把文本拼入大模型 prompt，确保“按文档内容出题”。

---

## 项目结构（简要）

```
├── server/                 # 后端
│   ├── app.py              # FastAPI 入口、路由、中间件
│   ├── config.py           # 从 .env 读取配置
│   ├── db.py                # PostgreSQL 访问（用户、课程、课时、考试、评论、课时反应、进度等）
│   ├── llm.py               # AI 出题（大模型调用）
│   ├── sql/schema.sql       # 建表脚本
│   └── requirements.txt
├── src/
│   ├── pages/               # 页面
│   │   ├── Admin/           # 课程管理、考试管理、用户管理等
│   │   ├── Employee/        # 学习、考试、评论与课时评价
│   │   └── Auth/            # 登录、注册
│   ├── components/         # 布局、UI、业务组件
│   ├── services/            # API 与数据（authApi、courseApi、dataService 等）
│   ├── store/               # 状态（如 authStore）
│   └── types/
├── scripts/
│   └── start-server.sh     # 启动后端
├── .env.example
├── vite.config.ts
└── package.json
```

更细的目录与文件说明见 `docs/PROJECT_STRUCTURE.md`。

---

## 主要 API 概览

| 用途           | 示例 |
|----------------|------|
| 认证           | `POST /api/auth/login`、`GET /api/auth/me` |
| 课程与分类     | `GET/POST /api/courses`、`GET/POST/DELETE /api/course-folders` |
| 课时与文件     | `GET/POST /api/courses/{id}/lessons`、`GET /api/lesson/{id}/file/{idx}/preview` |
| 发布           | `POST /api/courses/{id}/publish`（含课件转换） |
| 评论           | `GET/POST /api/courses/{id}/comments`、`POST .../comments/{cid}/reaction`、`GET .../comments/export` |
| 课时评价       | `GET/POST /api/lessons/{id}/reaction`、`GET /api/courses/{id}/lesson-reactions`、`GET .../lesson-reactions/export` |
| 学习进度       | `GET/POST /api/learning-progress/{course_id}` |
| 考试与题目     | `GET/POST /api/courses/{id}/exams`、题目与考试结果等 |

---

## 文档

- `docs/PROJECT_STRUCTURE.md`：项目目录与文件说明
- `docs/USER_GUIDE.md`：面向非技术人员的功能介绍与使用说明
- `docs/backend-migration-analysis.md`：早期后端迁移分析（当前核心业务已迁入 PostgreSQL）
- `.env.example`：环境变量模板与说明

---

## 许可证

MIT。详见 [LICENSE](LICENSE)。
