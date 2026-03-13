import { graphqlRequest } from './graphql';

export interface User {
  _id: string;
  name: string;
  username: string;
  avatarURL: string;
  email: string;
}

const GET_PROFILE = `
  query GetProfile {
    me { _id name username avatarURL email }
  }
`;

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('zeabur_token');
}

export function setToken(token: string): void {
  localStorage.setItem('zeabur_token', token);
}

export function clearToken(): void {
  localStorage.removeItem('zeabur_token');
}

export async function checkAuth(): Promise<User | null> {
  if (!getToken()) return null;
  try {
    const result = await graphqlRequest<{ me: User }>(GET_PROFILE);
    if (result.errors?.some(e => e.message === 'not logged in')) {
      clearToken();
      return null;
    }
    return result.data?.me ?? null;
  } catch {
    return null;
  }
}
