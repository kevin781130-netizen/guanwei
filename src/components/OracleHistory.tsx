import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiOracle, type OracleHistoryPage } from '@/services/api';

const labels = { pending:'待处理',running:'等待确认',completed:'已完成',failed:'失败',no_stages:'无适配术数' };

export default function OracleHistory({ token }: { token: string }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<OracleHistoryPage | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError('');
    void apiOracle.history(token, page).then(result => { if (alive) setData(result); })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : '无法读取仪式目录。'); });
    return () => { alive = false; };
  }, [token, page, refresh]);
  return <section className="oracle-panel">
    <h2>仪式典藏</h2>
    <p className="oracle-muted">本人已保存的仪式与报告。查看记录不会重新起占或调用 AI。</p>
    {error && <><p role="alert">{error}</p><button className="oracle-button secondary" onClick={() => setRefresh(x => x + 1)}>重新读取</button></>}
    {!data && !error && <p role="status">正在读取典藏…</p>}
    {data && <>
      {!data.items.length && <p>本页暂无仪式记录。</p>}
      <ul className="oracle-history-list">{data.items.map(item => <li key={item.id}>
        <Link translate="no" to={'/oracle/' + encodeURIComponent(item.id)}>{item.question}</Link>
        <p className="oracle-muted">{new Date(item.ritualAt).toLocaleString()} · {item.schools.join(' / ') || '无适配术数'}</p>
        <p>盘面：{labels[item.status]} · AI：{labels[item.aiStatus]}</p>
      </li>)}</ul>
    </>}
    <div className="oracle-actions">
      <button className="oracle-button secondary" disabled={page === 1 || (!data && !error)} onClick={() => setPage(x => x - 1)}>上一页</button>
      <span>第 {page} 页</span>
      <button className="oracle-button secondary" disabled={!data?.hasMore} onClick={() => setPage(x => x + 1)}>下一页</button>
    </div>
  </section>;
}
