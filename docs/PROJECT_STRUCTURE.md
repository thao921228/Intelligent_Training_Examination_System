# 项目目录与文件说明

本文档描述清理后项目的目录结构及每个部分的作用。未列入的 `node_modules/`、`.venv/`、`dist/` 为依赖或构建产物，不参与业务逻辑。

---

## 根目录

| 文件/目录 | 说明 |
|-----------|------|
| **package.json** | 前端依赖与脚本：`npm run dev`（Vite 开发）、`npm run build`、`npm run server`（后端需先有 .venv）等。 |
| **package-lock.json** | 锁定前端 npm 依赖版本。 |
| **vite.config.ts** | Vite 配置：路径别名 `@/` → `src/`；开发端口与代理目标从 `.env` 的 `VITE_DEV_SERVER_PORT`、`VITE_API_PROXY_TARGET` 读取（默认 3000、4000）。 |
| **tsconfig.json** | 前端 TypeScript 编译与类型检查配置。 |
| **tsconfig.node.json** | Vite 等 Node 侧脚本的 TS 配置。 |
| **tailwind.config.js** | Tailwind CSS 主题与内容路径。 |
| **postcss.config.js** | PostCSS 配置（含 Tailwind）。 |
| **index.html** | 前端单页入口，挂载 `src/main.tsx`。 |
| **README.md** | 项目说明、快速开始、前后端启动方式。 |
| **.gitignore** | 忽略 `.env`、`.venv/`、`server/uploads/` 等。 |
| **.env.example** | 项目配置模板：前后端共用。复制为 `.env` 后填写；后端 `server/config.py` 读取，前端 Vite 注入 `VITE_*` 并由 `src/config.ts` 暴露。 |
| **scripts/** | 脚本目录。 |
| **server/** | 后端 API（Python）目录。 |
| **src/** | 前端源码目录。 |
| **docs/** | 文档目录。 |

---

## scripts/

| 文件 | 说明 |
|------|------|
| **start-server.sh** | 启动后端：检查 `.env` 与 `.venv`，无则创建并安装依赖，再执行 `python3 server/app.py`。在项目根目录执行 `./scripts/start-server.sh`。 |

---

## server/（后端，Python + PostgreSQL）

| 文件/目录 | 说明 |
|-----------|------|
| **app.py** | FastAPI 应用入口。提供：健康检查、文件上传、登录/注册/当前用户、用户列表与创建、**AI 出题**（`POST /api/ai/generate-questions`，后端代理大模型，API Key 不暴露给前端）；启动时通过 lifespan 执行 `db.init_db()`。 |
| **config.py** | 从项目根目录 `.env` 读取所有后端配置：`PORT`、`HOST`、`DB_*`、`JWT_SECRET`、`UPLOAD_DIR`、`CORS_ORIGINS`、`LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`。 |
| **db.py** | PostgreSQL 连接池与用户表访问：`init_db`、`find_user_by_email`、`find_user_by_id`、`list_users`、`create_user`、`email_exists`、`update_user`、`delete_user`；用户 id 以字符串形式返回前端。 |
| **llm.py** | 大模型调用模块：仅在后端使用，从 config 读 `LLM_API_KEY` 等；`generate_questions(body)` 构建 prompt、请求兼容 OpenAI 的接口、解析返回题目。 |
| **sql/schema.sql** | PostgreSQL 建表脚本（数据库名 `training_exam`）：users、course_folders、courses、lessons、exam_folders、exams、questions、exam_results、learning_progress。当前后端仅使用 users 表。 |
| **uploads/** | 上传文件存放目录（运行时创建，已在 .gitignore）。 |
| **requirements.txt** | Python 依赖：fastapi、uvicorn、psycopg2-binary、python-dotenv、pyjwt、bcrypt、python-multipart、requests。 |

---

## src/（前端，React + TypeScript）

### 入口与路由

| 文件 | 说明 |
|------|------|
| **main.tsx** | React 入口：挂载根组件、主题与路由。 |
| **App.tsx** | 路由定义：认证（/auth/login、register）、管理员（/admin/*）、员工（/employee/*），默认 `/` 跳转登录。 |

### 布局与 UI

| 目录/文件 | 说明 |
|-----------|------|
| **components/layout/** | AdminLayout、AuthLayout、EmployeeLayout：按角色包装的布局与导航。 |
| **components/ui/** | 基础 UI 组件：button、card、input、label、progress、select、textarea、toaster（shadcn/ui 风格）。 |
| **components/theme-provider.tsx** | 主题上下文（亮/暗）。 |
| **components/icons.tsx** | 通用图标封装。 |
| **styles/globals.css** | 全局样式与 Tailwind 入口。 |
| **lib/utils.ts** | 通用工具（如 cn 合并 class）。 |

### 业务组件

| 文件 | 说明 |
|------|------|
| **FileUpload.tsx** | 文件选择与上传，对接 storage 服务。 |
| **FilePreview.tsx** | 文件预览（PDF、文档、视频等）。 |
| **ExamManager.tsx** | 考试题目与考试管理。 |
| **CreateExamModal.tsx** | 创建/编辑考试弹窗（考试管理用，与课时设置考试无数据关联）。 |
| **AIQuestionGenerator.tsx** | 考试管理中的 AI 出题（主题、难度、题型、上传文档）。 |
| **LearningTimer.tsx** | 学习计时与休息提醒。 |
| **EmployeeSelector.tsx** | 选择员工（拉取用户列表）。 |
| **CSVFileUpload.tsx** | CSV 导入（如批量数据）。 |

### 页面（按角色）

| 目录/文件 | 说明 |
|-----------|------|
| **pages/Auth/Login.tsx** | 登录页，调用 authApi.login。 |
| **pages/Auth/Register.tsx** | 注册页，调用 authApi.register。 |
| **pages/Admin/Dashboard.tsx** | 管理员首页（统计、用户数等）。 |
| **pages/Admin/Courses.tsx** | 课程管理、分类、学习情况。 |
| **pages/Admin/Exams.tsx** | 考试管理、完成情况。 |
| **pages/Admin/Users.tsx** | 用户管理（列表、创建），调用 authApi。 |
| **pages/Employee/Dashboard.tsx** | 员工首页。 |
| **pages/Employee/Courses.tsx** | 员工课程列表与入口。 |
| **pages/Employee/Learning.tsx** | 课程学习页（课时、进度、计时）。 |
| **pages/Employee/Exams.tsx** | 员工考试列表。 |
| **pages/Employee/TakeExam.tsx** | 答题页。 |
| **pages/Employee/ExamResult.tsx** | 考试结果页。 |

### 配置与服务

| 文件 | 说明 |
|------|------|
| **config.ts** | 前端统一配置：从 `.env` 的 `VITE_*` 读取并导出 `apiUrl`、`maxFileSizeBytes`、`storageBasePath` 等，供 authApi、storage 及 Vite 代理使用。 |
| **services/authApi.ts** | 认证与用户 API：login、getMe、getUsers、createUser、register；Base URL 使用 `VITE_API_URL` 或空（走 Vite 代理）。 |
| **services/storage.ts** | 文件上传实现：优先请求后端 `/api/upload`，失败则回退为前端 Object URL；Base URL 同 `VITE_API_URL`。 |
| **services/dataService.ts** | 课程、分类、课时、考试、题目、考试结果、学习进度等 localStorage 读写（尚未迁到后端）。 |
| **services/aiService.ts** | AI 出题相关请求与逻辑。 |
| **store/authStore.ts** | 登录状态：user、token、login、logout、checkAuth（getMe）。 |

### 类型定义

| 文件 | 说明 |
|------|------|
| **types/auth.ts** | 用户、角色等类型。 |
| **types/course.ts** | 课程、课时、题目、文件元数据等。 |
| **types/exam.ts** | 考试、题目、成绩等。 |
| **types/folder.ts** | 课程/考试分类（文件夹）类型。 |
| **types/storage.ts** | 存储服务接口与配置。 |

---

## docs/

| 文件 | 说明 |
|------|------|
| **USER_GUIDE.md** | 管理员与员工端功能使用说明。 |
| **file-storage-design.md** | 对象存储与课程文件本地缓冲设计。 |
| **screenshots/** | README 展示用界面截图。 |
| **PROJECT_STRUCTURE.md** | 本文件，项目目录与文件说明。 |

---

## 数据与运行方式小结

- **用户与认证**：后端 PostgreSQL（users 表），前端通过 authApi + authStore。
- **课程/考试/题库/进度等**：后端 PostgreSQL + REST API，前端通过 courseApi、examApi 等访问。
- **文件**：默认本地 `server/uploads/`，可配置阿里云 OSS。
- **前端开发**：`npm run dev`（端口 3000，API 代理到 4000）。
- **后端开发**：`./scripts/start-server.sh` 或 `.venv/bin/python3 server/app.py`（端口 4000，依赖 `.env` 中的 PostgreSQL 配置）。
