import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import {
  ApiService,
  ParticipantState,
  ParticipantTask,
  RosterPerson,
  SantaClue,
  SharedTask,
  errorMessage,
} from '../../core/api.service';
import { Santa } from '../../decor/santa';
import { Holly } from '../../decor/holly';

type Phase = 'idle' | 'loading' | 'opening' | 'revealed';

const CONFETTI = Array.from({ length: 28 }, (_, i) => ({
  x: ((i * 47) % 240) - 120,
  y: -50 - ((i * 29) % 110),
  r: (i * 73) % 360,
  color: ['#c8102e', '#f2c14e', '#1f7a4d', '#ffffff', '#5ec8ff'][i % 5],
  star: i % 3 === 0,
  delay: (i % 7) * 35,
}));

const ORBIT = Array.from({ length: 8 }, (_, i) => ({ angle: i * 45, delay: i * 120 }));
const RISE = [
  { dx: -34, delay: 0, size: 0.9 },
  { dx: 18, delay: 450, size: 1.15 },
  { dx: -8, delay: 900, size: 0.8 },
  { dx: 38, delay: 1350, size: 1 },
  { dx: -24, delay: 1800, size: 1.2 },
  { dx: 6, delay: 2250, size: 0.85 },
];

const LOADING_LINES = [
  'Santa is checking his list…',
  'The elves are wrapping your surprise…',
  'Untying the golden ribbon…',
  'Almost there… 🎁',
];

const MIN_SUSPENSE_MS = 1400;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Component({
  selector: 'app-reveal-page',
  imports: [FormsModule, Santa, Holly, RouterLink, DatePipe],
  templateUrl: './reveal-page.html',
  styleUrl: './reveal-page.scss',
})
export class RevealPage implements OnInit, OnDestroy {
  private api = inject(ApiService);

  // Session & login state
  protected checkingSession = signal(true);
  protected loggedIn = signal(false);
  protected roster = signal<RosterPerson[]>([]);
  protected rosterLoading = signal(false);
  protected selectedUserId = '';
  protected pin = '';
  protected showPin = signal(false);
  protected signingIn = signal(false);
  protected loginError = signal('');

  // Logged-in participant state
  protected me = signal<RosterPerson | null>(null);
  protected assignedChild = signal<RosterPerson | null>(null);
  protected myTask = signal<ParticipantTask | null>(null);
  protected clue = signal<SantaClue | null>(null);

  // Reveal animation state
  protected phase = signal<Phase>('idle');
  protected revealError = signal('');
  protected line = signal(LOADING_LINES[0]);
  protected confetti = CONFETTI;
  protected orbit = ORBIT;
  protected rise = RISE;
  private lineTimer?: ReturnType<typeof setInterval>;

  // Task assignment form state
  protected taskDraft = '';
  protected editingTask = signal(false);
  protected savingTask = signal(false);
  protected taskNotice = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Shared task board state
  protected tasks = signal<SharedTask[]>([]);
  protected tasksLoading = signal(false);
  protected tasksError = signal('');
  protected taskFilter = signal<'all' | 'mine'>('all');
  protected myAssignedTasksCount = computed(() => {
    const myId = this.me()?.id;
    return myId ? this.tasks().filter((t) => t.assigneeId === myId).length : 0;
  });
  protected filteredTasks = computed(() => {
    const all = this.tasks();
    if (this.taskFilter() === 'mine') {
      const myId = this.me()?.id;
      return myId ? all.filter((t) => t.assigneeId === myId) : [];
    }
    return all;
  });

  ngOnInit() {
    void this.initSession();
  }

  ngOnDestroy() {
    clearInterval(this.lineTimer);
  }

  async initSession() {
    this.checkingSession.set(true);
    try {
      const state = await this.api.participantMe();
      this.applyState(state);
      this.loggedIn.set(true);
      void this.loadTasks();
      if (!state.assignedChild) {
        await this.revealChild();
      }
    } catch {
      this.loggedIn.set(false);
      await this.loadRoster();
    } finally {
      this.checkingSession.set(false);
    }
  }

  async loadRoster() {
    this.rosterLoading.set(true);
    try {
      this.roster.set(await this.api.roster());
    } catch {
      this.roster.set([]);
    } finally {
      this.rosterLoading.set(false);
    }
  }

