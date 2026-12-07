import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import OracleTemplePage from '../src/pages/OracleTemplePage';

const auth = vi.hoisted(() => ({ token: 'owner-token' }));
vi.mock('../src/utils/userStore', () => ({
  currentUser: () => auth.token ? { username: 'oracle-user', samples: [] } : null,
  sessionToken: () => auth.token,
}));

const stage = { artId: 'tarot', artName: '塔罗', role: 'primary', kind: 'event', suitability: true, priority: 1, reason: '主占适配' };
const report = {
  title: '测试神谕报告', overview: '统合观察',
  schoolFindings: [{ artId: 'tarot', artName: '塔罗', role: 'primary', finding: '独立解读', evidence: ['原始牌面'] }],
  agreements: [], disagreements: ['不同象意须保留'],
  advice: [{ action: '观察现实', rationale: '结合实际信息' }],
  conclusion: '象征性结论', disclaimer: '仅供文化娱乐',
};
function run(aiStatus = 'pending') {
  return { id: 'r_test', profileId: 'main', ritualAt: '2026-12-07T00:00:00Z', status: 'completed',
    plan: { question: '我的方向是什么？', domainLabel: '综合', stages: [stage], warnings: [] },
    stages: [{ stage, status: 'completed', resultRaw: { cards: [{ name: '愚者', reversed: false }, { name: '月亮', reversed: true }] }, failureCode: null }],
    blocked: false, canResume: false,
    aiInterpretation: { status: aiStatus, report: aiStatus === 'completed' ? report : null, failureCode: aiStatus === 'failed' ? 'AI_FAILED' : null },
  };
}
function response(ritual: ReturnType<typeof run>) {
  return new Response(JSON.stringify({ ok: true, ritual }), { status: 200 });
}
function open(path = '/oracle') {
  return render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/oracle/:id?" element={<OracleTemplePage />} /></Routes></MemoryRouter>);
}
beforeEach(() => {
  auth.token = 'owner-token';
  sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

describe('ORACLE TEMPLE frontend', () => {
  it('starts one server ritual, then automatically interprets the saved result', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string,string>)['X-Guanwei-Token']).toBe('owner-token');
      if (url.endsWith('/oracle/run')) return response(run());
      if (url.endsWith('/interpret')) return response(run('completed'));
      return response(run());
    });
    vi.stubGlobal('fetch', fetchMock);
    open();
    fireEvent.change(screen.getByLabelText('你想探问什么？'), { target: { value: '我的方向是什么？' } });
    fireEvent.click(screen.getByRole('button', { name: '开启神谕仪式' }));
    await screen.findByText('测试神谕报告');
    expect(fetchMock.mock.calls.map(call => call[0].split('/oracle')[1])).toEqual(['/run', '/runs/r_test', '/runs/r_test/interpret']);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ question: '我的方向是什么？', profileId: 'main', maxStages: 3 });
    expect(body.requestId).toMatch(/^oracle_[a-f0-9]{32}$/);
    expect(body.inputs).toBeUndefined();
    expect(sessionStorage.getItem('guanwei_oracle_pending:oracle-user')).toBeNull();
    expect(screen.getByText('不同象意须保留')).toBeTruthy();
  });

  it('reuses the same request ID after a lost response and page remount', async () => {
    const payloads: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/oracle/run')) {
        payloads.push(String(init?.body));
        if (payloads.length === 1) throw new Error('network lost');
        return response(run());
      }
      return response(run('completed'));
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = open();
    fireEvent.change(screen.getByLabelText('你想探问什么？'), { target: { value: '我的方向是什么？' } });
    fireEvent.click(screen.getByRole('button', { name: '开启神谕仪式' }));
    await screen.findByText('network lost');
    view.unmount();
    open();
    fireEvent.click(screen.getByRole('button', { name: '继续原仪式' }));
    await screen.findByText('测试神谕报告');
    expect(payloads).toHaveLength(2);
    expect(payloads[0]).toBe(payloads[1]);
  });

  it('reopens a saved report without starting any chart or AI call', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => response(run('completed')));
    vi.stubGlobal('fetch', fetchMock);
    open('/oracle/r_test');
    await screen.findByText('测试神谕报告');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');
    expect(screen.getByText('不同象意须保留')).toBeTruthy();
  });

  it('explicitly retries only the AI endpoint after interpretation failure', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => response(url.endsWith('/interpret') ? run('completed') : run('failed')));
    vi.stubGlobal('fetch', fetchMock);
    open('/oracle/r_test');
    const retry = await screen.findByRole('button', { name: '仅重试 AI 解读' });
    await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(retry);
    await screen.findByText('测试神谕报告');
    expect(fetchMock.mock.calls.map(call => call[0].split('/oracle')[1])).toEqual(['/runs/r_test', '/runs/r_test/interpret']);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ retry: true });
  });

  it('requires a session token and does not fetch when logged out', () => {
    auth.token = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    open('/oracle/r_test');
    expect(screen.getByRole('link', { name: '入馆 / 档案' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reveals only saved tarot card names and orientations', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => response(run('completed')));
    vi.stubGlobal('fetch', fetchMock);
    open('/oracle/r_test');
    await screen.findByText('愚者');
    expect(screen.getByText('月亮')).toBeTruthy();
    expect(screen.getByText('正位')).toBeTruthy();
    expect(screen.getByText('逆位')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lists history and opens a saved report using GET only', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/runs?page=')) return new Response(JSON.stringify({ ok: true, page: 1, hasMore: false, items: [{
        id: 'r_test', question: '历史提问', profileId: 'main', ritualAt: '2026-12-07T00:00:00Z',
        schools: ['塔罗'], status: 'completed', aiStatus: 'completed',
      }] }), { status: 200 });
      return response(run('completed'));
    });
    vi.stubGlobal('fetch', fetchMock);
    open('/oracle/history');
    fireEvent.click(await screen.findByRole('link', { name: '历史提问' }));
    await screen.findByText('测试神谕报告');
    expect(fetchMock.mock.calls.map(call => call[1]?.method)).toEqual(['GET', 'GET']);
  });


  it('labels legacy reports as unverified rather than claiming evidence checks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(run('completed'))));
    open('/oracle/r_test');
    expect(await screen.findByText('历史报告：尚未经过新版盘面引用核对。')).toBeTruthy();
  });

  it('displays verified citations without claiming the interpretation is proven', async () => {
    const ref = { artId: 'tarot', field: 'cards.0.name', value: '愚者' };
    const saved = run('completed');
    const payload = { ...saved, aiInterpretation: { ...saved.aiInterpretation, report: { ...report, verification: {
      version: 1, scope: 'citations_only', overview: [ref], schools: [{ artId: 'tarot', refs: [ref] }],
      agreements: [], disagreements: [[ref]], advice: [[ref]], conclusion: [ref],
    } } } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, ritual: payload }), { status: 200 })));
    open('/oracle/r_test');
    expect(await screen.findByText('盘面引用已核对；不代表象意解释或预测已获证实。')).toBeTruthy();
    expect(screen.getAllByText('tarot · cards.0.name = 愚者').length).toBeGreaterThan(0);
  });


  it('requires explicit confirmation to close an interrupted AI report and does not auto-retry', async () => {
    const recovery = { kind: 'interpretation', revision: 'a'.repeat(64) };
    const interrupted = { ...run('running'), recovery };
    const closed = { ...run('failed'), recovery: null,
      aiInterpretation: { status: 'failed', report: null, failureCode: 'AI_INTERRUPTED_UNKNOWN' } };
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => response(url.endsWith('/recover') ? closed : interrupted));
    vi.stubGlobal('fetch', fetchMock);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      open('/oracle/r_test');
      const button = await screen.findByRole('button', { name: '关闭未确认的 AI 解读' });
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(button);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fireEvent.click(button);
      await screen.findByRole('button', { name: '仅重试 AI 解读' });
      expect(fetchMock.mock.calls.map(call => call[0].split('/oracle')[1])).toEqual(['/runs/r_test', '/runs/r_test/recover']);
      expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ ...recovery, confirm: true });
    } finally { confirm.mockRestore(); }
  });

});
