import {
  apiGet,
  apiPost,
  apiPut,
  clearStoredAuth,
  TOKEN_KEY,
  USER_KEY,
} from "./client";

export interface AdminUser {
  id: number;
  full_name: string;
  email: string;
  phone: string;
  role: string;
  profile_image?: string | null;
}

interface LoginResponse {
  success: boolean;
  message: string;
  token: string;
  user: AdminUser;
}

interface MeResponse {
  success: boolean;
  user: AdminUser;
}

export async function loginAdmin(email: string, password: string): Promise<AdminUser> {
  const data = await apiPost<LoginResponse>(
    "/auth/login",
    { email, password },
    { auth: false }
  );

  if (!data.user || data.user.role !== "admin") {
    throw new Error("Access denied. This account does not have admin privileges.");
  }

  clearStoredAuth();
  sessionStorage.setItem(TOKEN_KEY, data.token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(data.user));
  return data.user;
}

export function logoutAdmin(): void {
  clearStoredAuth();
}

export function getStoredAdmin(): AdminUser | null {
  let raw = sessionStorage.getItem(USER_KEY);
  if (!raw) {
    const legacy = localStorage.getItem(USER_KEY);
    if (legacy) {
      sessionStorage.setItem(USER_KEY, legacy);
      localStorage.removeItem(USER_KEY);
      raw = legacy;
    }
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AdminUser;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  let token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) {
    const legacy = localStorage.getItem(TOKEN_KEY);
    if (legacy) {
      sessionStorage.setItem(TOKEN_KEY, legacy);
      localStorage.removeItem(TOKEN_KEY);
      token = legacy;
    }
  }
  return token;
}

/** Persists an updated admin profile (e.g. after a settings save) to sessionStorage. */
export function updateStoredAdmin(user: AdminUser): void {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  localStorage.removeItem(USER_KEY);
}

/** Verifies the stored session against GET /api/auth/me and enforces admin role. */
export async function verifyAdminSession(): Promise<AdminUser> {
  const data = await apiGet<MeResponse>("/auth/me");
  if (!data?.user || data.user.role !== "admin") {
    logoutAdmin();
    throw new Error("Access denied. Admin privileges required.");
  }
  updateStoredAdmin(data.user);
  return data.user;
}

export async function changeAdminPassword(currentPassword: string, newPassword: string): Promise<void> {
  const res = await apiPut<{ success: boolean; message: string; token?: string }>("/auth/change-password", {
    currentPassword,
    newPassword,
  });
  if (res?.token) {
    sessionStorage.setItem(TOKEN_KEY, res.token);
    localStorage.removeItem(TOKEN_KEY);
  }
}
