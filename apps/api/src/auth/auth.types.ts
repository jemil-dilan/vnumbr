export interface AuthContext {
  userId: string;
  sessionId: string;
  customerId: string | null;
  roles: string[];
  globalRoles: string[];
  transport: 'cookie' | 'bearer';
}

export interface RequestWithAuth {
  auth?: AuthContext;
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

export interface CookieResponse {
  setHeader(name: string, value: string): void;
}
