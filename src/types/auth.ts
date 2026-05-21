export interface User {
  id: string
  name: string
  email: string
  employeeId?: string
  password?: string
  role: 'admin' | 'sub_admin' | 'employee'
  center?: string
  department?: string
  subDepartment?: string
  jobTitle?: string
  showWatermark?: boolean
  mustChangePassword?: boolean
  createdAt: Date
}

export interface LoginCredentials {
  email: string
  password: string
}

export interface RegisterData {
  name: string
  email: string
  password: string
  role: 'admin' | 'sub_admin' | 'employee'
}

export interface AuthState {
  user: User | null
  token: string | null
  isAuthenticated: boolean
  isLoading: boolean
  error: string | null
}