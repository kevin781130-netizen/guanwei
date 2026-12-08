// 术数切换回归：/art/qimen 起局后切到 /art/ziwei，不得崩溃（旧 result 不得传给新术 Result 组件）
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import ModulePage from '../src/pages/ModulePage';
import { register, logout } from '../src/utils/userStore';
import { installDivineFetchMock } from './helpers/divineMock';

// 路由跳转器：真实模拟同一路由组件实例下 artId 变化（挂在 Routes 外层，始终渲染）
function NavBridge({ onNav }: { onNav: (n: (p: string) => void) => void }) {
  const navigate = useNavigate();
  onNav(navigate);
  return null;
}

describe('ModulePage 术数切换稳定性', () => {
  beforeEach(() => { cleanup(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('奇门起局后切换到紫微：同一组件实例，不崩溃且回到待命态', async () => {
    const origFetch = globalThis.fetch;
    const divineMock = installDivineFetchMock(origFetch);
    (globalThis as any).fetch = divineMock;
    let nav: (p: string) => void = () => {};
    try {
      const { container } = render(
        <MemoryRouter initialEntries={['/art/qimen']}>
          <NavBridge onNav={(n) => { nav = n; }} />
          <Routes>
            <Route path="/art/:artId" element={<ModulePage />} />
          </Routes>
        </MemoryRouter>
      );
      // 奇门起局
      const btn = container.querySelector('.btn-divine')!;
      await act(async () => { fireEvent.click(btn); });
      await waitFor(() => expect(container.textContent).toContain('奇门遁甲'), { timeout: 3000 });
      // 确认已有排盘结果
      expect(container.textContent).not.toContain('静候星布');

      // 同一实例内路由跳转：奇门 → 紫微
      await act(async () => { nav('/art/ziwei'); });
      await act(async () => { await new Promise(r => setTimeout(r, 80)); });

      // 不崩溃：无错误占位；回到紫微待命态（静候星布），且不残留奇门结果
      expect(container.textContent).not.toContain('此页一时未应机');
      expect(container.textContent).not.toContain('滞');
      expect(container.textContent).toContain('静候星布');
    } finally {
      (globalThis as any).fetch = origFetch;
    }
  });

  it('已登录完成奇门起局（含真实排盘结果）后直接切到紫微与八字：首帧不触发 TypeError', async () => {
    localStorage.clear();
    const origFetch = globalThis.fetch;
    const divineMock = installDivineFetchMock(origFetch);
    (globalThis as any).fetch = divineMock;
    register('切换测试者', 'testpass123');
    let nav: (p: string) => void = () => {};
    try {
      const { container } = render(
        <MemoryRouter initialEntries={['/art/qimen']}>
          <NavBridge onNav={(n) => { nav = n; }} />
          <Routes>
            <Route path="/art/:artId" element={<ModulePage />} />
          </Routes>
        </MemoryRouter>
      );
      const btn = container.querySelector('.btn-divine')!;
      await act(async () => { fireEvent.click(btn); });
      // 等待真实的奇门排盘结果渲染完成（AI 深度解读卡片出现）
      await waitFor(() => expect(container.textContent).toContain('AI 深度解读'), { timeout: 3000 });

      // 直接切换到紫微：首帧不得把奇门 result 传给 ZiweiResult（否则 Object.keys(r.zwStars) 抛 TypeError）
      await act(async () => { nav('/art/ziwei'); });
      await waitFor(() => expect(container.textContent).toContain('静候星布'), { timeout: 3000 });
      expect(container.textContent).not.toContain('AI 深度解读');

      // 再切换到八字
      await act(async () => { nav('/art/bazi'); });
      await waitFor(() => expect(container.textContent).toContain('静候四柱'), { timeout: 3000 });
    } finally {
      logout();
      localStorage.clear();
      (globalThis as any).fetch = origFetch;
    }
  });
});
