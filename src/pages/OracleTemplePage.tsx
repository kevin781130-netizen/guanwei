import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { currentUser, sessionToken, type User } from '@/utils/userStore';
import { apiOracle, OracleApiError, type OracleRun, type OracleRunRequest } from '@/services/api';
import OracleReportView from '@/components/OracleReportView';
import OracleHistory from '@/components/OracleHistory';
import OracleStageReveal from '@/components/OracleStageReveal';
import OracleNpcPanel from '@/components/OracleNpcPanel';
import './oracle.css';

const statusLabel = { pending: '尚未执行', running: '处理中／等待确认', completed: '已完成', failed: '失败', no_stages: '无适配术数' };
const roleLabel = { primary: '主占', cross_check: '交叉参照', natal_context: '命盘背景' };
const errorText = (error: unknown) => error instanceof Error ? error.message : '仪式请求失败，请查询原记录。';

function pendingKey(username: string) { return 'guanwei_oracle_pending:' + username; }
function readPending(username: string): OracleRunRequest | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey(username)) || 'null');
    if (value && typeof value.question === 'string' && typeof value.profileId === 'string'
      && typeof value.requestId === 'string' && Number.isInteger(value.maxStages)
      && value.maxStages >= 1 && value.maxStages <= 3) return value;
  } catch { /* no recoverable local draft */ }
  return null;
}
function newRequestId() {
  return 'oracle_' + Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

export default function OracleTemplePage() {
  const user = currentUser();
  const token = sessionToken();
  const { id } = useParams();
  if (!user || !token) return (
    <section className="oracle-temple"><div className="oracle-shell">
      <h1>神谕之殿</h1><p>请先入馆并取得服务端登录凭据，才能开启或读取仪式。</p>
      <Link className="oracle-button" to="/auth">入馆 / 档案</Link>
    </div></section>
  );
  // 切换账号或仪式时丢弃当前视图状态，防止旧报告串入新账号。
  return <section className="oracle-temple"><div className="oracle-shell">
    <header className="oracle-heading"><span aria-hidden="true">✦</span><p>ORACLE TEMPLE · 九术合参</p><h1>神谕之殿</h1></header>
    <div className="oracle-actions oracle-directory"><Link to="/oracle">开启新仪式</Link><Link to="/oracle/history">仪式典藏</Link></div>
    {id === 'history' ? <OracleHistory key={user.username + ':' + token} token={token} /> : id ? <OracleDetail key={user.username + ':' + id} id={id} token={token} /> : <OracleStart key={user.username} user={user} token={token} />}
  </div></section>;
}

function OracleStart({ user, token }: { user: User; token: string }) {
  const navigate = useNavigate();
  const [pending, setPending] = useState(() => readPending(user.username));
  const [question, setQuestion] = useState(pending?.question || '');
  const [profileId, setProfileId] = useState(pending?.profileId || 'main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function start(event: FormEvent) {
    event.preventDefault();
    if (lock.current || (!pending && !question.trim())) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const input = pending || { question: question.trim(), profileId, maxStages: 3, requestId: newRequestId() };
      // 写入本次操作后才发起请求：即使响应丢失，刷新后仍使用同一请求编号。
      sessionStorage.setItem(pendingKey(user.username), JSON.stringify(input));
      setPending(input);
      const run = await apiOracle.run(token, input);
      sessionStorage.removeItem(pendingKey(user.username));
      if (mounted.current) navigate('/oracle/' + encodeURIComponent(run.id), { replace: true, state: { autoInterpret: true } });
    } catch (e) {
      if (e instanceof OracleApiError && [400, 404, 409].includes(e.status)) {
        sessionStorage.removeItem(pendingKey(user.username));
        if (mounted.current) setPending(null);
      }
      if (mounted.current) setError(errorText(e));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return <form className="oracle-panel oracle-form" onSubmit={start}>
    <h2>一念启占</h2>
    <label htmlFor="oracle-question">你想探问什么？</label>
    <textarea id="oracle-question" rows={4} maxLength={300} required value={question} disabled={busy || !!pending} onChange={e => setQuestion(e.target.value)} placeholder="写下此刻最想厘清的问题…" />
    <label htmlFor="oracle-profile">出生档案</label>
    <select id="oracle-profile" value={profileId} disabled={busy || !!pending} onChange={e => setProfileId(e.target.value)}>
      <option value="main">主档案</option>
      {user.samples.map(sample => <option key={sample.id} value={sample.id} translate="no">{sample.name}</option>)}
      {pending && pending.profileId !== 'main' && !user.samples.some(s => s.id === pending.profileId) && <option value={pending.profileId}>原仪式档案</option>}
    </select>
    <p className="oracle-muted">系统先执行适配的基础术数，再由已配置的 AI 比较已保存盘面的象征主题，决定是否追加第三术；AI 不可用时采用预设规则；出生档案不完整时跳过不适用的命盘。计算完成后自动请求 AI 统合解读。</p>
    <p className="oracle-muted">启占后，问题与排盘结果将保存于服务端，并发送给当前配置的 AI 服务（可能为外部服务）。重试所需问题暂存于本浏览器分页，取得仪式编号后清除。占卜仅供文化娱乐与自我反思。</p>
    {pending && <p role="status">上一次请求尚未确认，继续将沿用原编号，不重新抽牌。</p>}
    {error && <p role="alert">{error}</p>}
    <button className="oracle-button" type="submit" disabled={busy || !question.trim()}>{busy ? '仪式处理中…' : pending ? '继续原仪式' : '开启神谕仪式'}</button>
  </form>;
}

function OracleDetail({ id, token }: { id: string; token: string }) {
  const location = useLocation();
  const [run, setRun] = useState<OracleRun | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const active = useRef(true);
  const lock = useRef(false);
  const auto = useRef(location.state?.autoInterpret === true);
  const [animate, setAnimate] = useState(location.state?.autoInterpret === true);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    active.current = true;
    setBusy(true);
    setRun(null);
    setError('');
    async function load() {
      try {
        const saved = await apiOracle.read(token, id);
        if (!alive) return;
        setRun(saved);
        if (auto.current && saved.status === 'completed' && saved.aiInterpretation.status === 'pending') {
          auto.current = false;
          navigate('/oracle/' + encodeURIComponent(id), { replace: true, state: null });
          try {
            const interpreted = await apiOracle.interpret(token, id);
            if (alive) setRun(interpreted);
          } catch (e) {
            if (alive) setError(errorText(e));
            const latest = await apiOracle.read(token, id).catch(() => null);
            if (alive && latest) setRun(latest);
          }
        }
      } catch (e) { if (alive) setError(errorText(e)); }
      finally { if (alive) setBusy(false); }
    }
    void load();
    return () => { alive = false; active.current = false; };
  }, [id, token, navigate]);

  async function operate(action: 'read' | 'resume' | 'interpret' | 'retry' | 'recover') {
    if (lock.current || busy) return;
    const recovery = run?.recovery;
    if (action === 'recover' && (!recovery || !window.confirm('确认关闭当前未确认任务？可能仍有请求在执行或已计费，迟到的结果将被丢弃。已保存盘面保留，不会重新起占或自动调用 AI。'))) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      let result = action === 'read' ? await apiOracle.read(token, id)
        : action === 'resume' ? await apiOracle.resume(token, id)
        : action === 'recover' ? await apiOracle.recover(token, id, recovery!)
        : await apiOracle.interpret(token, id, action === 'retry');
      if (active.current) setRun(result);
      // 只在用户明确续跑后自动解读；查询历史不会消耗模型额度。
      if (action === 'resume' && result.status === 'completed' && result.aiInterpretation.status === 'pending') {
        result = await apiOracle.interpret(token, id);
        if (active.current) setRun(result);
      }
    } catch (e) {
      if (active.current) setError(errorText(e));
      const latest = await apiOracle.read(token, id).catch(() => null);
      if (active.current && latest) setRun(latest);
    } finally {
      lock.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <>
    <div className="oracle-actions"><Link to="/oracle">返回仪式入口</Link><button className="oracle-button secondary" disabled={busy} onClick={() => void operate('read')}>查询最新状态</button></div>
    {busy && <p role="status">正在读取或处理仪式，请勿重复起占…</p>}
    {error && <p role="alert">{error}</p>}
    {run && <>
      <section className="oracle-panel">
        <h2 translate="no">{run.plan.question}</h2>
        <p className="oracle-muted">{run.plan.domainLabel} · {statusLabel[run.status]}</p>
        <p className="oracle-muted">仪式编号：{run.id}</p>
        <p className="oracle-muted">可收藏此页地址，稍后以同一账号重新查看。</p>
        {run.plan.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
        {run.plan.adaptiveDecision && <p className="oracle-muted">追加决策（{run.plan.adaptiveDecision.source === 'ai' ? 'AI 象意分析' : run.plan.adaptiveDecision.source === 'recovery' ? '中断恢复' : '规则'}）：{run.plan.adaptiveDecision.reason}</p>}
        {animate && <><p className="oracle-muted">以下依序揭示已保存的盘面，不代表实时排盘进度。</p><button className="oracle-button secondary" onClick={() => setAnimate(false)}>跳过揭示动画</button></>}
        <ol className={animate ? 'oracle-stages oracle-revealing' : 'oracle-stages'}>{run.stages.map((item, index) => <li key={item.stage.artId} className={item.status === 'completed' ? 'oracle-stage-complete' : undefined} style={{ animationDelay: animate ? (index * 750) + 'ms' : undefined }}>
          <div><strong>{item.stage.artName}</strong><span>{roleLabel[item.stage.role]} · {statusLabel[item.status]}</span></div>
          <p>{item.stage.reason}</p>
          {item.failureCode && <p>阶段错误：{item.failureCode}</p>}
          {item.status === 'completed' && item.resultRaw != null && <OracleStageReveal item={item} animate={animate} stageIndex={index} />}
          {item.status === 'completed' && item.resultRaw != null && <details><summary>查看已保存的原始盘面</summary><pre>{JSON.stringify(item.resultRaw, null, 2)}</pre></details>}
        </li>)}</ol>
        {run.canResume && <button className="oracle-button" disabled={busy} onClick={() => void operate('resume')}>续跑未开始阶段</button>}
        {run.blocked && <p role="status">有阶段已认领但未确认结果，系统不会自动重抽。请先查询原记录，必要时明确关闭当前任务。</p>}
        {run.recovery && run.recovery.kind !== 'interpretation' && <button className="oracle-button secondary" disabled={busy} onClick={() => void operate('recover')}>{run.recovery.kind === 'chart' ? '关闭未确认的起占' : '关闭追加分析，保留两术'}</button>}
        {run.status === 'failed' && <p>本次起占失败，已完成的盘面仍保留，不会重抽。</p>}
      </section>
      {run.status === 'completed' && <section className="oracle-panel">
        <h2>AI 神谕统合</h2>
        <p>状态：{statusLabel[run.aiInterpretation.status]}</p>
        {run.aiInterpretation.status === 'pending' && <button className="oracle-button" disabled={busy} onClick={() => void operate('interpret')}>生成统合报告</button>}
        {run.aiInterpretation.status === 'failed' && <><p>原始盘面已保留。{run.aiInterpretation.failureCode}</p><button className="oracle-button" disabled={busy} onClick={() => void operate('retry')}>仅重试 AI 解读</button></>}
        {run.aiInterpretation.status === 'running' && <p>解读已认领，请查询状态；不会自动再次调用模型。</p>}
        {run.recovery?.kind === 'interpretation' && <button className="oracle-button secondary" disabled={busy} onClick={() => void operate('recover')}>关闭未确认的 AI 解读</button>}
        {run.aiInterpretation.failureCode === 'AI_INTERRUPTED_UNKNOWN' && <p>旧请求可能已计费。只有明确选择重试才会开始新一轮 AI 预算。</p>}
        {run.aiInterpretation.status === 'completed' && run.aiInterpretation.report && <div className={animate ? 'oracle-report-reveal' : undefined} style={{ animationDelay: animate ? (run.stages.length * 750) + 'ms' : undefined }}><OracleReportView report={run.aiInterpretation.report} /></div>}
      </section>}
      <OracleNpcPanel run={run} token={token} />
    </>}
  </>;
}
