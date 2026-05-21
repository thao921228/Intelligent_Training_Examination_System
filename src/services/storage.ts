import { StorageService, StorageConfig, StorageFile, UploadResult, UploadOptions } from '@/types/storage'
import { apiUrl, storageBasePath } from '@/config'

class LocalStorageService implements StorageService {
  constructor(_config: StorageConfig) {}

  /** 上传结果：url 必填；本地 PPT/Word 时含 previewPath（PDF 路径） */
  async upload(file: File, path: string, options?: UploadOptions): Promise<UploadResult> {
    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('path', path)
      if (options?.autoConvertVideo) formData.append('autoConvertVideo', '1')

      const uploadBase = apiUrl || ''
      const response = await fetch(`${uploadBase}/api/upload`, { method: 'POST', body: formData })

      if (!response.ok) throw new Error('后端上传接口返回错误')

      const data = await response.json()
      // 本地 `/api/upload` 返回的始终是相对路径 `/uploads/...`；不要拼 VITE_API_URL，否则 DB 里存成绝对 URL，
      // 学习页预览会把其当外链处理而 404。
      const url = typeof data.url === 'string' ? data.url : ''

      return {
        url,
        previewPath: data.previewPath,
        originalName: data.originalName,
        type: data.type,
        size: data.size,
        localCachePath: data.localCachePath,
        autoConvertVideo: !!data.autoConvertVideo,
      }
    } catch (error) {
      console.error('后端上传失败:', error)
      throw new Error('文件上传失败，请检查网络或服务端状态后重试')
    }
  }
  async download(_url: string): Promise<Blob> {
    // 本地下载实现
    throw new Error('Download not implemented yet')
  }

  async delete(_url: string): Promise<void> {
    // 本地删除实现
    throw new Error('Delete not implemented yet')
  }

  async getPresignedUrl(url: string, _expiresIn?: number): Promise<string> {
    // 本地预签名 URL 实现
    return url
  }

  async listFiles(_path: string): Promise<StorageFile[]> {
    // 本地文件列表实现
    return []
  }
}

/** 与 Local 相同：实际上传由后端 `/api/upload` 根据系统配置走本地或 OSS */
class OssStorageService implements StorageService {
  constructor(_config: StorageConfig) {}

  async upload(file: File, path: string, options?: UploadOptions): Promise<UploadResult> {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('path', path)
    if (options?.autoConvertVideo) formData.append('autoConvertVideo', '1')
    const uploadBase = apiUrl || ''
    const response = await fetch(`${uploadBase}/api/upload`, { method: 'POST', body: formData })
    if (!response.ok) throw new Error('后端上传接口返回错误')
    const data = await response.json()
    return {
      url: typeof data.url === 'string' ? data.url : '',
      previewPath: data.previewPath,
      originalName: data.originalName,
      type: data.type,
      size: data.size,
      localCachePath: data.localCachePath,
      autoConvertVideo: !!data.autoConvertVideo,
    }
  }

  async download(_url: string): Promise<Blob> {
    throw new Error('OSS download not implemented yet')
  }

  async delete(_url: string): Promise<void> {
    throw new Error('OSS delete not implemented yet')
  }

  async getPresignedUrl(_url: string, _expiresIn?: number): Promise<string> {
    throw new Error('OSS presigned URL not implemented yet')
  }

  async listFiles(_path: string): Promise<StorageFile[]> {
    throw new Error('OSS list files not implemented yet')
  }
}

// 创建默认的存储服务实例（从 src/config 读取 .env 中的 VITE_*）
const storageConfig: StorageConfig = {
  type: 'local',
  local: {
    basePath: storageBasePath,
  },
}

export const storageService = new LocalStorageService(storageConfig)

export { LocalStorageService, OssStorageService }
/** @deprecated 使用 OssStorageService */
export { OssStorageService as S3StorageService }