  async login() {
    if (this.signingIn() || !this.selectedUserId || !this.pin.trim()) return;
    this.signingIn.set(true);
    this.loginError.set('');
    try {
      await this.api.participantLogin(this.selectedUserId, this.pin.trim());
      this.pin = '';
      this.showPin.set(false);
      const state = await this.api.participantMe();
      this.applyState(state);
      this.loggedIn.set(true);
      void this.loadTasks();
      if (!state.assignedChild) {
        await this.revealChild();
      }
    } catch (e) {
      this.loginError.set(errorMessage(e));
    } finally {
      this.signingIn.set(false);
    }
  }

  async signOut() {
    try {
      await this.api.participantLogout();
    } finally {
      clearInterval(this.lineTimer);
      this.loggedIn.set(false);
      this.me.set(null);
      this.assignedChild.set(null);
      this.myTask.set(null);
      this.clue.set(null);
      this.tasks.set([]);
      this.phase.set('idle');
      this.revealError.set('');
      this.taskNotice.set(null);
      this.taskDraft = '';
      this.editingTask.set(false);
      await this.loadRoster();
    }
  }

  async revealChild() {
    if (this.phase() === 'loading') return;
    this.revealError.set('');
    this.phase.set('loading');
    this.startLines();
    const suspense = wait(MIN_SUSPENSE_MS);
    try {
      const [state] = await Promise.all([this.api.participantReveal(), suspense]);
      this.applyState(state);
      this.phase.set('opening');
      setTimeout(() => this.phase.set('revealed'), 700);
    } catch (e) {
      await suspense;
      if (this.handleUnauthorized(e)) return;
      this.phase.set('idle');
      this.revealError.set(errorMessage(e));
    } finally {
      clearInterval(this.lineTimer);
    }
  }

  startEditTask() {
    this.taskDraft = this.myTask()?.description ?? '';
    this.taskNotice.set(null);
    this.editingTask.set(true);
  }

  cancelEditTask() {
    this.editingTask.set(false);
    this.taskDraft = '';
    this.taskNotice.set(null);
  }

  async saveTask() {
    const desc = this.taskDraft.trim();
    if (!desc || this.savingTask()) return;
    this.savingTask.set(true);
    this.taskNotice.set(null);
    try {
      const saved = await this.api.saveMyTask(desc);
      const hadTask = !!this.myTask();
      this.myTask.set(saved);
      this.editingTask.set(false);
      this.taskDraft = '';
      this.taskNotice.set({
        kind: 'ok',
        text: hadTask ? 'Task updated on the shared board!' : 'Task assigned and added to the shared board!',
      });
      await this.loadTasks();
    } catch (e) {
      if (!this.handleUnauthorized(e)) {
        this.taskNotice.set({ kind: 'error', text: errorMessage(e) });
      }
    } finally {
      this.savingTask.set(false);
    }
  }

  async removeTask() {
    if (this.savingTask()) return;
    this.savingTask.set(true);
    this.taskNotice.set(null);
    try {
      await this.api.deleteMyTask();
      this.myTask.set(null);
      this.editingTask.set(false);
      this.taskDraft = '';
      this.taskNotice.set({ kind: 'ok', text: 'Your task was removed.' });
      await this.loadTasks();
    } catch (e) {
      if (!this.handleUnauthorized(e)) {
        this.taskNotice.set({ kind: 'error', text: errorMessage(e) });
      }
    } finally {
      this.savingTask.set(false);
    }
  }

  async loadTasks() {
    this.tasksLoading.set(true);
    this.tasksError.set('');
    try {
      this.tasks.set(await this.api.sharedTasks());
    } catch (e) {
      if (!this.handleUnauthorized(e)) {
        this.tasksError.set(errorMessage(e));
      }
    } finally {
      this.tasksLoading.set(false);
    }
  }

  private applyState(state: ParticipantState) {
    this.me.set(state.user);
    this.assignedChild.set(state.assignedChild);
    this.myTask.set(state.myTask);
    this.clue.set(state.clue);
    if (state.assignedChild) {
      this.phase.set('revealed');
    } else {
      this.phase.set('idle');
    }
  }

  private handleUnauthorized(e: unknown): boolean {
    if (e instanceof HttpErrorResponse && e.status === 401) {
      this.loggedIn.set(false);
      this.me.set(null);
      void this.loadRoster();
      return true;
    }
    return false;
  }

  private startLines() {
    let i = 0;
    this.line.set(LOADING_LINES[0]);
    clearInterval(this.lineTimer);
    this.lineTimer = setInterval(() => {
      i = Math.min(i + 1, LOADING_LINES.length - 1);
      this.line.set(LOADING_LINES[i]);
    }, 650);
  }
}
