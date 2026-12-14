import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { ApiService, SantaUser } from '../../../core/api.service';
import { DIALOG_STYLES, dialogError } from './shared';

/** Edit a person's name, PIN, and optional email. Closes with a success message. */
@Component({
  selector: 'app-edit-user-dialog',
  imports: [FormsModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatButtonModule],
  styles: DIALOG_STYLES,
  template: `
    <h2 mat-dialog-title>✏️ Edit {{ data.name }}</h2>
    <form #f="ngForm" (ngSubmit)="save()" novalidate>
      <mat-dialog-content>
        @if (error()) {
          <div class="alert error" role="alert">{{ error() }}</div>
        }
        <div class="stack">
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Name</mat-label>
            <input matInput name="name" [(ngModel)]="name" required maxlength="100" autocomplete="off" cdkFocusInitial />
            <mat-error>Name is required</mat-error>
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Login PIN (4–20 characters)</mat-label>
            <input matInput name="pin" [(ngModel)]="pin" required minlength="4" maxlength="20" autocomplete="off" />
            <mat-error>PIN must be 4–20 characters</mat-error>
          </mat-form-field>
          <mat-form-field appearance="outline" subscriptSizing="dynamic">
            <mat-label>Email (optional)</mat-label>
            <input matInput type="email" name="email" [(ngModel)]="email" email maxlength="254" autocomplete="off" />
            <mat-error>Enter a valid email</mat-error>
          </mat-form-field>
        </div>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>Cancel</button>
        <button mat-flat-button type="submit" [disabled]="f.invalid || saving()">
          {{ saving() ? 'Saving…' : 'Save changes' }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class EditUserDialog {
  private api = inject(ApiService);
  private router = inject(Router);
  private ref = inject<MatDialogRef<EditUserDialog, string>>(MatDialogRef);
  protected data = inject<SantaUser>(MAT_DIALOG_DATA);

  protected name = this.data.name;
  protected pin = this.data.pin ?? '';
  protected email = this.data.email ?? '';
  protected saving = signal(false);
  protected error = signal('');

  async save() {
    const name = this.name.trim();
    const pin = this.pin.trim();
    const email = this.email.trim();
    if (!name || pin.length < 4 || this.saving()) return;
    this.saving.set(true);
    this.error.set('');
    try {
      await this.api.updateUser(this.data.id, { name, pin, email: email || null });
      this.ref.close(`Saved ${name}.`);
    } catch (e) {
      dialogError(e, this.ref, this.router, this.error);
    } finally {
      this.saving.set(false);
    }
  }
}
