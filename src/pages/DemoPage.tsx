// 入口 A：公开测试版（无需注册 · 直连正式后端 · 独立隔离访客会话）
// 自动签发/续用短效隔离 demo_guest_* 会话，九术排盘与 Oracle Temple 均经真实后端与 SQLite 持久化；
// 离线/后端不可达时明确标示离线模式并回退本地引擎，绝不伪造持久化或假 AI 结果。
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { baziCalc } from '@core/engine/bazi';
import { ziweiCalc } from '@core/engine/ziwei';
import { astrologyCalc } from '@core/engine/astrology';
import { qimenCalc } from '@core/engine/qimen';
import { meihuaCalc } from '@core/engine/meihua';
import { liuyaoCalc } from '@core/engine/liuyao';
import { liurenCalc } from '@core/engine/liuren';
import { xiaoliurenCalc } from '@core/engine/xiaoliuren';
import { tarotDraw } from '@core/engine/tarot';
import { allTarotSpreads } from '@core/data/tarotSpreads';
import { Solar } from 'lunar-typescript';
import { BaziResult } from '@/components/arts/BaziArt';
import { ZiweiResult } from '@/components/arts/ZiweiArt';
import { AstrologyResult } from '@/components/arts/AstrologyArt';
import { QimenResultView } from '@/components/arts/QimenArt';
import { MeihuaResult } from '@/components/arts/MeihuaArt';
import { LiuyaoResult } from '@/components/arts/LiuyaoArt';
import { LiurenResult } from '@/components/arts/LiurenArt';
import { XiaoliurenResult } from '@/components/arts/XiaoliurenArt';
import { TarotResult } from '@/components/arts/TarotArt';
import ReportView from '@/components/ReportView';
import { apiDivine, aiInterpretStream, downloadReport, type AIReport, type AIInterpretSection } from '@/services/api';
import {
  currentUser, ensureDemoGuestSession, isDemoGuestUser,
  savePrimaryProfileOnline, sessionToken, type User, type UserProfile,
} from '@/utils/userStore';
import Disclaimer from '@/components/Disclaimer';

const DEMO_BIRTH = {
  y: 1988, m: 6, d: 15, hourIndex: 6, time: '12:00',
  gender: '女' as '男' | '女',
  location: { lng: 116.4, lat: 39.9, province: '北京市', city: '北京市', district: '东城区' },
};

const ARTS: { id: string; name: string; glyph: string }[] = [
  { id: 'bazi', name: '四柱八字', glyph: '命' },
  { id: 'ziwei', name: '紫微斗数', glyph: '星' },
  { id: 'astrology', name: '古典星盘', glyph: '穹' },
  { id: 'qimen', name: '奇门遁甲', glyph: '遁' },
  { id: 'meihua', name: '梅花易数', glyph: '梅' },
  { id: 'liuyao', name: '六爻', glyph: '爻' },
  { id: 'liuren', name: '大六壬', glyph: '课' },
  { id: 'xiaoliuren', name: '小六壬', glyph: '掌' },
  { id: 'tarot', name: '塔罗', glyph: '镜' },
];

const RESULT_VIEWS: Record<string, (data: unknown) => React.ReactElement> = {
  bazi: d => <BaziResult data={d as any} />,
  ziwei: d => <ZiweiResult data={d as any} />,
  astrology: d => <AstrologyResult data={d as any} />,
  qimen: d => <QimenResultView data={d as any} />,
  meihua: d => <MeihuaResult data={d as any} />,
  liuyao: d => <LiuyaoResult data={d as any} />,
  liuren: d => <LiurenResult data={d as any} />,
  xiaoliuren: d => <XiaoliurenResult data={d as any} />,
  tarot: d => <TarotResult data={d as any} />,
};

function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n;
}

function parseProfileDefaults(profile?: UserProfile | null) {
  if (!profile?.birthDate) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(profile.birthDate);
  if (!m) return null;
  const hourMatch = /^(\d{1,2}):\d{2}$/.exec(profile.birthTime || '');
  return {
    y: String(Number(m[1])),
    m: String(Number(m[2])),
    d: String(Number(m[3])),
    hour: hourMatch ? String(Number(hourMatch[1])) : String(Math.max(0, Math.min(23, (profile.birthHourIndex ?? 6) * 2))),
    gender: (profile.gender === '男' || profile.gender === '女') ? profile.gender : '女',
  };
}

