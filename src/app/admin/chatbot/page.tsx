import Link from 'next/link';
import { exigirUsuario } from '@/lib/session';
import { digisacLeituraPronta } from '@/lib/services/digisac';
import { iaLigada } from '@/lib/services/ia-comum';
import { usoChatbotDoMes } from '@/lib/services/chatbot-conversas';
import { Topo } from '../../components';
import { ChatBotConversas } from './ChatBotConversas';

const usd = (v: number | null) => (v == null ? '—' : `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Chat Bot: o escritório pergunta em português sobre as conversas do WhatsApp (Digisac) e o Claude lê e responde. Só leitura. */
export default async function ChatBot() {
  const u = await exigirUsuario('admin');
  const [digisac, uso] = await Promise.all([digisacLeituraPronta(), usoChatbotDoMes(u)]); const ia = iaLigada();
  return (<><Topo u={u} /><main>
    <h1>Chat Bot — pergunte sobre as conversas</h1>
    <p className="soon">Pergunte em português sobre o que foi conversado com os clientes pelo WhatsApp (Digisac): o que ficou combinado, se o cliente enviou um arquivo, quem pediu boleto na semana, quem reclamou. O robô procura o cliente, lê as mensagens e responde mostrando datas e quem falou. Ele <strong>só lê</strong>: não envia mensagem a ninguém.</p>
    {!digisac && <div className="msg-err">O Digisac ainda não está configurado. <Link href="/admin/whatsapp">Salve o endereço e a chave em WhatsApp (Digisac)</Link> para o Chat Bot enxergar as conversas.</div>}
    {!ia && <div className="msg-err">A chave do Claude não está ligada (falta a <code>ANTHROPIC_API_KEY</code> no Render).</div>}
    {digisac && ia && <ChatBotConversas />}
    <div className="card"><h2>Cuidados</h2><ul className="soon" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>
      <li>Áudios não são transcritos: o que foi combinado por voz não aparece. Anexos e imagens também não são lidos, só o nome do arquivo.</li>
      <li>Senhas, códigos de acesso, CPF, CNPJ e e-mails saem trocados por marcadores antes de ir ao Claude.</li>
      <li>Fica registrado quem perguntou o quê (só a pergunta), na Auditoria. As conversas e as respostas não são guardadas no painel.</li>
      <li>O robô pode errar ou perder mensagens antigas: confira no Digisac quando a decisão for importante.</li>
      <li>Neste mês: {uso.perguntas} pergunta{uso.perguntas === 1 ? '' : 's'} · custo aproximado {usd(uso.custoUsd)}.</li></ul></div>
  </main></>);
}
