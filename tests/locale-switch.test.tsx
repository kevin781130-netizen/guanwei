// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { Link, MemoryRouter } from 'react-router-dom';
import { LocaleProvider, LOCALE_KEY, matchesChinese, translateText, useLocale } from '../src/i18n/locale';
import SiteNav from '../src/components/SiteNav';
import SongSearchSelect from '../src/components/SongSearchSelect';
import AuthPage from '../src/pages/AuthPage';
import OracleTemplePage from '../src/pages/OracleTemplePage';

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); document.documentElement.lang = 'zh-TW'; });

function Harness() {
  const { locale, setLocale } = useLocale();
  const [text, setText] = useState('简体玩家');
  const [choice, setChoice] = useState('档案');
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <h2>神谕之殿</h2>
    <Link to="/oracle">开启仪式</Link>
    <button onClick={() => setLocale(locale === 'zh-TW' ? 'zh-CN' : 'zh-TW')}>switch</button>
    <label htmlFor="demo-input">名号</label>
    <input id="demo-input" ref={ref} value={text} onChange={event => setText(event.target.value)} placeholder="请输入名号" />
    <button onClick={() => ref.current?.focus()}>focus</button>
    <p translate="no">{text}</p>
    <select aria-label="test-select" value={choice} onChange={event => setChoice(event.target.value)}>
      <option>档案</option><option value="other">其他</option>
    </select>
    <pre>{JSON.stringify({ title: '简体原始数据' })}</pre>
    <p title="登录">已保存档案</p>
    <SongSearchSelect value="" options={[{ value: '广东省', label: '广东省' }]} onChange={() => {}} placeholder="择省" />
  </>;
}

describe('Guanwei presentation locale', () => {
  it('defaults to Taiwanese Traditional and keeps script search compatible', () => {
    expect(translateText('注册登录', 'zh-TW')).toBe('註冊登入');
    expect(translateText('神諭之殿', 'zh-CN')).toBe('神谕之殿');
    expect(matchesChinese('广东省', '廣東')).toBe(true);
  });

  it('switches live, preserves input, canonical option value, raw text, refs and route link', () => {
    render(<LocaleProvider><MemoryRouter><Harness /></MemoryRouter></LocaleProvider>);
    expect(screen.getByRole('heading', { name: '神諭之殿' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '開啟儀式' }).getAttribute('href')).toBe('/oracle');
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.getAttribute('placeholder')).toBe('請輸入名號');
    const select = screen.getByRole('combobox', { name: 'test-select' }) as HTMLSelectElement;
    expect(select.value).toBe('档案');
    expect(select.selectedOptions[0].textContent).toBe('檔案');
    fireEvent.change(input, { target: { value: '自定义问题' } });
    fireEvent.click(screen.getByRole('button', { name: 'focus' }));
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    expect(screen.getByRole('heading', { name: '神谕之殿' })).toBeTruthy();
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input.value).toBe('自定义问题');
    expect(screen.getByText('自定义问题')).toBeTruthy();
    expect(select.value).toBe('档案');
    expect(screen.getByText('{"title":"简体原始数据"}')).toBeTruthy();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem(LOCALE_KEY)).toBe('zh-CN');
  });

  it('persists the language across app reloads and localizes navigation, auth and oracle gate', () => {
    const view = render(<LocaleProvider><MemoryRouter><SiteNav /><AuthPage /><OracleTemplePage /></MemoryRouter></LocaleProvider>);
    expect(screen.getByRole('heading', { name: '觀微入館' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '神諭之殿' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: '語言' }), { target: { value: 'zh-CN' } });
    expect(screen.getByRole('heading', { name: '观微入馆' })).toBeTruthy();
    view.unmount();
    render(<LocaleProvider><MemoryRouter><SiteNav /><AuthPage /></MemoryRouter></LocaleProvider>);
    expect(screen.getByRole('heading', { name: '观微入馆' })).toBeTruthy();
    expect((screen.getByRole('combobox', { name: '语言' }) as HTMLSelectElement).value).toBe('zh-CN');
  });

  it('retains stable original region values when searching with Traditional characters', () => {
    render(<LocaleProvider><MemoryRouter><Harness /></MemoryRouter></LocaleProvider>);
    fireEvent.click(screen.getByRole('button', { name: '擇省' }));
    fireEvent.change(screen.getByPlaceholderText('輸入以搜…'), { target: { value: '廣東' } });
    expect(screen.getByRole('button', { name: '廣東省' })).toBeTruthy();
  });

  it('preserves Taiwanese metaphysics terminology without OpenCC false conversions', () => {
    expect(translateText('一念启占 · 起占 · 占问 · 主占 · 占时', 'zh-TW')).toBe('一念啟占 · 起占 · 占問 · 主占 · 占時');
    expect(translateText('梅开万象，心动即占；同问不三占', 'zh-TW')).toBe('梅開萬象，心動即占；同問不三占');
    expect(translateText('年干 月干 日干 时干 藏干 暗干', 'zh-TW')).toBe('年干 月干 日干 時干 藏干 暗干');
    expect(translateText('地支丑 丑宫 子丑', 'zh-TW')).toBe('地支丑 丑宮 子丑');
  });
});
