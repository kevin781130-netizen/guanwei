import type { OracleReport, OracleEvidenceRef } from '@/services/api';

const roles: Record<string, string> = { primary: '主占', cross_check: '交叉参照', natal_context: '命盘背景' };

function References({ refs }: { refs?: OracleEvidenceRef[] }) {
  if (!refs?.length) return null;
  return <details><summary>查看已核对的盘面引用</summary><ul>{refs.map((r, i) => <li key={i}>{r.artId} · {r.field} = {r.value}</li>)}</ul></details>;
}

export default function OracleReportView({ report }: { report: OracleReport }) {
  const verified = report.verification?.version === 1 && report.verification.scope === 'citations_only' ? report.verification : undefined;
  return <article className="oracle-report">
    <p className="oracle-muted">{verified ? '盘面引用已核对；不代表象意解释或预测已获证实。' : '历史报告：尚未经过新版盘面引用核对。'}</p>
    {verified && report.generation && <p className="oracle-muted">报告校验：{report.generation.attempts} 次生成，{report.generation.corrections} 次自动修正。</p>}
    <h3>{report.title}</h3><p className="oracle-overview">{report.overview}</p><References refs={verified?.overview} />
    <h3>诸术各解</h3>
    {report.schoolFindings.map(school => <section className="oracle-school" key={school.artId}>
      <h4>{school.artName} <small>{roles[school.role] || school.role}</small></h4>
      <p>{school.finding}</p><ul>{school.evidence.map((item, i) => <li key={i}>{item}</li>)}</ul><References refs={verified?.schools.find(s => s.artId === school.artId)?.refs} />
    </section>)}
    <h3>象意相合</h3>
    {report.agreements.length ? <ul>{report.agreements.map((item, i) => <li key={i}>{item}<References refs={verified?.agreements[i]} /></li>)}</ul> : <p>未列出明确的共同象意。</p>}
    <h3>象意分歧</h3>
    {report.disagreements.length ? <ul>{report.disagreements.map((item, i) => <li key={i}>{item}<References refs={verified?.disagreements[i]} /></li>)}</ul> : <p>报告未列出明确分歧，不表示各术数一定一致。</p>}
    <h3>现实中的行动与反思</h3>
    {report.advice.map((item, i) => <section key={i}><h4>{item.action}</h4><p>{item.rationale}</p><References refs={verified?.advice[i]} /></section>)}
    <h3>神谕结语</h3><p>{report.conclusion}</p><References refs={verified?.conclusion} />
    <p className="oracle-muted">{report.disclaimer}</p>
    <p className="oracle-muted">以上为象征性解读，不是对现实的证据或预测，不构成医疗、法律、投资等专业决策依据。</p>
  </article>;
}
