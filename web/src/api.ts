export type Role = 'Admin' | 'PartyChief' | 'DistrictHead' | 'MandalHead' | 'VillageHead';
export type Language = 'en' | 'te';
export type Translate = (english: string, telugu: string) => string;
export const minimumPasswordLength = 8;

export interface Profile {
  displayName: string;
  role: Role;
  districtId?: number | null;
  mandalId?: number | null;
  villageId?: number | null;
  mustChangePassword: boolean;
}

export interface Village {
  id: number;
  name: string;
  teluguName?: string | null;
  district: string;
  mandal: string;
  state: 'Ready' | 'Validating' | 'Finalized' | null;
  round: number;
}

export const roles: Role[] = ['Admin', 'PartyChief', 'DistrictHead', 'MandalHead', 'VillageHead'];

const roleLabels: Record<Role, [string, string]> = {
  Admin: ['Administrator', 'నిర్వాహకుడు'],
  PartyChief: ['Party Chief', 'పార్టీ అధినేత'],
  DistrictHead: ['District Head', 'జిల్లా ప్రధానుడు'],
  MandalHead: ['Mandal Head', 'మండల ప్రధానుడు'],
  VillageHead: ['Village Head', 'గ్రామ ప్రధానుడు'],
};

export function roleName(role: Role, t: Translate) {
  return t(...roleLabels[role]);
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const headers = new Headers();
  const options: RequestInit = { headers, signal };
  if (body !== undefined) {
    options.method = 'POST';
    headers.set('X-Platform-Request', '1');
    if (body instanceof FormData) {
      options.body = body;
    } else {
      headers.set('Content-Type', 'application/json');
      options.body = JSON.stringify(body);
    }
  }

  const response = await fetch(path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { message?: string; errors?: string[] } | null;
    throw new ApiError(response.status, data?.message ?? data?.errors?.[0] ?? 'Request failed.');
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export function errorText(error: unknown, t: Translate) {
  if (error instanceof ApiError) {
    if (error.status === 401) return t('Sign-in failed or your session expired.', 'లాగిన్ విఫలమైంది లేదా సెషన్ గడువు ముగిసింది.');
    if (error.status === 403) return t('Access denied for this action.', 'ఈ చర్యకు అనుమతి లేదు.');
    if (error.status === 404) return t('This record is unavailable.', 'ఈ రికార్డు అందుబాటులో లేదు.');
    if (error.status === 429) return t('Too many attempts. Try again in a minute.', 'చాలా ప్రయత్నాలు జరిగాయి. ఒక నిమిషంలో మళ్లీ ప్రయత్నించండి.');
    return error.message;
  }
  return t('Could not connect to the platform.', 'ప్లాట్‌ఫారమ్‌కు కనెక్ట్ కాలేదు.');
}

export function nameInLanguage(item: { name: string; teluguName?: string | null }, language: Language) {
  return language === 'te' ? item.teluguName || item.name : item.name;
}
