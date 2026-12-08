import { useRef, useState, type FormEvent } from 'react';
import {
  apiOracle,
  type OracleNpcDialogue,
  type OracleNpcRole,
  type OracleRun,
} from '@/services/api';

const roles: { id: OracleNpcRole; label: string; description: string }[] = [
  { id: 'ritual-guide', label: '守殿引路人', description: '说明仪式流程与已保存的结果' },
  { id: 'school-interpreter', label: '流派解读师', description: '只解读选定的一门术数' },
  { id: 'synthesis-oracle', label: '合参神谕者', description: '依据已完成的多流派统合报告回答' },
];
const emotionLabel: Record<OracleNpcDialogue['emotion'], string> = {
  calm: '沉静', mysterious: '神秘', warm: '温和', serious: '庄严',
};
const deliveryLabel: Record<OracleNpcDialogue['delivery'], string> = {
  measured: '平稳', whisper: '低语', warm: '温暖', firm: '坚定',
};

type Turn =
  | { id: number; kind: 'player'; text: string }
  | { id: number; kind: 'npc'; dialogue: OracleNpcDialogue };

export default function OracleNpcPanel({ run, token }: { run: OracleRun; token: string }) {
  const [role, setRole] = useState<OracleNpcRole>('ritual-guide');
  const [artId, setArtId] = useState(run.stages.find(item => item.status === 'completed' && item.resultRaw != null)?.stage.artId || '');
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const availableStages = run.stages.filter(item => item.status === 'completed' && item.resultRaw != null);
  const synthesisReady = run.aiInterpretation.status === 'completed' && !!run.aiInterpretation.report;
  const canSend = !busy && !!message.trim() && message.trim().length <= 300
    && (role !== 'school-interpreter' || !!artId)
    && (role !== 'synthesis-oracle' || synthesisReady);

  async function send(raw: string) {
    const playerMessage = raw.trim();
    if (!playerMessage || playerMessage.length > 300 || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    setTurns(previous => [...previous, { id: ++sequence.current, kind: 'player', text: playerMessage }]);
    try {
      const dialogue = await apiOracle.dialogue(token, run.id, {
        npcRole: role,
        playerMessage,
        ...(role === 'school-interpreter' ? { artId } : {}),
      });
      setTurns(previous => [...previous, { id: ++sequence.current, kind: 'npc', dialogue }]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'NPC 暂时无法回应，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(message);
  }

  if (run.status !== 'completed' || availableStages.length === 0) return null;

  return (
    <section className="oracle-panel oracle-npc" aria-labelledby="oracle-npc-title">
      <h2 id="oracle-npc-title">神谕殿 · NPC 对话</h2>
      <p className="oracle-muted">三位角色均依据本次已保存盘面回应；不会重新抽牌或起卦。</p>
      <div className="oracle-npc-roles" aria-label="选择对话角色">
        {roles.map(item => (
          <button
            key={item.id}
            type="button"
            className={role === item.id ? 'oracle-button' : 'oracle-button secondary'}
            aria-pressed={role === item.id}
            disabled={busy || (item.id === 'synthesis-oracle' && !synthesisReady)}
            onClick={() => { setRole(item.id); setError(''); }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <p className="oracle-muted">{roles.find(item => item.id === role)?.description}</p>
      {role === 'school-interpreter' && (
        <label className="oracle-npc-school">
          指定术数
          <select value={artId} onChange={event => setArtId(event.target.value)} disabled={busy}>
            {availableStages.map(item => (
              <option key={item.stage.artId} value={item.stage.artId}>{item.stage.artName}</option>
            ))}
          </select>
        </label>
      )}
      {role === 'synthesis-oracle' && !synthesisReady && (
        <p className="oracle-muted" role="status">请先完成 AI 神谕统合报告，才能召请合参神谕者。</p>
      )}
      <div className="oracle-npc-transcript" aria-live="polite">
        {!turns.length && <p className="oracle-muted">选择一位引路者，写下你想追问的内容。</p>}
        {turns.map(turn => turn.kind === 'player' ? (
          <article className="oracle-npc-turn player" key={turn.id}>
            <strong>你</strong><p translate="no">{turn.text}</p>
          </article>
        ) : (
          <article className="oracle-npc-turn" key={turn.id}>
            <strong>{turn.dialogue.speaker}</strong>
            <span className="oracle-muted">{emotionLabel[turn.dialogue.emotion]} · {deliveryLabel[turn.dialogue.delivery]}</span>
            <p>{turn.dialogue.text}</p>
            {!!turn.dialogue.references.length && (
              <details>
                <summary>查看盘面依据</summary>
                <ul>{turn.dialogue.references.map((ref, index) => (
                  <li key={index}>{ref.artId} · {ref.field} = {ref.value}</li>
                ))}</ul>
              </details>
            )}
            <div className="oracle-npc-choices">
              {turn.dialogue.choices.map((choice, index) => (
                <button key={index} type="button" className="oracle-button secondary" disabled={busy} onClick={() => void send(choice)}>
                  {choice}
                </button>
              ))}
            </div>
          </article>
        ))}
      </div>
      <form className="oracle-npc-form" onSubmit={submit}>
        <label htmlFor="oracle-npc-message">向 NPC 提问</label>
        <textarea
          id="oracle-npc-message"
          rows={3}
          maxLength={300}
          value={message}
          onChange={event => setMessage(event.target.value)}
          placeholder="写下你想继续追问的内容…"
          disabled={busy || (role === 'synthesis-oracle' && !synthesisReady)}
        />
        <div className="oracle-npc-submit">
          <span className="oracle-muted">{message.length}/300</span>
          <button className="oracle-button" type="submit" disabled={!canSend}>{busy ? '神谕回应中…' : '请 NPC 回应'}</button>
        </div>
      </form>
      {busy && <p className="oracle-muted" role="status">正在依本次盘面生成回应，请勿重复发送…</p>}
      {error && <p role="alert">{error}</p>}
      <p className="oracle-muted">对话记录仅暂存于当前页面；重新载入后不会保留。每次追问均重新依据原始仪式资料回答，不会自动记住上一轮 NPC 对话。</p>
    </section>
  );
}
