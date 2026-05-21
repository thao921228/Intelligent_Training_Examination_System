import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { AuthState } from '@/types/auth'
import * as authApi from '@/services/authApi'

interface AuthStore extends AuthState {
  authCheckDone: boolean
  login: (email: string, password: string) => Promise<void>
  loginBySsoTicket: (ticket: string) => Promise<void>
  logout: () => void
  checkAuth: () => void
  clearError: () => void
}

export const useAuthStore = create<AuthStore>()(
  persist(
    (set) => ({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      authCheckDone: false,

      login: async (email: string, password: string) => {
        set({ isLoading: true, error: null })
        try {
          const { user, token } = await authApi.login(email, password)
          try {
            sessionStorage.setItem('token', token)
          } catch (e) {
            console.error('保存登录状态失败:', e)
          }
          set({
            user,
            token,
            isAuthenticated: true,
            isLoading: false,
            error: null
          })
        } catch (error: any) {
          set({
            user: null,
            token: null,
            isAuthenticated: false,
            isLoading: false,
            error: error?.message || '邮箱或密码错误'
          })
        }
      },

      loginBySsoTicket: async (ticket: string) => {
        set({ isLoading: true, error: null })
        try {
          const { user, token } = await authApi.ssoLogin(ticket)
          try {
            sessionStorage.setItem('token', token)
          } catch (e) {
            console.error('保存登录状态失败:', e)
          }
          set({
            user,
            token,
            isAuthenticated: true,
            isLoading: false,
            error: null
          })
        } catch (error: any) {
          set({
            user: null,
            token: null,
            isAuthenticated: false,
            isLoading: false,
            error: error?.message || 'SSO 登录失败'
          })
        }
      },

      logout: () => {
        try {
          sessionStorage.removeItem('token')
        } catch (e) {
          console.error('清除登录状态失败:', e)
        }
        set({
          user: null,
          token: null,
          isAuthenticated: false,
          error: null
        })
      },

      checkAuth: async () => {
        const token = sessionStorage.getItem('token')
        if (!token) {
          set({ user: null, token: null, isAuthenticated: false, isLoading: false, error: null, authCheckDone: true })
          return
        }
        if (token.split('.').length !== 3) {
          sessionStorage.removeItem('token')
          set({ user: null, token: null, isAuthenticated: false, isLoading: false, error: null, authCheckDone: true })
          return
        }
        try {
          const user = await authApi.getMe()
          if (user) {
            set({ user, token, isAuthenticated: true, isLoading: false, error: null, authCheckDone: true })
          } else {
            sessionStorage.removeItem('token')
            set({ user: null, token: null, isAuthenticated: false, isLoading: false, error: null, authCheckDone: true })
          }
        } catch {
          sessionStorage.removeItem('token')
          set({ user: null, token: null, isAuthenticated: false, isLoading: false, error: null, authCheckDone: true })
        }
      },

      clearError: () => {
        set({ error: null })
      }
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isAuthenticated: state.isAuthenticated
      })
    }
  )
)
