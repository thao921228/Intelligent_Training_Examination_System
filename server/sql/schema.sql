-- 数据库名：training_exam
-- 使用方式：先创建数据库并连接后执行本文件，例如：
--   CREATE DATABASE training_exam;
--   \c training_exam
--   然后执行本文件内容，或: psql -U your_user -d training_exam -f server/sql/schema.sql

-- ------------------------------
-- 1. 用户表（与现有后端 API 兼容，id 在应用层以字符串形式返回）
-- ------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                   SERIAL PRIMARY KEY,
  name                 VARCHAR(255) NOT NULL,
  email                VARCHAR(255) NOT NULL UNIQUE,
  employee_id          VARCHAR(64)  UNIQUE,
  password             VARCHAR(255) NOT NULL,
  role                 VARCHAR(32)  NOT NULL CHECK (role IN ('admin', 'sub_admin', 'employee')),
  center               VARCHAR(128) NOT NULL DEFAULT '',
  department           VARCHAR(128) NOT NULL DEFAULT '',
  sub_department       VARCHAR(128) NOT NULL DEFAULT '',
  job_title            VARCHAR(128) NOT NULL DEFAULT '',
  must_change_password BOOLEAN      NOT NULL DEFAULT false,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 2. 课程分类
-- ------------------------------
CREATE TABLE IF NOT EXISTS course_folders (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(255) NOT NULL,
  parent_id  INTEGER REFERENCES course_folders(id) ON DELETE SET NULL,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 3. 课程
-- ------------------------------
CREATE TABLE IF NOT EXISTS courses (
  id                      SERIAL PRIMARY KEY,
  title                   VARCHAR(500) NOT NULL,
  description             TEXT,
  folder_id               INTEGER REFERENCES course_folders(id) ON DELETE SET NULL,
  owner_id                INTEGER REFERENCES users(id) ON DELETE SET NULL,
  published               BOOLEAN NOT NULL DEFAULT false,
  published_at            TIMESTAMPTZ,
  assigned_employees_json JSONB NOT NULL DEFAULT '[]',
  category                VARCHAR(128),
  exam_kind               VARCHAR(32) NOT NULL DEFAULT 'exam' CHECK (exam_kind IN ('exam', 'question_bank')),
  created_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 4. 课时
-- ------------------------------
CREATE TABLE IF NOT EXISTS lessons (
  id         SERIAL PRIMARY KEY,
  course_id  INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title      VARCHAR(500) NOT NULL,
  content    TEXT,
  duration   INTEGER NOT NULL DEFAULT 0,
  tab_switch_check_enabled BOOLEAN NOT NULL DEFAULT true,
  tab_switch_limit INTEGER NOT NULL DEFAULT 3,
  files_json JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 5. 考试分类
-- ------------------------------
CREATE TABLE IF NOT EXISTS exam_folders (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(255) NOT NULL,
  parent_id  INTEGER REFERENCES exam_folders(id) ON DELETE SET NULL,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 6. 考试
-- ------------------------------
CREATE TABLE IF NOT EXISTS exams (
  id                      SERIAL PRIMARY KEY,
  course_id               INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_id               INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  folder_id               INTEGER REFERENCES exam_folders(id) ON DELETE SET NULL,
  owner_id                INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title                   VARCHAR(500) NOT NULL,
  description             TEXT,
  difficulty              VARCHAR(32)  NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_types_json     JSONB NOT NULL DEFAULT '{"single":0,"multiple":0,"trueFalse":0}',
  scores_per_type_json    JSONB NOT NULL DEFAULT '{"single":0,"multiple":0,"trueFalse":0}',
  pass_score              NUMERIC(10,2) NOT NULL DEFAULT 60,
  duration                INTEGER NOT NULL DEFAULT 60,
  tab_switch_check_enabled BOOLEAN NOT NULL DEFAULT true,
  tab_switch_limit        INTEGER NOT NULL DEFAULT 3,
  published               BOOLEAN NOT NULL DEFAULT false,
  published_at            TIMESTAMPTZ,
  assigned_employees_json JSONB NOT NULL DEFAULT '[]',
  category                VARCHAR(128),
  created_at              TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 7. 题目
-- ------------------------------
CREATE TABLE IF NOT EXISTS questions (
  id                  SERIAL PRIMARY KEY,
  exam_id             INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  type                VARCHAR(32) NOT NULL CHECK (type IN ('single', 'multiple', 'true_false', 'short_answer')),
  content             TEXT NOT NULL,
  options_json        JSONB NOT NULL DEFAULT '[]',
  correct_answer_json JSONB NOT NULL,
  difficulty          VARCHAR(32) NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  score               NUMERIC(10,2),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ------------------------------
-- 8. 考试结果
-- ------------------------------
CREATE TABLE IF NOT EXISTS exam_results (
  id           SERIAL PRIMARY KEY,
  exam_id      INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score        NUMERIC(10,2) NOT NULL,
  total_score  NUMERIC(10,2) NOT NULL,
  answers_json JSONB NOT NULL DEFAULT '{}',
  completed_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  passed       BOOLEAN NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_exam_results_user_exam_completed ON exam_results(user_id, exam_id, completed_at DESC);

-- ------------------------------
-- 9. 学习进度（按用户+课程维度）
-- ------------------------------
CREATE TABLE IF NOT EXISTS learning_progress (
  user_id                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id              INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  completed_lessons_json JSONB NOT NULL DEFAULT '[]',
  lesson_durations_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_study_at          TIMESTAMPTZ,
  total_duration_seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, course_id)
);

-- ------------------------------
-- 10. 课程评论（员工学习页发布，可点赞/点踩）
-- ------------------------------
CREATE TABLE IF NOT EXISTS course_comments (
  id         SERIAL PRIMARY KEY,
  course_id  INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS course_comment_reactions (
  comment_id INTEGER NOT NULL REFERENCES course_comments(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction   VARCHAR(16) NOT NULL CHECK (reaction IN ('like', 'dislike')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

-- ------------------------------
-- 10.1 课时点赞/点踩（与评论无关，对课时本身）
-- ------------------------------
CREATE TABLE IF NOT EXISTS lesson_reactions (
  lesson_id  INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction   VARCHAR(16) NOT NULL CHECK (reaction IN ('like', 'dislike')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, user_id)
);

-- ------------------------------
-- 10.2 知识库分类与素材（管理员维护，课时/考试可复用）
-- ------------------------------
CREATE TABLE IF NOT EXISTS knowledge_folders (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(255) NOT NULL,
  parent_id  INTEGER REFERENCES knowledge_folders(id) ON DELETE SET NULL,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
);

-- ------------------------------
-- 11. 题库分类、题库、题库题目（与课程/考试/知识库分表，树独立）
-- ------------------------------
CREATE TABLE IF NOT EXISTS question_bank_folders (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(255) NOT NULL,
  parent_id  INTEGER REFERENCES question_bank_folders(id) ON DELETE SET NULL,
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shared_with_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
);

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
);

ALTER TABLE questions
  ADD COLUMN IF NOT EXISTS source_bank_id INTEGER REFERENCES question_banks(id) ON DELETE SET NULL;

ALTER TABLE questions
  ADD COLUMN IF NOT EXISTS source_bank_question_id INTEGER REFERENCES question_bank_questions(id) ON DELETE SET NULL;

-- ------------------------------
-- 12. 系统配置（主管理员在「系统配置管理」中可编辑，优先于 .env）
-- ------------------------------
CREATE TABLE IF NOT EXISTS system_config (
  key   VARCHAR(255) PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

-- 可选：默认管理员（密码请在应用内修改或通过注册接口创建）
-- INSERT INTO users (name, email, password, role, created_at)
-- SELECT '管理员', 'admin@company.com', '$2a$10$...', 'admin', now()
-- WHERE NOT EXISTS (SELECT 1 FROM users LIMIT 1);
