'use client';
// Campanha do Contvoo AI no painel do cliente (empresas sem o módulo): apresentação + "Quero ativar". Cartão (tela inicial) ou faixa (conciliação).
import { useEffect, useState } from 'react';
import { RoboContvoo } from './RoboContvoo';
import { acaoQueroIA } from './campanha-actions';
import './campanha.css';

export type CampanhaTela = { titulo: string; texto: string; itens: string[]; nota: string; preco: string; botao: string; jaPediu: boolean };
const CHAVE = 'campanha-ia-ate'; const DIAS = 14;

/** Botão "Quero ativar" + confirmação (compartilhado pelo cartão, pela faixa e pelo robô). */
export function PedirAtivacao({ empresaId, origem, botao, jaPediu, className = 'btn pri' }: { empresaId: string; origem: 'painel' | 'robo' | 'conciliacao'; botao: string; jaPediu: boolean; className?: string }) {
  const [enviado, setEnviado] = useState(jaPediu); const [enviando, setEnviando] = useState(false); const [erro, setErro] = useState<string | null>(null);
  if (enviado) return <p className="camp-ok" role="status">Pedido enviado! O escritório vai entrar em contato para ativar o Contvoo AI.</p>;
  return (<span className="camp-acao">
    <button className={className} disabled={enviando} onClick={async () => { setEnviando(true); setErro(null); const r = await acaoQueroIA(empresaId, origem); setEnviando(false); if (r.ok) setEnviado(true); else setErro(r.erro); }}>{enviando ? 'Enviando…' : botao}</button>
    {erro && <span className="camp-erro" role="alert">{erro}</span>}</span>);
}

export function CampanhaIA({ empresaId, campanha, variante, origem }: { empresaId: string; campanha: CampanhaTela; variante: 'cartao' | 'faixa'; origem: 'painel' | 'conciliacao' }) {
  const [oculto, setOculto] = useState(true); // começa escondido até ler a escolha do navegador (evita piscar)
  useEffect(() => { try { setOculto(Number(localStorage.getItem(CHAVE) ?? 0) > Date.now() && !campanha.jaPediu); } catch { setOculto(false); } }, [campanha.jaPediu]);
  if (oculto) return null;
  const agoraNao = () => { try { localStorage.setItem(CHAVE, String(Date.now() + DIAS * 86400000)); } catch { /* ignora */ } setOculto(true); };
  if (variante === 'faixa') return (<div className="camp-faixa" role="region" aria-label="Contvoo AI">
    <span className="ai-robo" aria-hidden="true"><RoboContvoo size={30} id="rc-camp-faixa" /></span>
    <div className="camp-faixa-txt"><strong>{campanha.titulo}</strong> <span>{campanha.texto}</span>{campanha.preco && <b className="camp-preco"> {campanha.preco}</b>}</div>
    <PedirAtivacao empresaId={empresaId} origem={origem} botao={campanha.botao} jaPediu={campanha.jaPediu} />
    {!campanha.jaPediu && <button className="btn link" onClick={agoraNao}>Agora não</button>}</div>);
  return (<section className="camp-cartao" role="region" aria-label="Contvoo AI">
    <span className="ai-robo camp-robo" aria-hidden="true"><RoboContvoo size={64} id="rc-camp-cartao" /></span>
    <div className="camp-corpo">
      <h2>{campanha.titulo}</h2>{campanha.texto && <p>{campanha.texto}</p>}
      {campanha.itens.length > 0 && <ul>{campanha.itens.map((i) => <li key={i}>{i}</li>)}</ul>}
      {campanha.preco && <p className="camp-preco-linha"><strong>{campanha.preco}</strong></p>}
      <div className="camp-botoes"><PedirAtivacao empresaId={empresaId} origem={origem} botao={campanha.botao} jaPediu={campanha.jaPediu} className="btn camp-btn" />
        {!campanha.jaPediu && <button className="btn link camp-agora" onClick={agoraNao}>Agora não</button>}</div>
      {campanha.nota && <small>{campanha.nota}</small>}</div></section>);
}
