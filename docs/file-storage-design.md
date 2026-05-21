# 对象存储与课程文件缓冲设计

## 目标流程（你提出的方式）

1. **管理员上传**：选择文件并上传后，将课程/课时信息写入数据库，文件上传到 S3 后的地址写入数据库。
2. **员工学习**：先查数据库里该文件的「本地存储位置」是否已有；没有则从 S3 下载到本地，把本地路径写回数据库，前端按该路径读取；已有则直接按数据库中的本地路径读取。
3. **PPT/Word**：第一个员工点击学习后，下载原文件并转为 PDF，本地路径存 PDF 路径（用于学习/预览），原始 PPT/Word 路径存到另一字段；学习时只读 PDF，下载时下载原始 PPT/Word。
4. **缓冲过期**：缓冲时间到了则清空数据库中该文件的本地路径字段，并删除对应本地文件。

---

## 是否可行

**可以。** 这样做的效果是：

- 存储职责清晰：**源地址（S3）** 和 **缓冲结果（本地路径）** 都在库里，便于判断“是否已缓冲”“是否过期”。
- 预览统一走本地：前端只请求“预览用 URL”（由后端按本地路径或先缓冲再返回），不再直接暴露 S3 外链，避免被对象存储的 Content-Disposition 导致直接下载。
- PPT/Word 预览与下载分离：预览用 PDF，下载用原文件，逻辑清楚。

---

## 数据模型建议

课时附件当前在 `lessons.files_json`（JSONB 数组）。每个文件对象建议包含：

| 字段 | 含义 | 何时写入 |
|------|------|----------|
| `url` | 源地址（S3 或本地上传后的相对路径） | 管理员上传后 |
| `name` | 文件名 | 上传时 |
| `type` | MIME 类型 | 上传时 |
| `size` | 大小 | 上传时 |
| `local_path` | 用于预览的本地路径（PDF 或原文件） | 首次被学习时下载/转 PDF 后写入 |
| `local_path_original` | 仅 PPT/Word：原始文件本地路径，供下载用 | 首次学习且为 PPT/Word 时写入 |
| `buffered_at` | 缓冲时间（ISO 或时间戳），用于判断是否过期 | 写入 local_path 时一起写入 |

- 管理员上传：只写 `url`（及 name/type/size），不写 `local_path`。
- 员工首次学习：若无 `local_path` 或已过期，则下载/转 PDF、写 `local_path`（及必要时 `local_path_original`）、写 `buffered_at`。
- 缓冲过期：清空 `local_path`、`local_path_original`、`buffered_at`，并删除对应本地文件。

---

## 与当前实现的差异

- **当前**：课程/课时来自前端 **localStorage**，后端没有课程/课时的 CRUD；预览用 `GET /api/file/preview?url=...`，按 URL 做内存/磁盘缓存（不写数据库），不区分“是否已为某课时缓冲”。
- **你提出的方式**：课程/课时及附件信息在 **数据库**，每个文件的缓冲状态（是否已下载、本地路径、是否 PPT/Word 双路径、缓冲时间）都在 **数据库** 中维护，预览/下载接口按「课程·课时·文件」维度去查库、按需缓冲、写回本地路径并支持过期清理。

因此要按你的方式做，需要：

1. **课程/课时落库**：管理员保存课程、课时时，写入 `courses` / `lessons`（含 `files_json`），且文件只写 S3 的 `url`（及 name/type/size）。
2. **预览/下载按「课时+文件」**：提供按「课时 + 文件索引（或文件 id）」的预览/下载接口，后端根据 `local_path`、`buffered_at`、`FILE_CACHE_EXPIRY_SECONDS` 决定是直接读本地、重新缓冲，还是先清空再缓冲。
3. **PPT/Word 双路径与转换**：首次缓冲时若是 PPT/Word，下载后转 PDF，`local_path` 存 PDF，`local_path_original` 存原文件；预览用 `local_path`，下载用 `local_path_original`（若存在）。
4. **过期处理**：在每次访问该文件时检查 `buffered_at + 配置的缓冲时间`；若已过期，则删除本地文件、清空该文件在 DB 中的 `local_path`、`local_path_original`、`buffered_at`，再按需重新下载/转换并写回。

---

## 实现要点小结

| 项目 | 说明 |
|------|------|
| 上传 | 管理员上传 → S3 → 仅把课程/课时 + 文件 `url`（及 name/type/size）写入 DB，不写 local_path。 |
| 预览 | 接口按 lesson_id + file_index 查 DB → 无 local_path 或已过期则下载（+ 必要时转 PDF）→ 写 local_path（及 local_path_original）和 buffered_at → 用 local_path 响应（或同源 URL）。 |
| 下载 | 若有 `local_path_original` 则用其响应（原始 PPT/Word），否则用 `local_path`。 |
| 过期 | 每次使用前若 `buffered_at + TTL < now`：删本地文件、清空该文件在 DB 的 local_path / local_path_original / buffered_at。 |
| 前端 | 课程/课时从后端 API 获取；预览/下载请求「按课时+文件」的接口，不再直接传 S3 url。 |

这样就和你要的 4 点完全一致，且逻辑清晰、可维护。若你希望按此方案改现有代码（包括把课程/课时从 localStorage 迁到 DB、改预览接口为「按课时+文件」并加 PPT/Word 转换与过期清理），可以在此基础上再细化接口和迁移步骤。
