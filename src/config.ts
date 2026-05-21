/**
 * 前端统一配置：从 .env 中的 VITE_* 变量读取（与后端共用项目根目录 .env）
 * 构建时由 Vite 注入，未设置时使用下方默认值。
 */

const env = import.meta.env

/** 后端 API 根地址。开发时留空走 Vite 代理；生产可填完整地址如 https://api.example.com */
export const apiUrl =
  (typeof env.VITE_API_URL === 'string' && env.VITE_API_URL.trim() !== '')
    ? env.VITE_API_URL.replace(/\/$/, '')
    : ''

/** 前端本地存储回退路径 */
export const storageBasePath =
  typeof env.VITE_STORAGE_BASE_PATH === 'string' && env.VITE_STORAGE_BASE_PATH.trim() !== ''
    ? env.VITE_STORAGE_BASE_PATH
    : './storage'
