# Docker 宿主机目录挂载部署

所有文件、代码、上传和缓存都放在宿主机一个目录下，挂载到容器内；后续可直接在宿主机改代码或备份整目录，重启/迁移数据不丢。

## 容器内路径说明

| 容器内路径 | 说明 |
|------------|------|
| `/app` | 应用根（整目录由宿主机挂载覆盖） |
| `/app/.env` | 环境变量（数据库、JWT 等） |
| `/app/server` | 后端代码目录 |
| `/app/server/uploads` | 上传文件 |
| `/app/server/file_cache` | 课件/外链文件缓存 |
| `/app/dist` | 前端构建产物（静态页面） |

## 一、准备宿主机目录

在**项目仓库根目录**执行（把 `/data/antigravity` 换成你实际要用的路径）：

```bash
chmod +x scripts/prepare-host-dir.sh
./scripts/prepare-host-dir.sh /data/antigravity
```

脚本会：

- 复制 `server/` 到目标目录（含 `uploads`、`file_cache` 空目录）
- 复制或构建并复制 `dist/` 到目标目录
- 若目标目录没有 `.env`，则从 `.env.example` 复制一份

然后编辑 **`<目标目录>/.env`**，填好数据库连接等配置。

## 二、构建镜像（在任意有 Docker 的机器）

```bash
docker build -t antigravity:latest .
```

## 三、启动容器（挂载宿主机目录到 /app）

在**宿主机**上执行（`/data/antigravity` 与准备时一致）：

```bash
docker run -d --name antigravity \
  --restart unless-stopped \
  -p 4000:4000 \
  -v /data/antigravity:/app \
  antigravity:latest
```

- 访问：`http://<服务器IP>:4000`
- 重启后数据不丢：数据库由外部 PostgreSQL 持久化；上传与缓存在挂载的 `server/uploads`、`server/file_cache` 中。

## 四、迁移到其他服务器

1. 在新服务器上安装 Docker，构建或导入同一镜像 `antigravity:latest`。
2. 把宿主机目录（如 `/data/antigravity`）整份拷到新机（含 `.env`、`server/`、`dist/`）。
3. 在新机上用**同一挂载路径**启动（若新机目录是 `/data/antigravity`，则上面 `docker run` 不变）。

## 五、界面上修改系统配置后

系统配置存在数据库里，修改后需**重启容器**生效：

```bash
docker restart antigravity
```

## 六、在宿主机改代码

- 改 `server/*.py` 或前端源码后：
  - 后端：改完保存，执行 `docker restart antigravity` 即可。
  - 前端：需在项目里重新 `npm run build`，再把 `dist/` 拷回挂载目录的 `dist/`（或再跑一遍 `prepare-host-dir.sh` 覆盖目标目录的 `dist`），然后 `docker restart antigravity`。
