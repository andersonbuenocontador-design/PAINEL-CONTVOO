'use client';
// Assistente do Contvoo AI (chat) no painel do cliente: balão com o robozinho no canto, tira dúvidas e diz o que falta no mês.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { RoboContvoo } from './RoboContvoo';
import { acaoPerguntarAssistente } from './conciliacao-actions';
import { PedirAtivacao, type CampanhaTela } from './CampanhaIA';
import './assistente.css';

type Msg = { role: 'user' | 'assistant'; content: string };
const SUGESTOES = ['O que falta eu enviar este mês?', 'Como envio o extrato do banco?', 'Como funciona a conciliação?', 'Enviei o arquivo errado, e agora?'];
const BOAS_VINDAS: Msg = { role: 'assistant', content: 'Oi! Eu sou o Contvoo AI. Posso tirar dúvidas sobre o painel e dizer o que falta fazer neste mês. Sobre impostos e questões da sua empresa, a equipe da Contvoo é quem responde.' };

export function AssistenteContvoo({ empresaId, vitrine }: { empresaId: string; vitrine?: CampanhaTela }) {
  const comp = useSearchParams().get('competencia') ?? undefined;
  const chave = `assistente-${empresaId}`;
  const [aberto, setAberto] = useState(false); const [msgs, setMsgs] = useState<Msg[]>([]); const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false); const [erro, setErro] = useState<string | null>(null);
  // recolhido: o balão vira só o ícone do robô no canto (a escolha fica guardada neste navegador)
  const [mini, setMini] = useState(false);
  useEffect(() => { try { setMini(localStorage.getItem('assistente-mini') === '1'); } catch { /* sem armazenamento */ } }, []);
  const recolher = (v: boolean) => { setMini(v); try { localStorage.setItem('assistente-mini', v ? '1' : '0'); } catch { /* ignora */ } };
  const fim = useRef<HTMLDivElement>(null); const campo = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { try { const s = sessionStorage.getItem(chave); if (s) setMsgs(JSON.parse(s)); } catch { /* sem armazenamento */ } }, [chave]);
  useEffect(() => { try { sessionStorage.setItem(chave, JSON.stringify(msgs.slice(-24))); } catch { /* ignora */ } }, [msgs, chave]);
  useEffect(() => { fim.current?.scrollIntoView({ block: 'end' }); }, [msgs, enviando, aberto]);
  useEffect(() => { if (aberto) campo.current?.focus(); }, [aberto]);
  useEffect(() => { if (!aberto) return; const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberto(false); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [aberto]);

  const enviar = async (pergunta: string) => {
    const t = pergunta.trim(); if (!t || enviando) return;
    const nova: Msg[] = [...msgs, { role: 'user', content: t.slice(0, 1500) }]; setMsgs(nova); setTexto(''); setErro(null); setEnviando(true);
    const r = await acaoPerguntarAssistente(empresaId, nova.slice(-12), comp);
    setEnviando(false);
    if (r.ok) setMsgs([...nova, { role: 'assistant', content: r.texto }]); else setErro(r.erro);
  };
  const lista = [BOAS_VINDAS, ...msgs];

  return (<>
    {!aberto && (mini
      ? <button className="ass-mini" onClick={() => setAberto(true)} aria-label="Abrir o assistente Contvoo AI" title={vitrine ? 'Conheça o Contvoo AI' : 'Dúvidas? Pergunte ao Contvoo AI'}>
          <span className="ai-robo" aria-hidden="true"><RoboContvoo size={34} id="rc-ass-mini" /></span></button>
      : <div className="ass-balao-caixa">
          <button className="ass-balao" onClick={() => setAberto(true)} aria-label="Abrir o assistente Contvoo AI" title="Dúvidas? Pergunte ao Contvoo AI">
            <span className="ai-robo" aria-hidden="true"><RoboContvoo size={34} id="rc-ass-balao" /></span><span className="ass-balao-txt">{vitrine ? 'Conheça o Contvoo AI' : 'Pergunte ao Contvoo AI'}</span></button>
          <button className="ass-balao-x" onClick={() => recolher(true)} aria-label="Esconder o assistente" title="Esconder (fica só o ícone do robô)">×</button>
        </div>)}
    {aberto && <section className="ass-janela" role="dialog" aria-label="Assistente Contvoo AI">
      <header><span className="ai-robo" aria-hidden="true"><RoboContvoo size={30} id="rc-ass-topo" /></span><div><strong>Contvoo AI</strong><small>{vitrine ? 'Assistente com inteligência artificial' : 'Assistente do painel · responde com inteligência artificial'}</small></div>
        <button className="ass-x" onClick={() => setAberto(false)} aria-label="Fechar o assistente" title="Fechar (Esc)">×</button></header>
      {vitrine ? <div className="ass-msgs ass-vitrine">
        <h3>{vitrine.titulo}</h3>{vitrine.texto && <p>{vitrine.texto}</p>}
        {vitrine.itens.length > 0 && <ul>{vitrine.itens.map((i) => <li key={i}>{i}</li>)}</ul>}
        {vitrine.preco && <p><strong>{vitrine.preco}</strong></p>}
        <PedirAtivacao empresaId={empresaId} origem="robo" botao={vitrine.botao} jaPediu={vitrine.jaPediu} />
        {vitrine.nota && <small>{vitrine.nota}</small>}
      </div> : <>
      <div className="ass-msgs" aria-live="polite">
        {lista.map((m, i) => <div key={i} className={`ass-msg ${m.role === 'user' ? 'eu' : 'ia'}`}>{m.content}</div>)}
        {!msgs.length && <div className="ass-sug">{SUGESTOES.map((s) => <button key={s} className="ass-chip" onClick={() => void enviar(s)}>{s}</button>)}</div>}
        {enviando && <div className="ass-msg ia ass-digitando" aria-label="O Contvoo AI está respondendo"><i /><i /><i /></div>}
        {erro && <div className="ass-erro" role="alert">{erro}</div>}
        <div ref={fim} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void enviar(texto); }}>
        <textarea ref={campo} rows={2} value={texto} maxLength={1500} placeholder="Escreva sua dúvida…" aria-label="Sua dúvida" disabled={enviando}
          onChange={(e) => setTexto(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(texto); } }} />
        <button className="btn pri" disabled={enviando || !texto.trim()}>Enviar</button>
      </form></>}
      <footer>{msgs.length > 0 && <button className="btn link" onClick={() => { setMsgs([]); setErro(null); }}>Nova conversa</button>}{!vitrine && <span>Não envie senhas. Dúvidas sobre impostos: fale com o escritório.</span>}
        <button className="btn link ass-recolher" onClick={() => { setAberto(false); recolher(true); }}>Esconder o robô</button></footer>
    </section>}
  </>);
}
