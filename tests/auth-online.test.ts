// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticateOnline, currentUser, logout, savePrimaryProfileOnline, sessionToken } from '../src/utils/userStore';

const profile = { birthDate: '2001-02-03', birthTime: '08:30', birthHourIndex: 4, gender: '女' as const, location: null };
const ok = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const session = (username: string, saved: unknown = {}) => ok({ ok: true, token: 'server-token', user: { username, profile: saved, samples: [] } });

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('server-authoritative registration and profile onboarding', () => {
  it('rejects short registration passwords before dispatch', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect((await authenticateOnline('register', '玩家', '1234567')).ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(currentUser()).toBeNull();
  });

  it('does not create a successful local account while registration is pending or rejected', async () => {
    let release!: (value: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
    vi.stubGlobal('fetch', fetcher);
    const pending = authenticateOnline('register', '玩家', 'secret123');
    expect(currentUser()).toBeNull();
    expect(sessionToken()).toBe('');
    release(new Response(JSON.stringify({ error: '此名号已有人用' }), { status: 400 }));
    expect(await pending).toMatchObject({ ok: false, message: '此名号已有人用' });
    expect(currentUser()).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uses the registration endpoint directly and waits for a real token without sending a fabricated profile', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => session('玩家'));
    vi.stubGlobal('fetch', fetcher);
    expect((await authenticateOnline('register', '玩家', 'secret123')).ok).toBe(true);
    expect(fetcher.mock.calls[0][0]).toBe('/api/users/register');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ username: '玩家', password: 'secret123' });
    expect(sessionToken()).toBe('server-token');
    expect(currentUser()).toMatchObject({ username: '玩家', profileSaved: false, passHash: '' });
  });

  it('logs in from a fresh browser, restores the confirmed profile and does not register on login failure', async () => {
    const fetcher = vi.fn(async () => session('玩家', profile));
    vi.stubGlobal('fetch', fetcher);
    expect((await authenticateOnline('login', '玩家', 'secret123')).ok).toBe(true);
    expect(currentUser()).toMatchObject({ profileSaved: true, profile });
    logout();
    fetcher.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect((await authenticateOnline('login', '玩家', 'wrong')).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(currentUser()).toBeNull();
  });

  it('keeps an incomplete profile unconfirmed until the authenticated PUT succeeds', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => session('玩家'));
    vi.stubGlobal('fetch', fetcher);
    await authenticateOnline('register', '玩家', 'secret123');
    fetcher.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect((await savePrimaryProfileOnline(profile)).ok).toBe(false);
    expect(currentUser()?.profileSaved).toBe(false);
    fetcher.mockResolvedValueOnce(ok({ ok: true, profile }));
    expect((await savePrimaryProfileOnline(profile)).ok).toBe(true);
    expect(currentUser()).toMatchObject({ profileSaved: true, profile });
    expect(fetcher.mock.calls[2][0]).toBe('/api/users/' + encodeURIComponent('玩家') + '/profile');
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({ 'X-Guanwei-Token': 'server-token' });
  });

  it('discards an aborted login response instead of installing a token', async () => {
    const controller = new AbortController();
    let release!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
    const pending = authenticateOnline('login', '玩家', 'secret123', controller.signal);
    controller.abort();
    release(session('玩家'));
    expect((await pending).ok).toBe(false);
    expect(sessionToken()).toBe('');
  });

  it('fails closed when a success response lacks its token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ ok: true, user: { username: '玩家', profile } })));
    expect((await authenticateOnline('login', '玩家', 'secret123')).ok).toBe(false);
    expect(currentUser()).toBeNull();
  });
});
