import { Routes } from '@angular/router';
import { adminGuard } from './core/auth.guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    title: 'Secret Santa',
    loadComponent: () => import('./pages/reveal/reveal-page').then((m) => m.RevealPage),
  },
  {
    path: 'login',
    title: 'Admin sign-in · Secret Santa',
    loadComponent: () => import('./pages/login/login-page').then((m) => m.LoginPage),
  },
  {
    path: 'admin',
    title: 'Admin · Secret Santa',
    canActivate: [adminGuard],
    loadComponent: () => import('./pages/admin/admin-page').then((m) => m.AdminPage),
  },
  { path: '**', redirectTo: '' },
];
