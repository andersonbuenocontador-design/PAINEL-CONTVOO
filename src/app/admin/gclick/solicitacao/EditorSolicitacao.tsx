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
      <div><label htmlFor="sistema">ID do Sistema (integração &quot;Baixa Atividade&quot;)</label><input id="sistema" name="sistema" defaultValue={cfg.sistema} autoComplete="off" placeholder="ex.: 245" /></div>
      <div><label htmlFor="usuario">Usuário que aparece no G-Click</label><input id="usuario" name="usuario" defaultValue={cfg.usuario} placeholder="gclickbot" /></div>
      <div><label htmlFor="motivoSemEmail">Motivo do X (quem não tem e-mail)</label><input id="motivoSemEmail" name="motivoSemEmail" maxLength={200} defaultValue={cfg.motivoSemEmail} /></div>
      <div><label htmlFor="codigoCheck">Código da atividade na integração (✔)</label><input id="codigoCheck" name="codigoCheck" maxLength={300} defaultValue={cfg.codigoCheck} autoComplete="off" placeholder="ex.: SOLDOC" /></div>
      <div><label htmlFor="codigoEnvio">Código para o X em &quot;Enviar para o cliente&quot; (opcional)</label><input id="codigoEnvio" name="codigoEnvio" maxLength={300} defaultValue={cfg.codigoEnvio} autoComplete="off" placeholder="deixe em branco se não houver" /></div>
    </div>
    <p className="soon"><strong>Como o painel dá o ✔ no G-Click:</strong> pela integração &quot;Baixa Atividade&quot; do G-Click (Plug N Play). No G-Click: Configurações → Integrações &amp; API → <strong>+ Criar Integração</strong> → <strong>Baixa Atividade</strong>, cadastre o painel; em ⚙️ Configurar copie o <strong>ID do Sistema</strong>, envie a lista de atividades (arquivo <code>Código=Descrição</code>, ex.: <code>SOLDOC=Solicitação de Documentos Contábeis</code>) e escolha o departamento. Depois, na obrigação, troque o checklist pela atividade da integração e atualize as tarefas abertas. Cole aqui o ID do Sistema e o <strong>código</strong> (SOLDOC). Use o usuário <strong>gclickbot</strong> (a aba Apelidos do G-Click serve para ligar outros usuários). Sem código, o painel usa a API antiga com o ID do Sistema, no checklist atual.</p>
    <p className="soon">Para clientes <strong>sem e-mail</strong>, a integração não marca o X no e-mail do G-Click: tire a atividade &quot;Enviar para o cliente&quot; desses clientes (atividades personalizadas por cliente) ou marque o X à mão. O painel continua mandando o WhatsApp.</p>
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
