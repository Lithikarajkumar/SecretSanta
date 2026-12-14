import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule, NgForm } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { AdminTask, ApiService, SantaUser, errorMessage } from '../../core/api.service';
import { Holly } from '../../decor/holly';
import { ComponentType } from '@angular/cdk/portal';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatMenuModule } from '@angular/material/menu';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { EditUserDialog } from './dialogs/edit-user-dialog';
import { DeleteUserData, DeleteUserDialog } from './dialogs/delete-user-dialog';
import { SantaKeyData, SantaKeyDialog } from './dialogs/santa-key-dialog';
import { ResetKeysData, ResetKeysDialog } from './dialogs/reset-keys-dialog';
import { DeleteAllData, DeleteAllDialog } from './dialogs/delete-all-dialog';

/** Email bodies use CRLF line breaks, as mailto: (RFC 6068) expects. */
const LINE_BREAK = String.fromCharCode(13, 10);

@Component({
  selector: 'app-admin-page',
  imports: [
    DatePipe,
    FormsModule,
    Holly,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatTableModule,
    MatTooltipModule,
    MatMenuModule,
    MatChipsModule,
    MatProgressBarModule,
    MatSlideToggleModule,
  ],
  templateUrl: './admin-page.html',
  styleUrl: './admin-page.scss',
})
export class AdminPage implements OnInit {
  private api = inject(ApiService);
  private router = inject(Router);

  protected name = '';
  protected pin = '';
  protected email = '';
  protected saving = signal(false);
  protected formError = signal('');
  protected added = signal('');