export default function DemoPage() {
  const initialUser = currentUser();
  const savedDefaults = parseProfileDefaults(initialUser?.profile);
  const [phase, setPhase] = useState<'idle' | 'casting' | 'done'>('idle');
  const [report, setReport] = useState<AIReport | null>(null);
  const [aiSections, setAiSections] = useState<AIInterpretSection[]>([]);
  const [aiStreaming, setAiStreaming] = useState(false);
  const [aiStreamText, setAiStreamText] = useState('');
  const [aiStatusMsg, setAiStatusMsg] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [artId, setArtId] = useState('bazi');
  const [chartResult, setChartResult] = useState<unknown>(null);
  const [divineId, setDivineId] = useState<string>('');
  const [backendMode, setBackendMode] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [sessionUser, setSessionUser] = useState<User | null>(initialUser);
  const [sessionNote, setSessionNote] = useState('');

  // 演示输入：保留原始字串，允许清空后重新输入，不在编辑时回填默认值
  const [yearInput, setYearInput] = useState(savedDefaults?.y ?? String(DEMO_BIRTH.y));
  const [monthInput, setMonthInput] = useState(savedDefaults?.m ?? String(DEMO_BIRTH.m));
  const [dayInput, setDayInput] = useState(savedDefaults?.d ?? String(DEMO_BIRTH.d));
  const [hourInput, setHourInput] = useState(savedDefaults?.hour ?? '12');
  const [gender, setGender] = useState<'男' | '女'>(savedDefaults?.gender ?? DEMO_BIRTH.gender);
  const [inputError, setInputError] = useState('');
  const [n1, setN1] = useState(3);
  const [n2, setN2] = useState(5);
  const [n3, setN3] = useState(7);

  // 进入公开测试入口时自动建立/续用后端 Demo Guest 会话（若已是正式会员则保留不覆盖）
  useEffect(() => {
    const controller = new AbortController();
    ensureDemoGuestSession({ signal: controller.signal }).then(res => {
      if (controller.signal.aborted) return;
      if (res.ok && res.user) {
        setSessionUser(res.user);
        setBackendMode('online');
        setSessionNote('');
        const synced = parseProfileDefaults(res.user.profile);
        if (synced && !savedDefaults) {
          setYearInput(synced.y);
          setMonthInput(synced.m);
          setDayInput(synced.d);
          setHourInput(synced.hour);
          setGender(synced.gender);
        }
      } else {
        setBackendMode('offline');
        setSessionNote(res.message || '目前为离线本地排盘模式（尚未连接后端）');
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setBackendMode('offline');
        setSessionNote('目前为离线本地排盘模式（尚未连接后端）');
      }
    });
    return () => controller.abort();
  }, []);

  const y = Number(yearInput);
  const m = Number(monthInput);
  const d = Number(dayInput);
  const hour = Number(hourInput);
  const hourIndex = Math.floor((((hour % 24) + 1) % 24) / 2);
  const birthTime = `${pad2(Math.max(0, Math.min(23, Number.isFinite(hour) ? hour : 12)))}:00`;
  const birth = { ...DEMO_BIRTH, y, m, d, gender, hourIndex, time: birthTime };

  const buildProfile = (): UserProfile => ({
    birthDate: `${y}-${pad2(m)}-${pad2(d)}`,
    birthTime,
    birthHourIndex: hourIndex,
    gender,
    location: DEMO_BIRTH.location,
  });

  const buildBackendInputs = (id: string): Record<string, unknown> => {
    const dt = new Date(y, m - 1, d, hour, 0);
    switch (id) {
      case 'bazi':
        return { y, m, d, hourIndex, time: birthTime, gender, location: DEMO_BIRTH.location };
      case 'ziwei': {
        const lunar = Solar.fromYmd(y, m, d).getLunar();
        return {
          ganzhi: lunar.getYearInGanZhi(),
          month: Math.abs(lunar.getMonth()),
          day: lunar.getDay(),
          hour: hourIndex,
          time: birthTime,
          location: DEMO_BIRTH.location,
          gender,
          birthYear: y,
          solarDate: [y, m, d],
        };
      }
      case 'astrology':
        return { y, m, d, hour, min: 0, lng: DEMO_BIRTH.location.lng, lat: DEMO_BIRTH.location.lat };
      case 'qimen':
        return { datetime: dt.toISOString() };
      case 'meihua':
        return { mode: 'num', n1, n2, n3, now: dt.toISOString() };
      case 'liuyao':
        return { datetime: dt.toISOString() };
      case 'liuren':
        return { datetime: dt.toISOString() };
      case 'xiaoliuren': {
        const xl = Solar.fromYmd(y, m, d).getLunar();
        return { mode: 'time', m: Math.abs(xl.getMonth()), d: xl.getDay(), h: hourIndex, n1, n2, n3 };
      }
      case 'tarot':
        return { spread: 'three', n: 3 };
      default:
        return {};
    }
  };

  const buildLocalCalc = (id: string): (() => unknown) => {
    switch (id) {
      case 'bazi': return () => baziCalc(birth);
      case 'ziwei': return () => {
        const lunar = Solar.fromYmd(birth.y, birth.m, birth.d).getLunar();
        return ziweiCalc({ ganzhi: lunar.getYearInGanZhi(), month: Math.abs(lunar.getMonth()), day: lunar.getDay(), hour: birth.hourIndex, time: birth.time, location: birth.location, gender: birth.gender, birthYear: birth.y, solarDate: [birth.y, birth.m, birth.d] });
      };
      case 'astrology': return () => astrologyCalc(birth.y, birth.m, birth.d, hour, 0, birth.location.lng, birth.location.lat);
      case 'qimen': return () => qimenCalc({ datetime: new Date(y, m - 1, d, hour, 0) });
      case 'meihua': return () => meihuaCalc({ mode: 'num', n1, n2, n3, now: new Date() } as any);
      case 'liuyao': return () => liuyaoCalc(undefined, { y, m, d });
      case 'liuren': return () => liurenCalc(new Date(y, m - 1, d, hour, 0));
      case 'xiaoliuren': {
        const xl = Solar.fromYmd(y, m, d).getLunar();
        return () => xiaoliurenCalc('time', Math.abs(xl.getMonth()), xl.getDay(), hourIndex, n1, n2, n3);
      }
      case 'tarot': return () => {
        const spread = allTarotSpreads().find((x: any) => x.id === 'three') || allTarotSpreads()[0];
        return { spread, cards: tarotDraw(3) };
      };
      default: return () => null;
    }
  };

  const prevArtRef = useRef(artId);
  useEffect(() => {
    if (prevArtRef.current !== artId) {
      prevArtRef.current = artId;
      setPhase('idle');
      setReport(null);
      setAiSections([]);
      setAiStreamText('');
      setAiStatusMsg('');
      setChartResult(null);
      setDivineId('');
      setShowRaw(false);
    }
  }, [artId]);

  const reset = () => {
    setPhase('idle');
    setReport(null);
    setAiSections([]);
    setAiStreamText('');
    setAiStatusMsg('');
    setChartResult(null);
    setDivineId('');
    setShowRaw(false);
  };

  const validateInputs = (): boolean => {
    const parsedDate = new Date(y, m - 1, d);
    const validDate =
      yearInput.trim() !== '' && Number.isInteger(y) && y >= 1900 && y <= 2100 &&
      monthInput.trim() !== '' && Number.isInteger(m) && m >= 1 && m <= 12 &&
      dayInput.trim() !== '' && Number.isInteger(d) && d >= 1 && d <= 31 &&
      parsedDate.getFullYear() === y && parsedDate.getMonth() === m - 1 && parsedDate.getDate() === d;
    const validHour = hourInput.trim() !== '' && Number.isInteger(hour) && hour >= 0 && hour <= 23;
    if (!validDate || !validHour) {
      setInputError('请输入有效日期（1900–2100）与 0–23 时的时间。');
      return false;
    }
    setInputError('');
    return true;
  };

  const start = async () => {
    if (!validateInputs()) return;
    setPhase('casting');
    setReport(null);
    setAiSections([]);
    setAiStreamText('');
    setAiStatusMsg('');
    setChartResult(null);
    setDivineId('');

    const profile = buildProfile();
    const inputs = buildBackendInputs(artId);
    try {
      let activeUser = sessionUser;
      if (!activeUser || !sessionToken()) {
        const res = await ensureDemoGuestSession({ profile });
        if (res.ok && res.user) {
          activeUser = res.user;
          setSessionUser(res.user);
          setBackendMode('online');
          setSessionNote('');
        }
      }
      if (activeUser && sessionToken()) {
        // 同步出生档案至真实后端 SQLite，确保 Oracle Temple 与历史记录一致
        const profRes = await savePrimaryProfileOnline(profile);
        if (profRes.ok && profRes.user) setSessionUser(profRes.user);
        const div = await apiDivine(activeUser.username, artId, inputs, profile, `公开测试·${ARTS.find(a => a.id === artId)?.name || artId}`);
        setChartResult(div.resultRaw);
        setDivineId(div.divineId);
        setBackendMode('online');
        setPhase('done');
        return;
      }
    } catch (e: any) {
      setBackendMode('offline');
      setSessionNote(e?.message || '后端暂不可达，已切换为本地排盘（未入库）');
    }

    // 后端不可达时回退本地引擎（明确标示离线，不伪造入库）
    try {
      setChartResult(buildLocalCalc(artId)());
    } catch (e) {
      console.error('本地排盘失败', e);
    }
    setPhase('done');
  };

  const runLiveAiStream = async () => {
    if (!divineId || !sessionUser || aiStreaming) return;
    setAiStreaming(true);
    setAiStreamText('');
    setAiStatusMsg('');
    setReport(null);
    setAiSections([]);
    const profile = buildProfile();
    await aiInterpretStream(
      {
        artId,
        divineId,
        username: sessionUser.username,
        question: '请就本次排盘给出整体洞察与行动建议',
        profile,
        inputs: buildBackendInputs(artId),
      },
      char => setAiStreamText(prev => prev + char),
      (sections, _full, rep) => {
        setAiStreaming(false);
        if (rep) setReport(rep);
        if (sections.length) setAiSections(sections);
      },
      (code, message) => {
        setAiStreaming(false);
        setAiStatusMsg(`${code}: ${message}`);
      },
    );
  };

  const currentArtName = ARTS.find(a => a.id === artId)?.name || artId;

  return (
    <div className="wrap" style={{ paddingTop: 'var(--sp-6)' }}>
      <section className="module-hero compact">
        <div className="wrap">
          <div className="mh-row">
            <Link className="back-link" to="/">‹ 返册页</Link>
            <h2 className="module-title"><span className="cn">公开测试版</span><span className="mh-sub">入口 A · 无需注册 · 直连正式后端</span></h2>
            <p className="mh-kicker">独立隔离访客会话，支持九术排盘、SQLite 历史保存与神谕之殿体验</p>
          </div>
        </div>
      </section>

      <div className="wrap" style={{ marginTop: 'var(--sp-4)' }}>
        {/* 后端与隔离会话状态栏 */}
        <div className="result-card" style={{ padding: 'var(--sp-3) var(--sp-4)', marginBottom: 'var(--sp-3)', display: 'flex', flexWrap: 'wrap', gap: '.75rem', alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="tiny">
            {backendMode === 'online' && sessionUser ? (
              <>
                <span className="tag-cool" style={{ marginRight: '.5rem' }}>后端已连线</span>
                <span>
                  {isDemoGuestUser(sessionUser)
                    ? `公开测试隔离会话（${sessionUser.username}）· 数据已与正式会员隔离并写入 SQLite`
                    : `当前以正式会员（${sessionUser.username}）身份体验`}
                </span>
              </>
            ) : backendMode === 'connecting' ? (
              <span className="muted">正在建立后端公开测试隔离会话…</span>
            ) : (
              <>
                <span className="pill hot" style={{ marginRight: '.5rem' }}>离线模式</span>
                <span className="muted">{sessionNote || '尚未连接后端（仅本地排盘，不写入数据库）'}</span>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
            {backendMode === 'online' && (
              <>
                <Link className="btn-seal btn-ghost" style={{ fontSize: '.78rem', padding: '.3rem .9rem', textDecoration: 'none' }} to="/oracle">进入神谕之殿 →</Link>
                <Link className="btn-seal btn-ghost" style={{ fontSize: '.78rem', padding: '.3rem .9rem', textDecoration: 'none' }} to="/history">查看历史记录</Link>
              </>
            )}
            <Link className="btn-seal btn-ghost" style={{ fontSize: '.78rem', padding: '.3rem .9rem', textDecoration: 'none' }} to="/auth">入口 B：正式会员版</Link>
          </div>
        </div>

        {phase === 'idle' && (
          <div className="result-card" style={{ padding: 'var(--sp-5)' }}>
            <p style={{ fontSize: '1.05rem', marginBottom: 'var(--sp-2)' }}>选一种术数，填入生辰日期时刻，点击即可通过正式后端排盘并写入隔离测试历史，亦可直接前往神谕之殿开启多流派仪式。</p>
            <p className="tiny muted" style={{ marginBottom: 'var(--sp-2)' }}>命盘类（八字/紫微/星盘）用下面日期时刻排盘；占问类（奇门/六壬/小六壬）用该时刻起例；梅花可用报数起卦</p>
            <p className="tiny muted" style={{ marginBottom: 'var(--sp-3)' }}>三步即用：① 选术数 → ② 填生辰（自动同步至测试档案）→ ③ 点「開始體驗」看结果</p>
            <div className="art-picker" style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem', marginBottom: 'var(--sp-4)' }}>
              {ARTS.map(a => (
                <button key={a.id} onClick={() => setArtId(a.id)}
                  className={'btn-seal btn-ghost' + (a.id === artId ? ' art-active' : '')}
                  style={{ fontSize: '.85rem', padding: '.45rem 1rem', borderColor: a.id === artId ? 'var(--celadon-deep)' : undefined, color: a.id === artId ? 'var(--celadon-deep)' : undefined }}>
                  {a.glyph} {a.name}
                </button>
              ))}
            </div>
            {/* 生辰输入表单：日期/时刻/性别/报数 */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'center', marginBottom: 'var(--sp-4)', padding: 'var(--sp-3)', border: '1px dashed var(--line-soft)', borderRadius: 'var(--r-sm)' }}>
              <label className="tiny muted">日期
                <input className="input-line demo-year-input" type="number" inputMode="numeric" style={{ width: 76, marginLeft: '.4rem' }} value={yearInput} min={1900} max={2100} onChange={e => { setYearInput(e.target.value); setInputError(''); }} />
                <span className="tiny muted" style={{ margin: '0 .2rem' }}>/</span>
                <input className="input-line demo-month-input" type="number" inputMode="numeric" style={{ width: 48 }} value={monthInput} min={1} max={12} onChange={e => { setMonthInput(e.target.value); setInputError(''); }} />
                <span className="tiny muted" style={{ margin: '0 .2rem' }}>/</span>
                <input className="input-line demo-day-input" type="number" inputMode="numeric" style={{ width: 48 }} value={dayInput} min={1} max={31} onChange={e => { setDayInput(e.target.value); setInputError(''); }} />
              </label>
              <label className="tiny muted">时刻
                <input className="input-line demo-hour-input" type="number" inputMode="numeric" style={{ width: 58, marginLeft: '.4rem' }} value={hourInput} min={0} max={23} onChange={e => { setHourInput(e.target.value); setInputError(''); }} />
                <span className="tiny muted" style={{ marginLeft: '.3rem' }}>时（24 小时制）</span>
              </label>
              <label className="tiny muted">性别
                <select className="input-line demo-gender-select" style={{ marginLeft: '.4rem' }} value={gender} onChange={e => setGender(e.target.value === '男' ? '男' : '女')}>
                  <option value="女">女</option>
                  <option value="男">男</option>
                </select>
              </label>
              {artId === 'meihua' && (
                <label className="tiny muted">报数
                  <input className="input-line" type="number" style={{ width: 46, marginLeft: '.4rem' }} value={n1} min={1} max={9} onChange={e => setN1(Number(e.target.value) || 3)} />
                  <input className="input-line" type="number" style={{ width: 46, marginLeft: '.3rem' }} value={n2} min={1} max={9} onChange={e => setN2(Number(e.target.value) || 5)} />
                  <input className="input-line" type="number" style={{ width: 46, marginLeft: '.3rem' }} value={n3} min={1} max={9} onChange={e => setN3(Number(e.target.value) || 7)} />
                </label>
              )}
            </div>
            {inputError && <p role="alert" className="tiny" style={{ color: 'var(--danger, #a33)', marginTop: '-.8rem', marginBottom: 'var(--sp-3)' }}>{inputError}</p>}
            <button className="btn-seal" style={{ fontSize: '1rem', padding: '.7rem 2.2rem' }} onClick={start}>開 始 體 驗</button>
          </div>
        )}

        {phase === 'casting' && (
          <div className="result-card" style={{ textAlign: 'center', padding: 'var(--sp-6)' }}>
            <div className="casting-ring"><div className="casting-glyph" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-zm)', fontSize: '1.6rem', color: 'var(--celadon-deep)' }}>演</div></div>
            <p>后端排盘推演与入库中…</p>
          </div>
        )}

        {phase === 'done' && (
          <>
            <div className="altar-result stagger">
              {divineId && (
                <div className="result-card" style={{ padding: 'var(--sp-3) var(--sp-4)', marginBottom: 'var(--sp-3)' }}>
                  <p className="tiny">
                    <span className="tag-cool" style={{ marginRight: '.5rem' }}>已写入 SQLite</span>
                    排盘记录编号：<code translate="no">{divineId}</code>（刷新页面后仍可在历史记录中查看）
                  </p>
                </div>
              )}
              {chartResult ? RESULT_VIEWS[artId]?.(chartResult) : null}

              {(aiStreaming || aiStreamText || report || aiSections.length > 0 || aiStatusMsg) && (
                <div className="result-card mt-3">
                  <h3>AI 实时解读（SSE）</h3>
                  {aiStreaming && <p className="tiny muted">正在串流接收后端 AI 解读…</p>}
                  {aiStreamText && !report && (
                    <pre style={{ whiteSpace: 'pre-wrap', fontSize: '.9rem', lineHeight: 1.7 }}>{aiStreamText}</pre>
                  )}
                  {report && (
                    <ReportView report={report} artName={currentArtName} onExport={() => downloadReport(report, currentArtName, '公开测试排盘解读')} />
                  )}
                  {!report && aiSections.length > 0 && aiSections.map((s, idx) => (
                    <div key={idx} style={{ marginTop: '.6rem' }}>
                      <h4>{s.title}</h4>
                      <p>{s.content}</p>
                    </div>
                  ))}
                  {aiStatusMsg && <p role="status" className="tiny muted" style={{ marginTop: '.5rem' }}>{aiStatusMsg}</p>}
                </div>
              )}

              <div className="btn-row mt-3 no-print">
                <button className="btn-seal btn-ghost" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem' }} onClick={reset}>重 新 演 示</button>
                {divineId && (
                  <button className="btn-seal" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem' }} disabled={aiStreaming} onClick={runLiveAiStream}>
                    {aiStreaming ? 'AI 串流中…' : 'AI 实时解读（SSE）'}
                  </button>
                )}
                {backendMode === 'online' && (
                  <Link className="btn-seal btn-ghost" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem', textDecoration: 'none' }} to="/oracle">前往神谕之殿（多流派 + NPC）→</Link>
                )}
                {backendMode === 'online' && (
                  <Link className="btn-seal btn-ghost" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem', textDecoration: 'none' }} to="/history">查看历史记录</Link>
                )}
                <button className="btn-seal btn-ghost" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem' }} onClick={() => setShowRaw(v => !v)}>{showRaw ? '隐 藏' : '查 看'}数据（开发者）</button>
                <Link className="btn-seal btn-ghost" style={{ fontSize: '.9rem', padding: '.5rem 1.4rem', textDecoration: 'none' }} to="/auth">切换正式会员版 →</Link>
              </div>
              {showRaw && chartResult !== null && (
                <pre style={{ fontSize: '.68rem', lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: 'rgba(251,249,243,.6)', border: '1px solid var(--line-soft)', borderRadius: 'var(--r-sm)', padding: 'var(--sp-3)', marginTop: 'var(--sp-3)' }}>{JSON.stringify(chartResult, null, 1).slice(0, 4000)}</pre>
              )}
            </div>
            <Disclaimer />
          </>
        )}
      </div>
    </div>
  );
}
