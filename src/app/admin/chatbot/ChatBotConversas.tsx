'use client';
// Chat Bot do escritório: conversa com o Contvoo AI sobre as conversas do Digisac e as tarefas do G-Click (só leitura).
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileCheck, Inbox, ListChecks, Receipt, RotateCcw, SendHorizontal, ShieldCheck, Sparkles, TriangleExclamationPoint } from 'lucide-react';
import { RoboContvoo } from '../../RoboContvoo';
import { acaoPerguntarChatbot } from './actions';

type Msg = { role: 'user' | 'assistant'; content: string };
const MARCA = '[empresa]'; // nos cartões com este marcador o texto vai para a caixa, com a palavra já selecionada para trocar pelo nome
const SUGESTOES = [
  { Icone: Sparkles, titulo: 'Visão geral do cliente', texto: `Como está a contabilidade da ${MARCA}? Junte as tarefas do G-Click e as conversas recentes.` },
  { Icone: ListChecks, titulo: 'Tarefas do G-Click', texto: `Quais tarefas da ${MARCA} estão abertas ou vencidas?` },
  { Icone: FileCheck, titulo: 'Balanço e documentos', texto: `O que ficou combinado com a ${MARCA} sobre o balanço? Ela enviou?` },
  { Icone: Receipt, titulo: 'Boletos e guias', texto: 'Quais clientes pediram boleto ou guia nos últimos 7 dias?' },
  { Icone: TriangleExclamationPoint, titulo: 'Reclamações', texto: 'Quais clientes reclamaram nos últimos 30 dias?' },
  { Icone: Inbox, titulo: 'Extratos', texto: 'Quem mandou extrato bancário esta semana?' },
];
const ETAPAS = ['Procurando o cliente…', 'Lendo as conversas do WhatsApp…', 'Consultando as tarefas do G-Click…', 'Montando a resposta…'];
const CHAVE = 'chatbot-conversa';

/** Texto da resposta com parágrafos e listas (linhas que começam com "- "), sem Markdown solto. */
function Texto({ t }: { t: string }) {
  const blocos = t.split(/\n{2,}/).map((b) => b.split('\n'));
  return <>{blocos.map((linhas, i) => {
    const itens = linhas.filter((l) => /^\s*[-•]\s+/.test(l)); const sobra = linhas.filter((l) => !/^\s*[-•]\s+/.test(l));
    return (<div key={i} className="cb-bloco">
      {sobra.length > 0 && <p>{sobra.map((l, j) => <span key={j}>{l}{j < sobra.length - 1 && <br />}</span>)}</p>}
      {itens.length > 0 && <ul>{itens.map((l, j) => <li key={j}>{l.replace(/^\s*[-•]\s+/, '')}</li>)}</ul>}
    </div>);
  })}</>;
}

