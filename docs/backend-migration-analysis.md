# 后端与数据库迁移分析

本文档基于当前项目结构，分析哪些业务适合放到后端并由数据库持久化，便于多端一致、权限统一和后续扩展。

---

## 一、当前数据分布概览

| 数据类型 | 存储位置 | 说明 |
|--------|----------|------|
| **用户账号** | 后端 PostgreSQL | ✅ 已迁移：登录、注册、用户列表、创建用户（当前实现若为 SQLite，可切换为 PostgreSQL） |
| **课程** | 前端 localStorage `courses` | 课程元数据、folderId、ownerId、assignedEmployees |
| **课程分类** | 前端 localStorage `course_folders` | 树形分类，含 parentId、ownerId |
| **考试分类** | 前端 localStorage `exam_folders` | 同上 |
| **课时** | 前端 localStorage `lessons_{courseId}` | 某课程下的课时列表与文件引用 |
| **考试** | 前端 localStorage `exams_{courseId}` | 某课程下的考试配置 |
| **题目** | 前端 localStorage `questions_{examId}` | 某考试的题目与答案 |
| **考试结果** | 前端 localStorage `exam_results` | 员工答题记录、得分、是否通过 |
| **学习进度** | 前端 localStorage `learning_progress_{userId}_{courseId}` | 已完成课时、学习时长等 |
| **考试进度** | 前端 localStorage `exam_progress_{userId}_{courseId}` | 某课程下考试进行状态 |
| **文件** | 后端磁盘 `server/uploads` | 上传的 PDF/文档等，URL 存在课程/课时里 |

---

## 二、建议迁移到后端并落库的任务/服务

### 优先级 1：核心业务数据（多端一致、权限与统计依赖）

| 任务/服务 | 建议后端能力 | 建议表/存储 | 原因 |
|-----------|--------------|-------------|------|
| **课程 CRUD + 分类** | 课程与课程分类的增删改查、按 folderId/ownerId 过滤 | `course_folders`、`courses` | 不同浏览器/设备需看到同一套课程与分类；子管理员权限按 ownerId 校验需服务端统一 |
| **考试 CRUD + 分类** | 考试与考试分类的增删改查、按 folderId/ownerId 过滤 | `exam_folders`、`exams`（可关联 course_id） | 同上，且考试与课程、课时关联强，适合关系型存储 |
| **课时 CRUD** | 课时的增删改查，关联 course_id | `lessons` | 与课程强绑定，需和课程一起做权限与展示 |
| **题目 CRUD** | 题目与选项的增删改查，关联 exam_id | `questions` | 与考试强绑定，需防篡改、支持按考试统计 |

### 优先级 2：学习与考试结果（统计、报表、合规）

| 任务/服务 | 建议后端能力 | 建议表/存储 | 原因 |
|-----------|--------------|-------------|------|
| **考试结果** | 提交答卷、按 exam/user 查询成绩与通过情况 | `exam_results` | 管理员「查看完成情况」、报表、留痕必须落库；多设备同一员工结果需一致 |
| **学习进度** | 记录/更新「某用户某课程」的已完成课时、学习时长等 | `learning_progress` 或 `course_progress` | 管理员「查看学习情况」、续学、多端同步依赖统一进度 |

### 优先级 3：与现有后端能力结合

| 任务/服务 | 建议后端能力 | 说明 |
|-----------|--------------|------|
| **文件元数据与访问控制** | 上传接口已有；可增加「文件归属课程/课时」及按权限返回 URL | 文件仍在 `uploads`；DB 可存 file 元数据表关联 lesson/course | 与课程、课时一起迁移时，便于做权限与清理 |
| **考试进度（答题中状态）** | 可选：暂存作答、恢复答题 | 可放在 `exam_results` 的草稿或单独 `exam_attempts` | 换设备续考、防刷新丢答案 |

---

## 三、建议的数据库表结构（PostgreSQL）

以下按「先课程与分类，再考试与题目，最后结果与进度」的迁移顺序设计，便于分阶段实现。**数据库采用 PostgreSQL**，适合多用户并发与后续扩展。

