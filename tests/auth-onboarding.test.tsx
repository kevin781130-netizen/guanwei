// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AuthPage from '../src/pages/AuthPage';
import ModulePage from '../src/pages/ModulePage';
import { authenticateOnline, currentUser, sessionToken } from '../src/utils/userStore';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('first registration onboarding', () => {
  it('displays backend rejection and opens profile only after the server accepts registration', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/register')) return json({ error: '此名号已有人用' }, 400);
      if (url.endsWith('/profile') && init?.method === 'PUT') return json({ ok: true, profile: JSON.parse(String(init.body)).profile });
      if (url.includes('/divine')) return json({ list: [] });
      return json({ records: [] });
    });
    vi.stubGlobal('fetch', fetcher);
    render(<MemoryRouter initialEntries={['/auth']}><AuthPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('名号'), { target: { value: '测试玩家' } });
    fireEvent.change(screen.getByLabelText('密语'), { target: { value: 'test-password123' } });
    fireEvent.click(screen.getByRole('button', { name: '入 馆' }));
    expect((await screen.findByRole('alert')).textContent).toContain('此名号已有人用');
    expect(currentUser()).toBeNull();
    fetcher.mockResolvedValueOnce(json({ ok: true, token: 'owner-token', user: { username: '测试玩家', profile: {}, samples: [] } }));
    fireEvent.click(screen.getByRole('button', { name: '入 馆' }));
    await screen.findByRole('button', { name: '存 档 完 成' });
    expect(sessionToken()).toBe('owner-token');
    expect(currentUser()?.profileSaved).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '存 档 完 成' }));
    await waitFor(() => expect(currentUser()?.profileSaved).toBe(true));
    expect(fetcher.mock.calls.find(([url, init]) => url.endsWith('/profile') && init?.method === 'PUT')?.[1]?.headers)
      .toMatchObject({ 'X-Guanwei-Token': 'owner-token' });
  });

  it('does not enter natal charts until a new online account has confirmed birth data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ok: true, token: 'owner-token', user: { username: '测试玩家', profile: {}, samples: [] } })));
    expect((await authenticateOnline('register', '测试玩家', 'test-password123')).ok).toBe(true);
    for (const art of ['bazi', 'ziwei', 'astrology']) {
      const view = render(<MemoryRouter initialEntries={['/art/' + art]}><Routes><Route path="/art/:artId" element={<ModulePage />} /></Routes></MemoryRouter>);
      expect(screen.getByRole('heading', { name: '请先完成主档案' })).toBeTruthy();
      expect(screen.getByRole('link', { name: '前往主档案' }).getAttribute('href')).toBe('/auth');
      view.unmount();
    }
  });
});
