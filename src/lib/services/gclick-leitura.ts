import { AppError } from '../errors';
import { GCLICK_BASE, lerCred, limparMemoriaGclick, todosClientes, token, type Cred, type GclickCliente } from './gclick';
import { mascararDocumentos } from './ia-comum';

/* Leitura das tarefas do G-Click para o Chat Bot do escritório. SÓ GET: nunca responde atividade, nunca cria nem altera nada.
   Endpoints (documentação pública): GET /tarefas (categoria, nome, dataCompetenciaInicio/Fim, size, page), GET /tarefas/{id}/atividades,
   GET /tarefas/{id}/responsaveis e os clientes (já em memória por 10 min em gclick.ts). O que a API não filtra (cliente, situação, vencimento)
   é filtrado aqui, e a resposta diz quantas tarefas foram varridas para o robô não tratar busca parcial como completa. */

export type CategoriaGclick = 'Obrigacao' | 'Solicitacao';
export type SituacaoGclick = 'abertas' | 'concluidas' | 'todas';
type Tarefa = { id: string; nome?: string; status?: string; clienteId: number; clienteApelido?: string | null; dataCriacao?: string | null; dataCompetencia?: string | null; dataAcao?: string | null;
  dataMeta?: string | null; dataVencimento?: string | null; dataConclusao?: string | null; obrigacao?: { nome?: string; departamento?: { nome?: string } } | null; departamento?: { nome?: string } | null };
type Pagina = { content?: Tarefa[]; last?: boolean; totalElements?: number };

const STATUS: Record<CategoriaGclick, Record<string, string>> = {
  Obrigacao: { A: 'Aberta', S: 'Aguardando', C: 'Concluída', D: 'Dispensada', E: 'Retificando', O: 'Retificada (concluída)' },
  Solicitacao: { A: 'Aberta/autorizada', S: 'Solicitada (aguardando autorização)', P: 'Solicitada por e-mail (aguardando autorização)', Q: 'Solicitada pelo cliente (aguardando autorização)', C: 'Concluída', F: 'Finalizada', X: 'Cancelada' },
};
const ABERTAS = new Set(['A', 'S', 'E', 'P', 'Q']);
const POR_PAGINA = 1000, PAGINAS_MAX = 15, EM_PARALELO = 5, PRAZO_MS = 45_000;