export function ChatBotConversas() {
  const [msgs, setMsgs] = useState<Msg[]>([]); const [texto, setTexto] = useState(''); const [enviando, setEnviando] = useState(false); const [erro, setErro] = useState<string | null>(null);
  const [etapa, setEtapa] = useState(0); const [copiado, setCopiado] = useState<number | null>(null);
  const fim = useRef<HTMLDivElement>(null); const campo = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { try { const s = sessionStorage.getItem(CHAVE); if (s) setMsgs(JSON.parse(s)); } catch { /* sem armazenamento */ } }, []);
  useEffect(() => { try { sessionStorage.setItem(CHAVE, JSON.stringify(msgs.slice(-24))); } catch { /* ignora */ } }, [msgs]);
  useEffect(() => { fim.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs, enviando, erro]);
  useEffect(() => { if (!enviando) { setEtapa(0); return; } const id = setInterval(() => setEtapa((e) => Math.min(e + 1, ETAPAS.length - 1)), 3500); return () => clearInterval(id); }, [enviando]);

  const enviar = async (pergunta: string) => {
    const t = pergunta.trim(); if (!t || enviando) return;
    const nova: Msg[] = [...msgs, { role: 'user', content: t.slice(0, 1500) }]; setMsgs(nova); setTexto(''); setErro(null); setEnviando(true);
    let r: Awaited<ReturnType<typeof acaoPerguntarChatbot>>;
    try { r = await acaoPerguntarChatbot(nova.slice(-12).map((m) => ({ ...m, content: m.content.slice(0, 1500) }))); }
    catch { r = { ok: false, erro: 'A consulta demorou demais ou a conexão caiu. Tente de novo, de preferência com uma pergunta mais específica (um cliente e um período menor).' }; }
    setEnviando(false);
    if (r.ok) setMsgs([...nova, { role: 'assistant', content: r.texto }]); else setErro(r.erro);
  };
  const usar = (s: string) => {
    if (!s.includes(MARCA)) { void enviar(s); return; }
    setTexto(s); setTimeout(() => { const c = campo.current; if (!c) return; c.focus(); const i = s.indexOf(MARCA); c.setSelectionRange(i, i + MARCA.length); }, 0);
  };
  const copiar = async (i: number, t: string) => { try { await navigator.clipboard.writeText(t); setCopiado(i); setTimeout(() => setCopiado(null), 1800); } catch { /* sem permissão */ } };

  return (<section className="cb-chat" aria-label="Chat Bot das conversas e tarefas">
    <header className="cb-chat-top">
      <span className="cb-av cb-av-g"><RoboContvoo size={30} id="rc-cb-topo" /><i className="cb-online" aria-hidden="true" /></span>
      <div><strong>Contvoo AI</strong><small>Lê o WhatsApp (Digisac) e as tarefas do G-Click · só leitura</small></div>
      {msgs.length > 0 && <button type="button" className="cb-nova" onClick={() => { setMsgs([]); setErro(null); setTexto(''); }}><RotateCcw size={15} /> Nova conversa</button>}
    </header>

    <div className="cb-msgs" aria-live="polite">
      {!msgs.length && <div className="cb-vazio">
        <div className="cb-vazio-robo"><RoboContvoo size={92} id="rc-cb-vazio" /></div>
        <h2>Oi! Eu sou o Contvoo AI</h2>
        <p>Pergunte sobre o que foi conversado com os clientes e sobre as tarefas do G-Click. Eu leio, junto as informações e respondo mostrando datas e de onde veio cada dado.</p>
        <div className="cb-sug">{SUGESTOES.map((s) => (
          <button key={s.titulo} type="button" className="cb-card" onClick={() => usar(s.texto)}>
            <span className="cb-card-ico"><s.Icone size={18} /></span><span><strong>{s.titulo}</strong><small>{s.texto.replace(MARCA, 'empresa…')}</small></span>
          </button>))}</div>
      </div>}

      {msgs.map((m, i) => (<div key={i} className={`cb-row ${m.role === 'user' ? 'eu' : 'ia'}`}>
        {m.role === 'assistant' && <span className="cb-av"><RoboContvoo size={26} id={`rc-cb-m${i}`} /></span>}
        <div className="cb-col">
          <div className="cb-b">{m.role === 'user' ? m.content : <Texto t={m.content} />}</div>
          {m.role === 'assistant' && <button type="button" className="cb-copiar" onClick={() => void copiar(i, m.content)}>{copiado === i ? <><Check size={13} /> Copiado</> : <><Copy size={13} /> Copiar</>}</button>}
        </div>
      </div>))}

      {enviando && <div className="cb-row ia" aria-label="O Contvoo AI está trabalhando">
        <span className="cb-av"><RoboContvoo size={26} id="rc-cb-digitando" /></span>
        <div className="cb-b cb-digit"><span className="cb-pontos"><i /><i /><i /></span><span className="cb-etapa" key={etapa}>{ETAPAS[etapa]}</span></div>
      </div>}
      {erro && <div className="cb-erro" role="alert">{erro}</div>}
      <div ref={fim} />
    </div>

    <form className="cb-comp" onSubmit={(e) => { e.preventDefault(); void enviar(texto); }}>
      <textarea ref={campo} rows={1} value={texto} maxLength={1500} placeholder="Pergunte sobre um cliente ou tarefa…" aria-label="Sua pergunta" disabled={enviando}
        onChange={(e) => { setTexto(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 150)}px`; }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(texto); } }} />
      <button className="cb-enviar" disabled={enviando || !texto.trim()} aria-label="Enviar pergunta" title="Enviar (Enter)"><SendHorizontal size={20} /></button>
    </form>
    <p className="cb-dica"><ShieldCheck size={13} /> Enter envia · Shift+Enter quebra a linha · senhas, CPF e CNPJ são ocultados antes de ir à IA</p>
  </section>);
}
