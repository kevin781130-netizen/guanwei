// @vitest-environment jsdom
// AUTH-01 前端自动 Guest 会话引导、刷新保留与关闭清理测试（覆盖 K, L）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import App from '../src/App';
import {
  DEV_GUEST_USERNAME, currentUser, ensureDevGuestSession, sessionToken, authenticateOnline,
} from '../src/utils/userStore';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

beforeEach(() => {
  localStorage.clear();
  window.location.hash = '#/';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AUTH-01 frontend dev guest bootstrap', () => {
  it('K. 开发模式下自动取得 Guest Session、不阻挡首页并跨刷新保留', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/api/users/dev-guest')) {
        return json({
          ok: true,
          guest: true,
          role: 'guest',
          isAdmin: false,
          token: 'g'.repeat(64),
          user: {
            username: DEV_GUEST_USERNAME,
            profile: { birthDate: '1990-06-15', birthTime: '12:00', birthHourIndex: 6, gender: '男', location: null },
            samples: [],
          },
        });
      }
      return json({ list: [] });
    });
    vi.stubGlobal('fetch', fetcher);

    const view1 = render(<App />);
    await waitFor(() => expect(currentUser()?.username).toBe(DEV_GUEST_USERNAME));
    expect(sessionToken()).toBe('g'.repeat(64));
    expect(currentUser()?.profileSaved).toBe(true);
    expect(screen.getAllByText(/觀微知著/).length).toBeGreaterThan(0);

    // 模拟刷新（重新挂载 App）：Guest Session 仍保留
    view1.unmount();
    render(<App />);
    await waitFor(() => expect(currentUser()?.username).toBe(DEV_GUEST_USERNAME));
    expect(sessionToken()).toBe('g'.repeat(64));
  });

  it('L. 关闭开发模式后，前端自动清除残留的 dev_guest 会话，且绝不覆盖正式会员', async () => {
    // 先拿到 Guest 会话
    vi.stubGlobal('fetch', vi.fn(async () => json({
      ok: true,
      guest: true,
      role: 'guest',
      isAdmin: false,
      token: 'g'.repeat(64),
      user: {
        username: DEV_GUEST_USERNAME,
        profile: { birthDate: '1990-06-15', birthTime: '12:00', birthHourIndex: 6, gender: '男', location: null },
        samples: [],
      },
    })));
    expect((await ensureDevGuestSession())?.username).toBe(DEV_GUEST_USERNAME);

    // 后端关闭 DEV_AUTH_BYPASS（返回 403）→ 自动清除旧 dev_guest 会话
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'DEV_AUTH_BYPASS_DISABLED' }, 403)));
    expect(await ensureDevGuestSession()).toBeNull();
    expect(currentUser()).toBeNull();
    expect(sessionToken()).toBe('');

    // 已登录正式会员时，ensureDevGuestSession 绝不覆盖正式会员
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/login')) {
        return json({
          ok: true,
          token: 'm'.repeat(64),
          user: {
            username: 'alice_member',
            profile: { birthDate: '1991-01-01', birthTime: '10:00', birthHourIndex: 5, gender: '女', location: null },
            samples: [],
          },
        });
      }
      return json({ error: 'SHOULD_NOT_CALL' }, 500);
    }));
    expect((await authenticateOnline('login', 'alice_member', 'MemberPass123!')).ok).toBe(true);
    const kept = await ensureDevGuestSession();
    expect(kept?.username).toBe('alice_member');
    expect(sessionToken()).toBe('m'.repeat(64));
  });
});