const normalizar = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const digitos = (s?: string | null) => (s ?? '').replace(/\D/g, '');
const dataBr = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—');
const ultimoDia = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
const hojeBr = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const somaMeses = (iso: string, n: number) => { const d = new Date(`${iso.slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const somaDias = (iso: string, n: number) => new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

async function credOuErro(): Promise<Cred> { const c = await lerCred(); if (!c) throw new AppError('O G-Click ainda não foi ligado ao painel (client_id e client_secret em Configurações → API do G-Click).'); return c; }
async function gclickGet<T>(t: string, caminho: string, tolerante = false): Promise<T | null> {
  let r: Response;
  try { r = await fetch(`${GCLICK_BASE}${caminho}`, { headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) }); }
  catch { throw new AppError('O G-Click não respondeu a tempo. Tente de novo.'); }
  if (r.status === 401) { limparMemoriaGclick(); throw new AppError('O G-Click pediu para entrar de novo. Tente a pergunta outra vez.'); }
  if (!r.ok) { if (tolerante) return null; const corpo = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160); throw new AppError(`O G-Click respondeu com erro ${r.status}${corpo ? `: ${corpo}` : ''}.`); }
  return (await r.json()) as T;
}

export type FiltroTarefas = { cliente?: string; tarefa?: string; categoria?: CategoriaGclick; situacao?: SituacaoGclick;
  competenciaDesde?: string; competenciaAte?: string; vencimentoDesde?: string; vencimentoAte?: string; limite?: number };
export type ResultadoTarefas = { cabecalho: string; linhas: string[] };

const nomeDoCliente = (c?: GclickCliente | null, t?: Tarefa) => mascararDocumentos((c?.apelido || t?.clienteApelido || c?.nome || `Cliente ${t?.clienteId ?? '?'}`).trim());

/** Tarefas do G-Click (obrigações ou solicitações) filtradas, da de vencimento mais próximo para a mais distante. */
export async function buscarTarefasGclick(f: FiltroTarefas): Promise<ResultadoTarefas> {
  const cred = await credOuErro(); const t = await token(cred); const categoria: CategoriaGclick = f.categoria ?? 'Obrigacao';
  const limite = Math.max(1, Math.min(f.limite ?? 60, 150)); const situacao = f.situacao ?? 'todas';
  const hoje = hojeBr(); const avisos: string[] = [];

  // cliente (texto, apelido ou CNPJ): a API de tarefas não filtra por cliente, então achamos os ids aqui
  let alvo: Set<number> | null = null; let nomesAlvo: string[] = []; const clientes = await todosClientes(cred); const porId = new Map(clientes.map((c) => [c.id, c]));
  if (f.cliente) {
    const txt = normalizar(f.cliente.trim()); const dig = digitos(f.cliente);
    const achados = clientes.filter((c) => normalizar(`${c.nome} ${c.apelido ?? ''}`).includes(txt) || (dig.length >= 8 && digitos(c.inscricao).includes(dig)));
    if (!achados.length) return { cabecalho: `Nenhum cliente do G-Click com "${f.cliente}". Tente outro pedaço do nome ou o CNPJ.`, linhas: [] };
    alvo = new Set(achados.map((c) => c.id)); nomesAlvo = achados.slice(0, 8).map((c) => nomeDoCliente(c));
    if (achados.length > 8) nomesAlvo.push(`… e mais ${achados.length - 8}`);
  }

  // janela de competência pedida à API (o que ela filtra); sem datas, uma janela padrão que é dita no cabeçalho
  let de = f.competenciaDesde, ate = f.competenciaAte;
  if (!de && !ate && (f.vencimentoDesde || f.vencimentoAte)) { de = somaDias(f.vencimentoDesde ?? f.vencimentoAte!, -62); ate = somaDias(f.vencimentoAte ?? f.vencimentoDesde!, 31); avisos.push('janela de competência derivada do vencimento'); }
  if (!de && !ate) {
    if (alvo) { de = somaMeses(hoje, -12); ate = ultimoDia(Number(somaMeses(hoje, 1).slice(0, 4)), Number(somaMeses(hoje, 1).slice(5, 7))); avisos.push('sem período informado: competências dos últimos 12 meses até o próximo mês'); }
    else { de = `${hoje.slice(0, 7)}-01`; ate = ultimoDia(Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7))); avisos.push('sem período informado: só a competência deste mês'); }
  }
  de = de ?? '2000-01-01'; ate = ate ?? '2100-12-31';

  /** Baixa as páginas do período. `comNome`: pede também o filtro de nome à API (reduz muito o volume, mas ela pode ser sensível a acento). */
  const varrer = async (comNome: boolean) => {
    const pagina = (n: number) => {
      const q = new URLSearchParams({ categoria, dataCompetenciaInicio: de!, dataCompetenciaFim: ate!, size: String(POR_PAGINA), page: String(n) });
      if (comNome && f.tarefa?.trim()) q.set('nome', f.tarefa.trim());
      return gclickGet<Pagina>(t, `/tarefas?${q}`) as Promise<Pagina>;
    };
    const inicio = Date.now(); const todas: Tarefa[] = []; let fim = false; let total = 0; let proxima = 0;
    while (!fim && proxima < PAGINAS_MAX && Date.now() - inicio < PRAZO_MS) {
      const numeros = Array.from({ length: Math.min(proxima === 0 ? 1 : EM_PARALELO, PAGINAS_MAX - proxima) }, (_, i) => proxima + i);
      const lotes = await Promise.all(numeros.map(pagina)); proxima += numeros.length;
      for (const p of lotes) { total = Math.max(total, Number(p.totalElements ?? 0)); todas.push(...(p.content ?? [])); if (p.last || !p.content?.length) fim = true; }
      if (total && todas.length >= total) fim = true;
    }
    return { todas, total, completa: fim };
  };
  const nomeBusca = f.tarefa ? normalizar(f.tarefa.trim()) : '';
  const filtrar = (todas: Tarefa[]) => todas.filter((x) => {
    if (alvo && !alvo.has(x.clienteId)) return false;
    if (nomeBusca && !normalizar(x.nome ?? x.obrigacao?.nome ?? '').includes(nomeBusca)) return false;
    const st = x.status ?? ''; if (situacao === 'abertas' && !ABERTAS.has(st)) return false; if (situacao === 'concluidas' && ABERTAS.has(st)) return false;
    const v = x.dataVencimento ?? ''; if (f.vencimentoDesde && (!v || v < f.vencimentoDesde)) return false; if (f.vencimentoAte && (!v || v > f.vencimentoAte)) return false;
    return true;
  });
  let { todas, total, completa } = await varrer(true);
  let achadas = filtrar(todas);
  if (!achadas.length && f.tarefa?.trim()) { // a API pode comparar o nome com acento: tenta de novo sem o filtro de nome e filtra aqui
    ({ todas, total, completa } = await varrer(false)); achadas = filtrar(todas); avisos.push('o filtro de nome do G-Click não achou nada; busquei o período inteiro e filtrei o nome aqui');
  }
  const lista = achadas.sort((a, b) => (a.dataVencimento ?? '9999').localeCompare(b.dataVencimento ?? '9999') || nomeDoCliente(porId.get(a.clienteId), a).localeCompare(nomeDoCliente(porId.get(b.clienteId), b), 'pt-BR'));

  const porStatus = new Map<string, number>(); for (const x of lista) { const r = STATUS[categoria][x.status ?? ''] ?? x.status ?? '?'; porStatus.set(r, (porStatus.get(r) ?? 0) + 1); }
  const resumo = [...porStatus].map(([s, n]) => `${n} ${s.toLowerCase()}`).join(', ');
  const vencidas = lista.filter((x) => ABERTAS.has(x.status ?? '') && x.dataVencimento && x.dataVencimento < hoje).length;
  const linhas = lista.slice(0, limite).map((x) => {
    const cli = nomeDoCliente(porId.get(x.clienteId), x); const dep = x.obrigacao?.departamento?.nome ?? x.departamento?.nome;
    return `- [tarefa ${x.id}] ${cli} | ${mascararDocumentos(x.nome ?? x.obrigacao?.nome ?? '(sem nome)')} | ${STATUS[categoria][x.status ?? ''] ?? x.status ?? '?'} | competência ${dataBr(x.dataCompetencia)} | vencimento ${dataBr(x.dataVencimento)}${x.dataConclusao ? ` | concluída em ${dataBr(x.dataConclusao)}` : ''}${dep ? ` | ${dep}` : ''}`;
  });
  const cab = [
    `G-CLICK — ${categoria === 'Obrigacao' ? 'obrigações' : 'solicitações'}${alvo ? ` de: ${nomesAlvo.join('; ')}` : ''}${f.tarefa ? `; tarefa com "${f.tarefa}"` : ''}; competência ${dataBr(de)} a ${dataBr(ate)}${f.vencimentoDesde || f.vencimentoAte ? `; vencimento ${dataBr(f.vencimentoDesde)} a ${dataBr(f.vencimentoAte)}` : ''}${situacao !== 'todas' ? `; só ${situacao}` : ''}.`,
    `${lista.length} tarefa(s) encontradas${resumo ? ` (${resumo})` : ''}${vencidas ? `; ${vencidas} aberta(s) com vencimento já passado (hoje é ${dataBr(hoje)})` : ''}${lista.length > linhas.length ? `; mostrando as ${linhas.length} de vencimento mais próximo` : ''}.`,
    completa ? `Varridas todas as ${todas.length} tarefas do período.` : `BUSCA INCOMPLETA: varridas ${todas.length}${total ? ` de ${total}` : ''} tarefas do período; use um período menor ou filtre por cliente/tarefa.`,
    ...(avisos.length ? [`Obs.: ${avisos.join('; ')}.`] : []),
    'Dados do G-Click (somente leitura).',
  ].join(' ');
  return { cabecalho: cab, linhas };
}

type Atividade = { id: string; nome?: string; ordem?: number | string; tipo?: string; respondida?: boolean; respondidaPor?: string | null; respondidaEm?: string | null;
  arquivos?: { nome?: string }[] | null; resposta?: { nome?: string | null; data?: string | null; hora?: string | null; usuario?: { nome?: string | null } | null } | null };
type Responsavel = { nome?: string; apelido?: string; usuario?: { nome?: string; apelido?: string } | null };

/** As atividades (checklist) de uma tarefa e quem é o responsável, como o G-Click devolve. */
export async function detalharTarefaGclick(tarefaId: string): Promise<ResultadoTarefas> {
  if (!/^[\d.]+$/.test(tarefaId)) throw new AppError('Número de tarefa inválido: use o id que aparece na lista (ex.: 4.141469).');
  const t = await token(await credOuErro());
  const [ativ, resp] = await Promise.all([gclickGet<Atividade[]>(t, `/tarefas/${encodeURIComponent(tarefaId)}/atividades`), gclickGet<Responsavel[] | { content?: Responsavel[] }>(t, `/tarefas/${encodeURIComponent(tarefaId)}/responsaveis`, true)]);
  const lista = (Array.isArray(ativ) ? ativ : []).slice().sort((a, b) => Number(a.ordem) - Number(b.ordem));
  const rs = (Array.isArray(resp) ? resp : resp?.content ?? []).map((r) => r.nome ?? r.usuario?.nome ?? r.apelido ?? r.usuario?.apelido).filter((n): n is string => !!n);
  const linhas = lista.map((a) => {
    const quem = a.respondidaPor ?? a.resposta?.usuario?.nome; const quando = a.respondidaEm ?? (a.resposta?.data ? `${dataBr(a.resposta.data)}${a.resposta.hora ? ` ${a.resposta.hora.slice(0, 5)}` : ''}` : null);
    const arqs = (a.arquivos ?? []).map((x) => x.nome).filter(Boolean);
    return `${a.ordem}. ${mascararDocumentos(a.nome ?? '(sem nome)')} [${a.tipo ?? '?'}] — ${a.respondida ? `respondida${quem ? ` por ${quem}` : ''}${quando ? ` em ${quando}` : ''}${a.resposta?.nome ? `: "${mascararDocumentos(a.resposta.nome)}"` : ''}` : 'PENDENTE'}${arqs.length ? ` | arquivos: ${arqs.join(', ')}` : ''}`;
  });
  const feitas = lista.filter((a) => a.respondida).length;
  return { cabecalho: `G-CLICK — tarefa ${tarefaId}: ${lista.length} atividade(s), ${feitas} respondida(s), ${lista.length - feitas} pendente(s). Responsáveis: ${rs.length ? rs.join(', ') : 'não informados pela API'}. Dados do G-Click (somente leitura).`, linhas };
}
