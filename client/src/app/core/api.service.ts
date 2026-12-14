import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface SantaUser {
  id: string;
  name: string;
  email: string | null;
  pin: string | null;
  /** "Guess who" extras, set by import (no form field yet). */
  funnyTitle: string | null;
  guessQuote: string | null;
  /** _id of the person they gift; null until they reveal. Admin-only. */
  santaKey: string | null;
  gifteeName: string | null;
}

export interface RosterPerson {
  id: string;
  name: string;
}

export interface ParticipantTask {
  id: string;
  description: string;
  updatedAt: string;
}

export interface ParticipantState {
  user: RosterPerson;
  assignedChild: RosterPerson | null;
  myTask: ParticipantTask | null;
  clue: SantaClue | null;
}

export interface SharedTask {
  id: string;
  description: string;
  assigneeId: string;
  assigneeName: string;
  updatedAt: string;
}

export interface AdminTask {
  id: string;
  description: string;
  assignedById: string;
  assignedByName: string;
  assigneeId: string;
  assigneeName: string;
  createdAt: string;
  updatedAt: string;
}

/** A hint about who is buying for you; never their name. drawn=false: nobody has drawn you yet. */
export interface SantaClue {
  drawn: boolean;
  title: string | null;
  quote: string | null;
}

export interface AppSettings {
  showQuoteClue: boolean;
}

export interface SantaKeyChange {
  santaKey: string | null;
  gifteeName: string | null;
}

/** Thin typed wrapper over the REST API. The session cookie is sent automatically (same origin). */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);

  login(username: string, password: string) {
    return firstValueFrom(this.http.post<{ ok: true }>('/api/auth/login', { username, password }));
  }
  logout() {
    return firstValueFrom(this.http.post<void>('/api/auth/logout', {}));
  }
  me() {
    return firstValueFrom(this.http.get<{ ok: true }>('/api/auth/me'));
  }

  users() {
    return firstValueFrom(this.http.get<SantaUser[]>('/api/admin/users'));
  }
  addUser(name: string, email?: string, pin?: string) {
    return firstValueFrom(this.http.post<SantaUser>('/api/admin/users', { name, email, pin }));
  }
  updateUser(id: string, patch: { name?: string; email?: string | null; pin?: string }) {
    return firstValueFrom(this.http.patch<SantaUser>(`/api/admin/users/${id}`, patch));
  }
  deleteUser(id: string) {
    return firstValueFrom(this.http.delete<{ deleted: string }>(`/api/admin/users/${id}`));
  }
  deleteAllUsers(password: string, confirm: string) {
    return firstValueFrom(this.http.post<{ deleted: number }>('/api/admin/users/delete-all', { password, confirm }));
  }
  resetSantaKeys(password: string) {
    return firstValueFrom(this.http.post<{ cleared: number }>('/api/admin/santa-keys/reset', { password }));
  }
  changeSantaKey(id: string, santaKey: string | null, password: string) {
    return firstValueFrom(
      this.http.put<SantaKeyChange>(`/api/admin/users/${id}/santa-key`, { santaKey, password }),
    );
  }
  adminTasks() {
    return firstValueFrom(this.http.get<AdminTask[]>('/api/admin/tasks'));
  }
  deleteAdminTask(id: string) {
    return firstValueFrom(this.http.delete<{ deleted: string }>(`/api/admin/tasks/${id}`));
  }

  roster() {
    return firstValueFrom(this.http.get<RosterPerson[]>('/api/participant/roster'));
  }
  participantLogin(userId: string, pin: string) {
    return firstValueFrom(this.http.post<RosterPerson>('/api/participant/login', { userId, pin }));
  }
  participantLogout() {
    return firstValueFrom(this.http.post<void>('/api/participant/logout', {}));
  }
  participantMe() {
    return firstValueFrom(this.http.get<ParticipantState>('/api/participant/me'));
  }
  participantReveal() {
    return firstValueFrom(this.http.post<ParticipantState>('/api/participant/reveal', {}));
  }
  saveMyTask(description: string) {
    return firstValueFrom(this.http.put<ParticipantTask>('/api/participant/task', { description }));
  }
  deleteMyTask() {
    return firstValueFrom(this.http.delete<void>('/api/participant/task'));
  }
  sharedTasks() {
    return firstValueFrom(this.http.get<SharedTask[]>('/api/tasks'));
  }
  settings() {
    return firstValueFrom(this.http.get<AppSettings>('/api/admin/settings'));
  }
  updateSettings(patch: AppSettings) {
    return firstValueFrom(this.http.put<AppSettings>('/api/admin/settings', patch));
  }
}

/** Turn an HTTP error into a short, friendly message. */
export function errorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    if (err.status === 0) return 'Cannot reach the server. Check your connection and try again.';
    const body = err.error as { error?: unknown } | null;
    if (body && typeof body === 'object' && typeof body.error === 'string') return body.error;
    if (err.status === 429) return 'Too many attempts. Please wait a moment and try again.';
  }
  return 'Something went wrong. Please try again.';
}