  protected users = signal<SantaUser[]>([]);
  protected tasks = signal<AdminTask[]>([]);
  protected loading = signal(true);
  protected listError = signal('');
  protected copied = signal<string | null>(null);
  protected refreshing = signal(false);
  /** Rows whose giftee the admin chose to show; everything else stays masked. */
  protected shown = signal<ReadonlySet<string>>(new Set());
  protected readonly columns = ['person', 'pin', 'gifting', 'actions'];
  protected readonly taskColumns = ['assignee', 'description', 'assignedBy', 'taskActions'];
  protected query = signal('');
  protected filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const all = this.users();
    return q ? all.filter((u) => u.name.toLowerCase().includes(q) || (u.email ?? '').includes(q)) : all;
  });
  protected trackById = (_: number, u: SantaUser) => u.id;
  protected trackTaskById = (_: number, t: AdminTask) => t.id;
  protected initials(name: string) {
    const parts = name.trim().split(/\s+/);
    return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  /** Rows whose login PIN is shown; masked by default (screen sharing). */
  protected pinsShown = signal<ReadonlySet<string>>(new Set());
  /** Task rows whose Santa (assigner) is shown; masked by default. */
  protected assignersShown = signal<ReadonlySet<string>>(new Set());
  protected revealedCount = computed(() => this.users().filter((u) => u.santaKey).length);
  private copyTimer?: ReturnType<typeof setTimeout>;

  /** Banner above the table for edit/delete/change results. */
  protected notice = signal<{ kind: 'ok' | 'error'; text: string } | null>(null);
  private dialog = inject(MatDialog);

  ngOnInit() {
    void this.load();
  }

  /** Show each person a clue (funny title and quote) about their own Secret Santa. */
  protected showQuoteClue = signal(false);
  protected savingClue = signal(false);

  async setQuoteClue(on: boolean) {
    this.savingClue.set(true);
    try {
      this.showQuoteClue.set((await this.api.updateSettings({ showQuoteClue: on })).showQuoteClue);
      this.notice.set({ kind: 'ok', text: on ? 'Santa clues are on: people now see their Santa’s title and quote.' : 'Santa clues are off: no clue is shown after revealing.' });
    } catch (e) {
      if (!(await this.handleAuth(e))) this.notice.set({ kind: 'error', text: errorMessage(e) });
    } finally {
      this.savingClue.set(false);
    }
  }

  async load() {
    this.listError.set('');
    try {
      const [users, settings, tasks] = await Promise.all([this.api.users(), this.api.settings(), this.api.adminTasks()]);
      this.users.set(users);
      this.showQuoteClue.set(settings.showQuoteClue);
      this.tasks.set(tasks);
    } catch (e) {
      if (!(await this.handleAuth(e))) this.listError.set(errorMessage(e));
    } finally {
      this.loading.set(false);
    }
  }

  togglePin(id: string) {
    this.pinsShown.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  toggleAssigner(id: string) {
    this.assignersShown.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  toggleAllAssigners() {
    const all = this.tasks();
    if (all.length && this.assignersShown().size === all.length) {
      this.assignersShown.set(new Set());
    } else {
      this.assignersShown.set(new Set(all.map((t) => t.id)));
    }
  }

  async deleteTask(t: AdminTask) {
    if (!window.confirm(`Remove the task assigned to ${t.assigneeName}?`)) return;
    this.notice.set(null);
    try {
      await this.api.deleteAdminTask(t.id);
      this.notice.set({ kind: 'ok', text: `Removed task for ${t.assigneeName}.` });
      await this.load();
    } catch (e) {
      if (!(await this.handleAuth(e))) this.notice.set({ kind: 'error', text: errorMessage(e) });
    }
  }

  toggleShown(id: string) {
    this.shown.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async refresh() {
    this.refreshing.set(true);
    try {
      await this.load();
    } finally {
      this.refreshing.set(false);
    }
  }

  async add(form: NgForm) {
    if (this.saving()) return;
    this.saving.set(true);
    this.formError.set('');
    this.added.set('');
    try {
      const u = await this.api.addUser(
        this.name.trim(),
        this.email.trim() || undefined,
        this.pin.trim() || undefined,
      );
      this.added.set(`${u.name} was added (PIN: ${u.pin}).`);
      form.resetForm();
      this.name = '';
      this.pin = '';
      this.email = '';
      await this.load();
      document.getElementById('name')?.focus();
    } catch (e) {
      if (!(await this.handleAuth(e))) this.formError.set(errorMessage(e));
    } finally {
      this.saving.set(false);
    }
  }

  // ---- Edit / delete / change santaKey (Material dialogs) -------------------
  private openDialog<C>(component: ComponentType<C>, data: unknown) {
    this.notice.set(null);
    const ref = this.dialog.open<C, unknown, string>(component, {
      data,
      width: '30rem',
      maxWidth: 'calc(100vw - 2rem)',
      panelClass: 'santa-dialog',
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    ref.afterClosed().subscribe((msg) => {
      if (!msg) return;
      this.notice.set({ kind: 'ok', text: msg });
      void this.load();
    });
  }

  edit(u: SantaUser) {
    this.openDialog(EditUserDialog, u);
  }

  remove(u: SantaUser) {
    const gifterName = this.users().find((x) => x.santaKey === u.id)?.name ?? null;
    this.openDialog(DeleteUserDialog, { user: u, gifterName } satisfies DeleteUserData);
  }

  deleteAll() {
    this.openDialog(DeleteAllDialog, { total: this.users().length } satisfies DeleteAllData);
  }

  resetAll() {
    this.openDialog(ResetKeysDialog, { revealed: this.revealedCount(), total: this.users().length } satisfies ResetKeysData);
  }

  changeKey(u: SantaUser) {
    this.openDialog(SantaKeyDialog, { user: u, users: this.users() } satisfies SantaKeyData);
  }

  /**
   * Invitation message for one person (login URL + their name + PIN).
   */
  inviteText(u: SantaUser) {
    const first = u.name.trim().split(/\s+/)[0];
    return [
      `Hi ${first},`,
      '',
      "You're part of our Secret Santa this year! 🎅🎁",
      '',
      `Sign in at: ${location.origin}`,
      `Name: ${u.name}`,
      `PIN: ${u.pin ?? ''}`,
      '',
      'After signing in you will see your assigned child, can assign them a secret task, and view everyone’s tasks.',
      'Please keep your PIN and your assigned child a secret! 🤫',
      '',
      'Happy holidays!',
    ].join(LINE_BREAK);
  }

  private invitation(u: SantaUser) {
    return { to: u.email ?? '', subject: '🎅 Your Secret Santa login PIN', body: this.inviteText(u) };
  }

  /** mailto: link: opens the computer's default mail app. */
  mailtoFor(u: SantaUser) {
    const m = this.invitation(u);
    const e = encodeURIComponent;
    return `mailto:${e(m.to)}?subject=${e(m.subject)}&body=${e(m.body)}`;
  }

  /** Gmail compose screen in a new tab, whatever the default mail app is. */
  gmailFor(u: SantaUser) {
    const m = this.invitation(u);
    const e = encodeURIComponent;
    return `https://mail.google.com/mail/?view=cm&fs=1&to=${e(m.to)}&su=${e(m.subject)}&body=${e(m.body)}`;
  }

  async copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for browsers without async clipboard permission.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    this.copied.set(key);
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copied.set(null), 1800);
  }

  async signOut() {
    try {
      await this.api.logout();
    } finally {
      await this.router.navigateByUrl('/');
    }
  }

  /** On 401 (session expired) send the admin to the login page. */
  private async handleAuth(e: unknown): Promise<boolean> {
    if (e instanceof HttpErrorResponse && e.status === 401) {
      await this.router.navigateByUrl('/login');
      return true;
    }
    return false;
  }
}
