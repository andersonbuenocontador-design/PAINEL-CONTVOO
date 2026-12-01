'use client';
// Configuração da "Solicitação de documentos": código do sistema no G-Click, usuário, nome da tarefa e a mensagem padrão do WhatsApp (com prévia).
import { useRef, useState } from 'react';
import { EXEMPLO_SOLICITACAO, MARCADORES_SOLICITACAO, SOLICITACAO_PADRAO, TAMANHO_MAX_SOLICITACAO, montarSolicitacao } from '@/lib/mensagem-solicitacao';
import { acaoSalvarConfigSolicitacao } from './actions';

type Cfg = { sistema: string; usuario: string; tarefa: string; motivoSemEmail: string; mensagem: string; mensagemPersonalizada: boolean; codigoCheck: string; codigoEnvio: string };
export function EditorSolicitacao({ cfg, competencia }: { cfg: Cfg; competencia: string }) {
  const [texto, setTexto] = useState(cfg.mensagem); const area = useRef<HTMLTextAreaElement>(null);
  const inserir = (m: string) => {
    const el = area.current; if (!el) return setTexto((t) => t + m);
    const a = el.selectionStart, b = el.selectionEnd; setTexto(texto.slice(0, a) + m + texto.slice(b));
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = a + m.length; });
  };
  return (<form action={acaoSalvarConfigSolicitacao} className="emp-form">
    <input type="hidden" name="competencia" value={competencia} />
    <div className="grid">
      <div><label htmlFor="tarefa">Nome da tarefa no G-Click *</label><input id="tarefa" name="tarefa" required defaultValue={cfg.tarefa} /></div>
      <div><label htmlFor="sistema">Código do &quot;sistema&quot; (opcional)</label><input id="sistema" name="sistema" defaultValue={cfg.sistema} autoComplete="off" placeholder="deixe em branco se o G-Click não deu" /></div>
      <div><label htmlFor="usuario">Usuário que aparece no G-Click</label><input id="usuario" name="usuario" defaultValue={cfg.usuario} placeholder="gclickbot" /></div>
      <div><label htmlFor="motivoSemEmail">Motivo do X (quem não tem e-mail)</label><input id="motivoSemEmail" name="motivoSemEmail" maxLength={200} defaultValue={cfg.motivoSemEmail} /></div>
      <div><label htmlFor="codigoCheck">Código de integração do checklist (✔)</label><input id="codigoCheck" name="codigoCheck" maxLength={60} defaultValue={cfg.codigoCheck} autoComplete="off" placeholder="ex.: SOLDOC" /></div>
      <div><label htmlFor="codigoEnvio">Código de integração de &quot;Enviar para o cliente&quot; (X)</label><input id="codigoEnvio" name="codigoEnvio" maxLength={60} defaultValue={cfg.codigoEnvio} autoComplete="off" placeholder="ex.: ENVCLI" /></div>
    </div>
    <p className="soon"><strong>Códigos de integração:</strong> no G-Click, abra a obrigação &quot;{cfg.tarefa}&quot;, edite cada atividade e preencha o campo &quot;código de integração&quot; (qualquer código curto, sem espaço). Cole os mesmos códigos aqui. Com eles o painel usa a API de baixa do próprio escritório (não precisa do código de &quot;sistema&quot;). Sem eles, usa a API de parceiros, que dá erro 500 sem o código de &quot;sistema&quot;.</p>
    <p className="soon">Só preencha o código do &quot;sistema&quot; se o suporte do G-Click passar um (é para integrações parceiras). Sem ele o painel tenta do mesmo jeito; se o G-Click recusar, a tela avisa.</p>
    <div className="msg-editor">
      <div className="msg-editor-campo">
        <label htmlFor="mensagem">Mensagem padrão do WhatsApp (para quem não tem e-mail)</label>
        <textarea id="mensagem" name="mensagem" ref={area} rows={18} maxLength={TAMANHO_MAX_SOLICITACAO} value={texto} onChange={(e) => setTexto(e.target.value)} />
        <div className="msg-marcadores"><span className="soon">Clique para inserir:</span>{MARCADORES_SOLICITACAO.map((m) => <button type="button" key={m.chave} className="msg-chip" title={m.explica} onClick={() => inserir(m.chave)}>{m.chave}</button>)}</div>
        <ul className="soon msg-legenda">{MARCADORES_SOLICITACAO.map((m) => <li key={m.chave}><code>{m.chave}</code> {m.explica}</li>)}</ul>
        <div className="row"><button>Salvar configuração</button>
          {texto !== SOLICITACAO_PADRAO && <button type="button" className="sec" onClick={() => setTexto(SOLICITACAO_PADRAO)}>Voltar ao texto padrão</button>}
          <span className="soon">{texto.length}/{TAMANHO_MAX_SOLICITACAO}</span></div>
      </div>
      <div className="msg-previa"><span className="soon">Como chega no WhatsApp (exemplo):</span><div className="msg-balao">{montarSolicitacao(texto, EXEMPLO_SOLICITACAO)}</div></div>
    </div>
  </form>);
}
