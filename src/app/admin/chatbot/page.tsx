import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { exigirUsuario } from '@/lib/session';
import { digisacLeituraPronta } from '@/lib/services/digisac';
import { lerCred } from '@/lib/services/gclick';
import { iaLigada } from '@/lib/services/ia-comum';
import { usoChatbotDoMes } from '@/lib/services/chatbot-conversas';
import { Topo } from '../../components';
import { RoboContvoo } from '../../RoboContvoo';
import { ChatBotConversas } from './ChatBotConversas';
import './chatbot.css';

const usd = (v: number | null) => (v == null ? '—' : `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Chat Bot: o escritório pergunta em português sobre as conversas do WhatsApp (Digisac) e as tarefas do G-Click e o Claude lê e responde. Só leitura. */
export default async function ChatBot() {
  const u = await exigirUsuario('admin');
  const [digisac, gclick, uso] = await Promise.all([digisacLeituraPronta(), lerCred().then((c) => !!c), usoChatbotDoMes(u)]); const ia = iaLigada();
  return (<><Topo u={u} /><main>
    <section className="cb-hero">
      <div className="cb-hero-txt">
        <span className="cb-selo">Contvoo AI</span>
        <h1>Chat <span>Bot</span></h1>
        <p>Pergunte em português sobre o que foi conversado com os clientes no WhatsApp e sobre as tarefas do G-Click. O robô procura, lê, junta as informações e responde com datas e a fonte de cada dado. Ele <strong>só lê</strong>: não envia mensagem nem altera nada.</p>
        <div className="cb-status" aria-label="Fontes conectadas">
          <span className={digisac ? '' : 'off'}><i />{digisac ? 'WhatsApp (Digisac) conectado' : <>Digisac desligado · <Link href="/admin/whatsapp">configurar</Link></>}</span>
          <span className={gclick ? '' : 'off'}><i />{gclick ? 'G-Click conectado' : <>G-Click desligado · <Link href="/admin/gclick">configurar</Link></>}</span>
          <span className={ia ? '' : 'off'}><i />{ia ? 'Claude ligado' : 'Claude desligado (falta a chave no Render)'}</span>
        </div>
      </div>
      <div className="cb-hero-robo" aria-hidden="true"><RoboContvoo size={136} id="rc-cb-hero" /></div>
    </section>

    {(digisac || gclick) && ia
      ? <ChatBotConversas />
      : <div className="msg-err">O Chat Bot precisa da chave do Claude e de pelo menos uma fonte conectada (Digisac ou G-Click). Veja os avisos acima.</div>}

    <details className="cb-cuidados"><summary><ShieldCheck size={20} /> Cuidados e limites<span>Neste mês: {uso.perguntas} pergunta{uso.perguntas === 1 ? '' : 's'} · {usd(uso.custoUsd)}</span></summary>
      <ul>
        <li>Do WhatsApp: áudios não são transcritos (o que foi combinado por voz não aparece) e anexos e imagens não são lidos, só o nome do arquivo.</li>
        <li>Do G-Click: o robô vê o andamento das tarefas (situação, datas, atividades e quem respondeu), não o conteúdo dos documentos.</li>
        <li>Senhas, códigos de acesso, CPF, CNPJ e e-mails saem trocados por marcadores antes de ir ao Claude.</li>
        <li>Fica registrado quem perguntou o quê (só a pergunta), na Auditoria. As conversas e as respostas não são guardadas no painel.</li>
        <li>O robô pode errar ou perder mensagens antigas: confira no Digisac ou no G-Click quando a decisão for importante.</li>
        <li>O custo é aproximado, em dólar, e soma só as perguntas do Chat Bot.</li>
      </ul></details>
  </main></>);
}