```text
-- 已有（若当前为 SQLite，迁移时改为 PostgreSQL 语法）
users (id SERIAL PRIMARY KEY, name, email, password, role, created_at)

-- 课程与分类
course_folders (id SERIAL PRIMARY KEY, name, parent_id, owner_id, created_at)
courses (id SERIAL PRIMARY KEY, title, description, folder_id, owner_id, published, published_at, assigned_employees_json JSONB, category, created_at)
lessons (id SERIAL PRIMARY KEY, course_id, title, content, duration, files_json JSONB, created_at)

-- 考试与题目
exam_folders (id SERIAL PRIMARY KEY, name, parent_id, owner_id, created_at)
exams (id SERIAL PRIMARY KEY, course_id, lesson_id, folder_id, owner_id, title, description, difficulty, question_types_json JSONB, scores_per_type_json JSONB, pass_score, duration, published, published_at, assigned_employees_json JSONB, category, created_at)
questions (id SERIAL PRIMARY KEY, exam_id, type, content, options_json JSONB, correct_answer_json JSONB, difficulty, created_at)

-- 学习与考试结果
exam_results (id SERIAL PRIMARY KEY, exam_id, user_id, score, total_score, answers_json JSONB, completed_at, passed)
learning_progress (user_id, course_id, completed_lessons_json JSONB, last_study_at, ...)  -- 或拆成 lesson_completions 表
```

- **主键**：使用 `SERIAL` 或 `GENERATED ALWAYS AS IDENTITY` 自增。
- **JSON 字段**：使用 `JSONB` 存 `*_json`，便于查询与索引；后续若要细查可再拆表或加 GIN 索引。
- 连接方式：Node 端使用 `pg` 驱动，通过环境变量配置 `DATABASE_URL` 或 host/port/user/password。

---

## 四、迁移顺序建议

1. **阶段 1：课程 + 分类 + 课时**  
   - 后端：`course_folders`、`courses`、`lessons` 表及 CRUD API（需鉴权，按 ownerId/folderId 过滤）。  
   - 前端：课程管理、课时管理改为调 API，逐步去掉对 `courses`、`course_folders`、`lessons_*` 的 localStorage 读写。

2. **阶段 2：考试 + 分类 + 题目**  
   - 后端：`exam_folders`、`exams`、`questions` 表及 CRUD API。  
   - 前端：考试管理、创建/编辑考试、题目管理改为调 API。

3. **阶段 3：考试结果**  
   - 后端：`exam_results` 表，提交成绩、按 exam/user 查询、是否通过。  
   - 前端：员工端交卷、管理员「查看完成情况」全部走 API。

4. **阶段 4：学习进度**  
   - 后端：`learning_progress`（或等价表）及更新/查询 API。  
   - 前端：Learning 页面的进度读写改为 API，管理员「查看学习情况」用服务端数据。

5. **阶段 5（可选）**  
   - 文件元数据表、考试草稿/暂存、导入导出走服务端等。

---

## 五、保留在前端或仅做缓存的数据

- **Token / 当前用户**：已在后端校验，前端仅存 token 和 user 用于展示与请求头。  
- **UI 状态**：如侧边栏折叠、表格排序、弹窗开关等，无需落库。  
- **可选的本地缓存**：列表页可做短期 cache（如 5 分钟），由服务端数据为准，减少请求量。

---

## 六、总结表

| 建议放到后端并入库 | 说明 |
|--------------------|------|
| 课程、课程分类、课时 | 多端一致、权限与统计基础 |
| 考试、考试分类、题目 | 与课程/课时一致，防篡改、可统计 |
| 考试结果 | 报表、留痕、多端一致 |
| 学习进度 | 学习情况统计、续学、多端同步 |

| 已在后端 | 说明 |
|----------|------|
| 用户账号（PostgreSQL） | 登录、注册、用户管理（若现为 SQLite，迁移时统一改为 PostgreSQL） |

| 可暂留前端或仅作缓存 | 说明 |
|----------------------|------|
| 纯 UI 状态 | 不涉及多端与报表 |
| 文件二进制 | 已在 `server/uploads`，仅元数据可后续入库 |

按上述顺序迁移后，所有「需要多端一致、权限校验或统计报表」的任务与数据都会在后端与 **PostgreSQL** 中统一管理，接口与业务逻辑可保持不变。
