'use client';
// Chat Bot do escritório: caixa de conversa que consulta as conversas do Digisac (só leitura).
import { useEffect, useRef, useState } from 'react';
import { acaoPerguntarChatbot } from './actions';
import './chatbot.css';

type Msg = { role: 'user' | 'assistant'; content: string };
const SUGESTOES = [
  'Quais clientes pediram boleto ou guia nos últimos 7 dias?',
  'Quais clientes reclamaram nos últimos 30 dias?',
  'O que ficou combinado com a empresa X sobre o balanço? Ela enviou?',
  'Quem mandou extrato bancário esta semana?',
];
const CHAVE = 'chatbot-conversa';

export function ChatBotConversas() {
  const [msgs, setMsgs] = useState<Msg[]>([]); const [texto, setTexto] = useState(''); const [enviando, setEnviando] = useState(false); const [erro, setErro] = useState<string | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  useEffect(() => { try { const s = sessionStorage.getItem(CHAVE); if (s) setMsgs(JSON.parse(s)); } catch { /* sem armazenamento */ } }, []);
  useEffect(() => { try { sessionStorage.setItem(CHAVE, JSON.stringify(msgs.slice(-24))); } catch { /* ignora */ } }, [msgs]);
  useEffect(() => { fim.current?.scrollIntoView({ block: 'end' }); }, [msgs, enviando]);

  const enviar = async (pergunta: string) => {
    const t = pergunta.trim(); if (!t || enviando) return;
    const nova: Msg[] = [...msgs, { role: 'user', content: t.slice(0, 1500) }]; setMsgs(nova); setTexto(''); setErro(null); setEnviando(true);
    const r = await acaoPerguntarChatbot(nova.slice(-12).map((m) => ({ ...m, content: m.content.slice(0, 1500) })));
    setEnviando(false);
    if (r.ok) setMsgs([...nova, { role: 'assistant', content: r.texto }]); else setErro(r.erro);
  };

  return (<section className="cb card" aria-label="Chat Bot das conversas">
    <div className="cb-msgs" aria-live="polite">
      {!msgs.length && <div className="cb-msg ia">Oi! Pergunte sobre as conversas com os clientes. Cite o nome do cliente e o assunto, por exemplo: &quot;O que ficou combinado com a Padaria Alfa sobre o balanço? Ela enviou?&quot;</div>}
      {msgs.map((m, i) => <div key={i} className={`cb-msg ${m.role === 'user' ? 'eu' : 'ia'}`}>{m.content}</div>)}
      {!msgs.length && <div className="cb-sug">{SUGESTOES.map((s) => <button key={s} type="button" className="cb-chip" onClick={() => void enviar(s)}>{s}</button>)}</div>}
      {enviando && <div className="cb-msg ia cb-digitando" aria-label="O Chat Bot está lendo as conversas"><i /><i /><i /><span>lendo as conversas…</span></div>}
      {erro && <div className="msg-err" role="alert">{erro}</div>}
      <div ref={fim} />
    </div>
    <form onSubmit={(e) => { e.preventDefault(); void enviar(texto); }}>
      <textarea rows={2} value={texto} maxLength={1500} placeholder="Pergunte sobre uma conversa…" aria-label="Sua pergunta" disabled={enviando}
        onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(texto); } }} />
      <button className="btn pri" disabled={enviando || !texto.trim()}>Perguntar</button>
      {msgs.length > 0 && <button type="button" className="btn" onClick={() => { setMsgs([]); setErro(null); }}>Nova conversa</button>}
    </form>
  </section>);
}
