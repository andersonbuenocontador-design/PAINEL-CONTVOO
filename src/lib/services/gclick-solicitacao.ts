import { z } from 'zod';
import { query, tx } from '../db';
import { Actor, AppError, exigirAdmin } from '../errors';
import { registrar } from './auditoria';
import { soDigitos } from '../cnpj';
import { competenciaSchema } from './documentos';
import { mesPorExtenso } from './integracao';
import { GCLICK_BASE, celularDe, lerCred, todosClientes, token, type Cred, type GclickCliente } from './gclick';
import { enviarWhatsappDigisac } from './digisac';
import { SOLICITACAO_PADRAO, TAMANHO_MAX_SOLICITACAO, TAREFA_PADRAO, competenciaAbreviada, montarSolicitacao } from '../mensagem-solicitacao';

/* "Solicitação de documentos" do G-Click em um clique:
   - quem TEM e-mail no G-Click: o painel dá o ✔ na 1ª atividade da tarefa (POST /atividades/resposta), igual ao botão verde
     do G-Click; o G-Click então manda o e-mail dele sozinho (atividade "Enviar para o cliente", AUTO);
   - quem NÃO tem e-mail: o painel manda a mensagem padrão pelo WhatsApp (Digisac).
   Cada tarefa/canal é registrado em gclick_envios: um segundo clique nunca manda de novo. */

/** codigoCheck / codigoEnvio: "código de integração" das atividades na obrigação do G-Click. Com eles o painel usa a API
 *  /v2/atividades/resposta ("Baixa Atividade", para o próprio escritório); sem eles, a /atividades/resposta (só parceiros). */
export type ConfigSolicitacao = { sistema: string; usuario: string; tarefa: string; motivoSemEmail: string; mensagem: string; mensagemPersonalizada: boolean; codigoCheck: string; codigoEnvio: string };
export const MOTIVO_PADRAO = 'Empresa não tem e-mail cadastrado';
const CHAVE = 'gclick_solicitacao';

export async function lerConfigSolicitacao(): Promise<ConfigSolicitacao> {
  const v = (await query(`SELECT valor FROM configuracoes WHERE chave=$1`, [CHAVE])).rows[0]?.valor as string | undefined;
  let j: Partial<ConfigSolicitacao> = {}; try { j = v ? JSON.parse(v) : {}; } catch { /* config inválida: usa o padrão */ }
  return { sistema: j.sistema ?? '', usuario: j.usuario || 'gclickbot', tarefa: j.tarefa || TAREFA_PADRAO, motivoSemEmail: j.motivoSemEmail || MOTIVO_PADRAO, mensagem: j.mensagem || SOLICITACAO_PADRAO, mensagemPersonalizada: !!j.mensagem, codigoCheck: j.codigoCheck ?? '', codigoEnvio: j.codigoEnvio ?? '' };
}
/** O G-Click mostra a atividade da integração como "SOLDOC - Solicitação de Documentos Contábeis": fica só o código. */
export const codigoDe = (v: string) => v.trim().replace(/^(\S+)\s+-\s+.*$/s, '$1').trim();
const configSchema = z.object({
  sistema: z.string().trim().max(100),
  usuario: z.string().trim().max(100).transform((v) => v || 'gclickbot'),
  tarefa: z.string().trim().min(3, 'Informe o nome da tarefa do G-Click.').max(200),
  motivoSemEmail: z.string().trim().max(200).optional().transform((v) => v || MOTIVO_PADRAO),
  codigoCheck: z.string().trim().max(300).optional().transform((v) => codigoDe(v ?? '')).refine((v) => v.length <= 60 && !/\s/.test(v), 'Código da atividade inválido: use só o código (ex.: SOLDOC), sem espaços.'),
  codigoEnvio: z.string().trim().max(300).optional().transform((v) => codigoDe(v ?? '')).refine((v) => v.length <= 60 && !/\s/.test(v), 'Código do X inválido: use só o código, sem espaços.'),
  mensagem: z.string().transform((v) => v.replace(/\r\n/g, '\n').trim()).refine((v) => v.length <= TAMANHO_MAX_SOLICITACAO, `Mensagem muito longa (máx. ${TAMANHO_MAX_SOLICITACAO} caracteres).`),
});
export async function salvarConfigSolicitacao(actor: Actor, input: z.input<typeof configSchema>) {
  exigirAdmin(actor); const d = configSchema.parse(input);
  const valor = JSON.stringify({ sistema: d.sistema, usuario: d.usuario, tarefa: d.tarefa, motivoSemEmail: d.motivoSemEmail, codigoCheck: d.codigoCheck, codigoEnvio: d.codigoEnvio, mensagem: d.mensagem && d.mensagem !== SOLICITACAO_PADRAO.trim() ? d.mensagem : '' });
  await tx(async (c) => {
    await c.query(`INSERT INTO configuracoes(chave,valor,atualizado_por) VALUES ($1,$2,$3) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_por=EXCLUDED.atualizado_por, atualizado_em=now()`, [CHAVE, valor, actor.id]);
    await registrar(c, { usuarioId: actor.id, acao: 'gclick.solicitacao_configurar', entidade: 'configuracao', detalhes: { tarefa: d.tarefa, sistema: !!d.sistema, codigos: !!(d.codigoCheck || d.codigoEnvio) } });
  });
}

type Tarefa = { id: string; nome: string; status: string; clienteId: number; clienteInscricao?: string | null; clienteApelido?: string | null; dataCompetencia?: string | null; dataVencimento?: string | null };
type Atividade = { id: string; nome: string; ordem: string | number; tipo: string; respondida: boolean; resposta?: { nome?: string | null } | null };
export type ItemSolicitacao = { tarefaId: string; clienteId: number; empresa: string; inscricao: string; emails: number; celular: string | null;
  empresaId: string | null; vencimento: string | null; envio: Envio | null; /** marcação no G-Click (✔, ou X + ✔ para quem não tem e-mail) */ gclick: Envio | null };
type Envio = { status: string; detalhe: string | null; em: string };
export type PreviaSolicitacao = { competencia: string; mes: string; tarefa: string; total: number; concluidas: number;
  porEmail: ItemSolicitacao[]; porWhatsapp: ItemSolicitacao[]; semContato: ItemSolicitacao[] };

const ABERTA = new Set(['A', 'S', 'E', 'P', 'Q']); // não concluída/dispensada/cancelada/finalizada
const emailValido = (e?: string | null) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((e ?? '').trim());
const ultimoDia = (c: string) => new Date(Date.UTC(Number(c.slice(0, 4)), Number(c.slice(5, 7)), 0)).toISOString().slice(0, 10);
const dataBr = (d?: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

async function gclickGet<T>(t: string, caminho: string): Promise<T> {
  let r: Response;
  try { r = await fetch(`${GCLICK_BASE}${caminho}`, { headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, signal: AbortSignal.timeout(60000) }); }
  catch { throw new AppError('O G-Click não respondeu a tempo. Tente de novo.'); }
  if (!r.ok) throw new AppError(`O G-Click respondeu com erro ${r.status}.`);
  return (await r.json()) as T;
}
/** Tarefas da competência com o nome configurado (o filtro "nome" do G-Click é parcial: confere o nome exato aqui). */
async function tarefasDaCompetencia(t: string, nome: string, comp: string): Promise<Tarefa[]> {
  const lista: Tarefa[] = [];
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ categoria: 'Obrigacao', nome, dataCompetenciaInicio: `${comp}-01`, dataCompetenciaFim: ultimoDia(comp), size: '1000', page: String(page) });
    const p = await gclickGet<{ content?: Tarefa[]; last?: boolean }>(t, `/tarefas?${q}`);
    lista.push(...(p.content ?? [])); if (p.last || !p.content?.length) break;
  }
  const alvo = nome.trim().toLowerCase();
  return lista.filter((x) => (x.nome ?? '').trim().toLowerCase() === alvo && (x.dataCompetencia ?? '').startsWith(comp));
}

async function credOuErro(): Promise<Cred> { const c = await lerCred(); if (!c) throw new AppError('Ligue o G-Click primeiro (client_id e client_secret).'); return c; }

async function montarPrevia(c: Cred, comp: string, cfg: ConfigSolicitacao) {
  const t = await token(c);
  const [tarefas, clientes] = await Promise.all([tarefasDaCompetencia(t, cfg.tarefa, comp), todosClientes(c)]);
  const porId = new Map<number, GclickCliente>(clientes.map((x) => [x.id, x]));
  const ids = [...new Set(tarefas.map((x) => x.clienteId))];
  const painel = new Map<number, { id: string; whatsapp: string | null }>((await query(`SELECT id, whatsapp, gclick_id::float8 g FROM empresas WHERE gclick_id = ANY($1::bigint[])`, [ids])).rows.map((r) => [Number(r.g), { id: r.id as string, whatsapp: r.whatsapp as string | null }]));
  const envios = new Map<string, { status: string; detalhe: string | null; em: string }>((await query(`SELECT tarefa_id, canal, status, detalhe, enviado_em FROM gclick_envios WHERE tarefa_id = ANY($1::text[])`, [tarefas.map((x) => x.id)])).rows
    .map((r) => [`${r.tarefa_id}|${r.canal}`, { status: r.status as string, detalhe: r.detalhe as string | null, em: new Date(r.enviado_em).toISOString() }]));
  const previa: PreviaSolicitacao = { competencia: comp, mes: mesPorExtenso(comp), tarefa: cfg.tarefa, total: tarefas.length, concluidas: 0, porEmail: [], porWhatsapp: [], semContato: [] };
  for (const x of tarefas) {
    if (!ABERTA.has(x.status)) { previa.concluidas++; continue; }
    const cli = porId.get(x.clienteId); const emp = painel.get(x.clienteId);
    const emails = (cli?.emails ?? []).filter((e) => emailValido(e.email)).length;
    const celular = emp?.whatsapp || celularDe(cli?.telefones);
    const canal = emails ? 'gclick' : 'whatsapp';
    const item: ItemSolicitacao = { tarefaId: x.id, clienteId: x.clienteId, empresa: (cli?.apelido || x.clienteApelido || cli?.nome || `Cliente ${x.clienteId}`).trim(),
      inscricao: soDigitos(x.clienteInscricao || cli?.inscricao || ''), emails, celular: celular ?? null, empresaId: emp?.id ?? null, vencimento: x.dataVencimento ?? null, envio: envios.get(`${x.id}|${canal}`) ?? null, gclick: envios.get(`${x.id}|gclick`) ?? null };
    (emails ? previa.porEmail : celular ? previa.porWhatsapp : previa.semContato).push(item);
  }
  const ordem = (a: ItemSolicitacao, b: ItemSolicitacao) => a.empresa.localeCompare(b.empresa, 'pt-BR');
  previa.porEmail.sort(ordem); previa.porWhatsapp.sort(ordem); previa.semContato.sort(ordem);
  return { previa, t };
}

/** Prévia: só lê (G-Click e painel). Nada é enviado. */
export async function previaSolicitacao(actor: Actor, competencia: string): Promise<PreviaSolicitacao> {
  exigirAdmin(actor); const comp = competenciaSchema.parse(competencia);
  return (await montarPrevia(await credOuErro(), comp, await lerConfigSolicitacao())).previa;
}

/** Reserva a tarefa/canal antes de enviar (dois cliques ao mesmo tempo não mandam duas vezes). Falha anterior pode ser tentada de novo. */
async function reservar(actor: Actor, it: ItemSolicitacao, canal: 'gclick' | 'whatsapp', comp: string) {
  const r = await query(
    `INSERT INTO gclick_envios(tarefa_id,canal,competencia,cliente_id,status,enviado_por) VALUES ($1,$2,$3,$4,'enviando',$5)
     ON CONFLICT (tarefa_id,canal) DO UPDATE SET status='enviando', detalhe=NULL, enviado_por=EXCLUDED.enviado_por, enviado_em=now() WHERE gclick_envios.status='erro'
     RETURNING tarefa_id`, [it.tarefaId, canal, comp, it.clienteId, actor.id]);
  return !!r.rowCount;
}
const concluir = (it: ItemSolicitacao, canal: string, ok: boolean, detalhe: string | null) =>
  query(`UPDATE gclick_envios SET status=$3, detalhe=$4, enviado_em=now() WHERE tarefa_id=$1 AND canal=$2`, [it.tarefaId, canal, ok ? 'ok' : 'erro', detalhe?.slice(0, 300) ?? null]);
const msgErro = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** O G-Click recusou a própria API (erro 5xx/401/403): a mesma recusa vai se repetir em todas as tarefas. */
class ApiRecusada extends AppError {}
/** A tarefa não tem a atividade com o código configurado (código errado ou a obrigação ainda sem a atividade da integração). */
class SemAtividade extends AppError {}
/** Depois de tantas recusas seguidas da API, o lote para (não adianta tentar centenas de tarefas iguais). */
const RECUSAS_PARA_PARAR = 3;
/** Tarefas seguidas sem a atividade da integração (e nenhuma deu certo) para parar: mais que um lote inteiro. */
const SEM_ATIVIDADE_PARA_PARAR = 6;
/** Quem falhou por não ter a atividade vai para o fim da fila (senão as mesmas tarefas fariam o lote parar sempre). */
const semAtividadeAntes = (e: Envio | null) => /nenhuma atividade com o código/i.test(e?.detalhe ?? '');
const porUltimoSemAtividade = <T,>(l: T[], envio: (x: T) => Envio | null) => [...l].sort((a, b) => Number(semAtividadeAntes(envio(a))) - Number(semAtividadeAntes(envio(b))));
function controleRecusas() {
  let seguidas = 0, semAtividade = 0, sucessos = 0, motivo: string | null = null;
  return {
    get parado() { return motivo; },
    ok() { seguidas = 0; sucessos++; },
    falhou(e: unknown) {
      if (e instanceof ApiRecusada) { if (++seguidas >= RECUSAS_PARA_PARAR) motivo ??= e.message; return; }
      seguidas = 0;
      // se nenhuma tarefa deu certo e as primeiras não têm a atividade, é configuração: não adianta tentar as outras centenas
      if (e instanceof SemAtividade && sucessos === 0 && ++semAtividade >= SEM_ATIVIDADE_PARA_PARAR) motivo ??= e.message;
    },
  };
}
/** Código de rastreio que o G-Click devolve nos erros (o suporte acha a falha por ele). */
export function rastreioGclick(corpo: string) { return corpo.match(/"traceId"\s*:\s*"([^"]+)"/)?.[1] ?? null; }

/** Até `limite` de cada vez, `paralelo` ao mesmo tempo (o G-Click e o Digisac não gostam de rajadas). */
async function emLotes<T>(itens: T[], paralelo: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < itens.length; i += paralelo) await Promise.all(itens.slice(i, i + paralelo).map(fn));
}
export type Resultado = { enviados: number; erros: number; pulados: number; primeiroErro: string | null; marcados?: number;
  /** tarefas não tentadas porque o G-Click recusou a API várias vezes seguidas (ficam para o próximo clique) */ naoTentadas?: number; parouPor?: string | null };

const lerAtividades = async (t: string, it: ItemSolicitacao) =>
  [...await gclickGet<Atividade[]>(t, `/tarefas/${encodeURIComponent(it.tarefaId)}/atividades`)].sort((a, b) => Number(a.ordem) - Number(b.ordem));
/** As duas atividades da tarefa: o checklist ("Solicitação de Documentos Contábeis") e o envio ao cliente ("Enviar para o cliente", AUTO). */
function atividades(lista: Atividade[], cfg: ConfigSolicitacao) {
  const check = lista.find((a) => a.nome?.trim().toLowerCase() === cfg.tarefa.trim().toLowerCase()) ?? lista.find((a) => a.tipo === 'C') ?? lista[0];
  const envio = lista.find((a) => a !== check && (a.tipo === 'E' || /enviar para o cliente/i.test(a.nome ?? '')));
  return { check, envio };
}
/** POST /atividades/resposta (o mesmo que os botões do G-Click). `extras`: resposta "N" (o X vermelho) e o motivo. */
async function postarResposta(t: string, cfg: ConfigSolicitacao, it: ItemSolicitacao, comp: string, atividadeId: string, extras: Record<string, string> = {}) {
  if (!it.inscricao) throw new AppError('Cliente sem CNPJ/CPF no G-Click.');
  const fd = new FormData();
  fd.set('idAtividade', atividadeId); fd.set('competencia', comp.replace('-', '')); fd.set('inscricao', it.inscricao); fd.set('usuario', cfg.usuario); if (cfg.sistema) fd.set('sistema', cfg.sistema); // código de parceiro: só se o escritório tiver
  for (const [k, v] of Object.entries(extras)) fd.set(k, v);
  let r: Response;
  try { r = await fetch(`${GCLICK_BASE}/atividades/resposta`, { method: 'POST', headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, body: fd, signal: AbortSignal.timeout(60000) }); }
  catch { throw new AppError('O G-Click não respondeu a tempo.'); }
  const corpo = await r.text().catch(() => '');
  if (r.status >= 500 || r.status === 401 || r.status === 403) { const tr = rastreioGclick(corpo);
    console.error('[gclick resposta]', r.status, it.tarefaId, tr ?? corpo.slice(0, 200));
    throw new ApiRecusada(`O G-Click não aceitou o ✔/X pela API (erro ${r.status}${tr ? `, código de rastreio ${tr}` : ''})${cfg.sistema ? '' : '. Ele pode exigir cadastro como sistema parceiro: peça ao suporte do G-Click o código do campo "sistema" para a API /atividades/resposta'}. Por enquanto, marque no G-Click à mão.`); }
  if (!r.ok) throw new AppError(`G-Click recusou (${r.status}): ${corpo.slice(0, 200) || 'sem detalhe'}`);
  // o G-Click às vezes responde 200 com {"status":"erro","msg":...}
  if (/"status"\s*:\s*"erro"/i.test(corpo)) { const m = corpo.match(/"msg"\s*:\s*"([^"]*)"/); throw new AppError(`G-Click: ${m?.[1] ?? corpo.slice(0, 200)}`); }
}
const resp = (a?: Atividade) => (a?.resposta?.nome ?? '').toUpperCase();

/** Integração "Baixa Atividade" (Plug N Play do G-Click: Configurações → Integrações & API → + Criar Integração → Baixa Atividade):
 *  o escritório cadastra o painel como sistema parceiro, o G-Click mostra o "ID do Sistema" (vai no campo `sistema`) e as
 *  atividades da integração vêm de uma lista Código=Descrição (o código vai no `idAtividade`). Com os dois configurados, o painel usa a v2. */
export const usaIntegracao = (cfg: ConfigSolicitacao) => !!cfg.codigoCheck;
const textoErroGclick = (corpo: string) => corpo.match(/"mensagem"\s*:\s*"([^"]*)"/)?.[1] ?? corpo.match(/"mensagemDesenvolvedor"\s*:\s*"([^"]*)"/)?.[1] ?? corpo.match(/"mensagemUsuario"\s*:\s*"([^"]*)"/)?.[1] ?? corpo.slice(0, 200);

/** POST /v2/atividades/resposta: acha a atividade pelo código de integração + CNPJ + competência.
 *  REALIZAR = ✔; IMPEDIR (com obs) = X. 409 = já realizada: conta como feito ('ja'). */
async function postarV2(t: string, cfg: ConfigSolicitacao, it: ItemSolicitacao, comp: string, codigo: string, status: 'REALIZAR' | 'IMPEDIR', obs?: string): Promise<'ok' | 'ja'> {
  if (!it.inscricao) throw new AppError('Cliente sem CNPJ/CPF no G-Click.');
  if (!cfg.sistema) throw new ApiRecusada('Falta o "ID do Sistema" da integração Baixa Atividade (G-Click → Configurações → Integrações & API). Cole-o em "ID do Sistema" na configuração.');
  const enviar = async (usuario: string) => {
    const fd = new FormData();
    fd.set('inscricao', it.inscricao); fd.set('idAtividade', codigo); fd.set('competencia', comp.replace('-', '')); fd.set('usuario', usuario); fd.set('status', status);
    fd.set('sistema', cfg.sistema); if (obs) fd.set('obs', obs);
    let r: Response;
    try { r = await fetch(`${GCLICK_BASE}/v2/atividades/resposta`, { method: 'POST', headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, body: fd, signal: AbortSignal.timeout(60000) }); }
    catch { throw new AppError('O G-Click não respondeu a tempo.'); }
    return { status: r.status, corpo: await r.text().catch(() => '') };
  };
  const usuarioNaoLigado = (x: { status: number; corpo: string }) => (x.status === 400 || x.status === 404) && /usu[aá]rio/i.test(textoErroGclick(x.corpo)) && /n[aã]o\s+(foi\s+)?encontrad/i.test(textoErroGclick(x.corpo));
  let r = await enviar(cfg.usuario);
  // a documentação do G-Click pede "gclickbot" para automações: se o usuário configurado não estiver ligado à integração, usa ele
  if (usuarioNaoLigado(r) && cfg.usuario !== 'gclickbot') r = await enviar('gclickbot');
  if (r.status === 409) return 'ja';
  if (r.status >= 200 && r.status < 300) return 'ok';
  const msg = textoErroGclick(r.corpo);
  if (r.status >= 500 || r.status === 401 || r.status === 403) { const tr = rastreioGclick(r.corpo);
    console.error('[gclick resposta v2]', r.status, it.tarefaId, tr ?? r.corpo.slice(0, 200));
    throw new ApiRecusada(`O G-Click não aceitou a baixa pela API (erro ${r.status}${tr ? `, código de rastreio ${tr}` : ''})${msg && !tr ? `: ${msg}` : ''}. Por enquanto, marque no G-Click à mão.`); }
  if (usuarioNaoLigado(r)) throw new ApiRecusada(`O G-Click não achou o usuário ligado à integração (${msg}). Use "gclickbot" no campo de usuário da configuração.`);
  if (/sistema/i.test(r.corpo) && (r.status === 400 || r.status === 404)) throw new ApiRecusada(`O G-Click recusou o "ID do Sistema" "${cfg.sistema}" (${r.status}: ${msg}). Confira o ID em G-Click → Configurações → Integrações & API → Baixa Atividade → ⚙️ Configurar.`);
  if (r.status === 404 && /nenhuma atividade/i.test(msg)) throw new SemAtividade(`G-Click: nenhuma atividade com o código "${codigo}" nesta tarefa. Confira o código na lista de atividades da integração (e o departamento) e se a atividade da integração está na obrigação e nas tarefas abertas.`);
  throw new AppError(`G-Click recusou (${r.status}): ${msg || 'sem detalhe'}`);
}

/** Cliente COM e-mail: ✔ na 1ª atividade, como o botão verde; o G-Click manda o e-mail ("Enviar para o cliente", AUTO). Confere depois. */
async function responderAtividade(t: string, cfg: ConfigSolicitacao, it: ItemSolicitacao, comp: string): Promise<string | null> {
  if (usaIntegracao(cfg)) {
    // pela integração: o G-Click acha a atividade pelo código; 409 = já estava realizada
    if ((await postarV2(t, cfg, it, comp, cfg.codigoCheck, 'REALIZAR')) === 'ja') return 'já estava realizada no G-Click';
    const { envio } = atividades(await lerAtividades(t, it), cfg);
    if (envio && !envio.respondida) return '✔ dado pela integração; o "Enviar para o cliente" ainda não aparece como enviado no G-Click';
    return null;
  }
  const { check } = atividades(await lerAtividades(t, it), cfg);
  if (!check) throw new AppError('A tarefa não tem atividades no G-Click.');
  if (check.respondida) return 'já estava com ✔ no G-Click';
  await postarResposta(t, cfg, it, comp, check.id);
  const depois = atividades(await lerAtividades(t, it), cfg);
  if (!depois.check?.respondida) throw new AppError('O G-Click aceitou o pedido, mas a atividade continua sem ✔.');
  if (depois.envio && !depois.envio.respondida) return '✔ dado; o "Enviar para o cliente" ainda não aparece como enviado no G-Click';
  return null;
}

/** Cliente SEM e-mail (o ✔ daria erro no G-Click): X na atividade "Enviar para o cliente" com o motivo e depois ✔ no checklist,
 *  como o escritório faz à mão. Confere que ficou X (N) — se o G-Click não aceitar o X pela API, para e avisa. */
async function marcarSemEmail(t: string, cfg: ConfigSolicitacao, it: ItemSolicitacao, comp: string): Promise<string | null> {
  if (usaIntegracao(cfg)) {
    // a integração só realiza as atividades dela: o X no e-mail precisa de um código próprio, ou a tarefa não pode ter o e-mail
    const { envio } = atividades(await lerAtividades(t, it), cfg);
    if (envio && !envio.respondida) {
      if (!cfg.codigoEnvio) throw new AppError('Cliente sem e-mail: a integração não marca o X em "Enviar para o cliente". No G-Click, tire essa atividade dos clientes sem e-mail (atividades personalizadas por cliente) ou marque o X à mão.');
      await postarV2(t, cfg, it, comp, cfg.codigoEnvio, 'IMPEDIR', cfg.motivoSemEmail);
    }
    return (await postarV2(t, cfg, it, comp, cfg.codigoCheck, 'REALIZAR')) === 'ja' ? 'já estava realizada no G-Click' : null;
  }
  let { check, envio } = atividades(await lerAtividades(t, it), cfg);
  if (!check) throw new AppError('A tarefa não tem atividades no G-Click.');
  if (envio && !envio.respondida) {
    await postarResposta(t, cfg, it, comp, envio.id, { resposta: 'N', observacao: cfg.motivoSemEmail });
    ({ check, envio } = atividades(await lerAtividades(t, it), cfg));
    if (!envio?.respondida || resp(envio) !== 'N')
      throw new AppError(`O G-Click não registrou o X em "Enviar para o cliente" pela API${envio?.respondida ? ` (ficou "${resp(envio) || '?'}")` : ''}. Marque o X à mão nesta tarefa.`);
  } else if (envio && resp(envio) !== 'N') throw new AppError(`"Enviar para o cliente" está como "${resp(envio) || '?'}" no G-Click, mas este cliente não tem e-mail: troque para X à mão nesta tarefa.`);
  if (check && !check.respondida) {
    await postarResposta(t, cfg, it, comp, check.id);
    if (!atividades(await lerAtividades(t, it), cfg).check?.respondida) throw new AppError('X registrado, mas o ✔ do checklist não ficou no G-Click.');
    return null;
  }
  return 'já estava marcado no G-Click';
}

const loteSchema = z.object({ competencia: competenciaSchema, teste: z.boolean() });

/** Clique 1: dá o ✔ no G-Click em todas as tarefas abertas de clientes COM e-mail (o G-Click envia o e-mail). `teste`: só a primeira. */
export async function enviarPorGclick(actor: Actor, p: { competencia: string; teste: boolean }): Promise<Resultado> {
  exigirAdmin(actor); const { competencia: comp, teste } = loteSchema.parse(p);
  const cfg = await lerConfigSolicitacao();
  const { previa, t } = await montarPrevia(await credOuErro(), comp, cfg);
  let alvo = porUltimoSemAtividade(previa.porEmail.filter((x) => x.envio?.status !== 'ok' && x.envio?.status !== 'enviando'), (x) => x.envio);
  if (teste) alvo = alvo.slice(0, 1);
  const res: Resultado = { enviados: 0, erros: 0, pulados: 0, primeiroErro: null, naoTentadas: 0, parouPor: null };
  const recusas = controleRecusas();
  await emLotes(alvo, 4, async (it) => {
    if (recusas.parado) { res.naoTentadas!++; return; }
    if (!(await reservar(actor, it, 'gclick', comp))) { res.pulados++; return; }
    try { const d = await responderAtividade(t, cfg, it, comp); await concluir(it, 'gclick', true, d); res.enviados++; recusas.ok(); }
    catch (e) { await concluir(it, 'gclick', false, msgErro(e)); res.erros++; res.primeiroErro ??= `${it.empresa}: ${msgErro(e)}`; recusas.falhou(e); }
  });
  res.parouPor = recusas.parado;
  await registrar({ query } as never, { usuarioId: actor.id, acao: 'gclick.solicitacao_email', entidade: 'gclick', detalhes: { competencia: comp, teste, ...res } });
  return res;
}

/** Clique 2: mensagem padrão pelo WhatsApp (Digisac) para as tarefas abertas de clientes SEM e-mail. `teste`: só a primeira. */
export async function enviarPorWhatsapp(actor: Actor, p: { competencia: string; teste: boolean }): Promise<Resultado> {
  exigirAdmin(actor); const { competencia: comp, teste } = loteSchema.parse(p);
  const cfg = await lerConfigSolicitacao();
  const { previa, t } = await montarPrevia(await credOuErro(), comp, cfg);
  const feito = (e: Envio | null) => e?.status === 'ok' || e?.status === 'enviando';
  // falta o WhatsApp, ou falta o X/✔ no G-Click
  let alvo = porUltimoSemAtividade(previa.porWhatsapp.filter((x) => !feito(x.envio) || !feito(x.gclick)), (x) => x.gclick);
  if (teste) alvo = alvo.slice(0, 1);
  const base = (process.env.APP_URL ?? '').replace(/\/$/, '');
  const res: Resultado = { enviados: 0, erros: 0, pulados: 0, primeiroErro: null, marcados: 0, naoTentadas: 0, parouPor: null };
  const recusas = controleRecusas();
  const falhou = (it: ItemSolicitacao, m: string) => { res.erros++; res.primeiroErro ??= `${it.empresa}: ${m}`; };
  await emLotes(alvo, 3, async (it) => {
    let zapOk = feito(it.envio);
    if (!zapOk) {
      if (!(await reservar(actor, it, 'whatsapp', comp))) { res.pulados++; return; }
      const dados = { empresa: it.empresa, mes: previa.mes, competencia: competenciaAbreviada(comp), vencimento: dataBr(it.vencimento), link: base ? (it.empresaId ? `${base}/cliente/${it.empresaId}/documentos?competencia=${comp}` : base) : null };
      try { await enviarWhatsappDigisac(it.celular!, (nome) => montarSolicitacao(cfg.mensagem, { nome, ...dados })); await concluir(it, 'whatsapp', true, null); res.enviados++; zapOk = true; }
      catch (e) { await concluir(it, 'whatsapp', false, msgErro(e)); falhou(it, msgErro(e)); }
    }
    // só marca no G-Click depois que o cliente recebeu o WhatsApp
    // se o G-Click já recusou a API várias vezes, o WhatsApp sai mesmo assim; a marcação fica para o próximo clique
    if (zapOk && !feito(it.gclick) && recusas.parado) { res.naoTentadas!++; return; }
    if (zapOk && !feito(it.gclick) && (await reservar(actor, it, 'gclick', comp))) {
      try { await concluir(it, 'gclick', true, await marcarSemEmail(t, cfg, it, comp)); res.marcados!++; recusas.ok(); }
      catch (e) { await concluir(it, 'gclick', false, msgErro(e)); falhou(it, `G-Click: ${msgErro(e)}`); recusas.falhou(e); }
    }
  });
  res.parouPor = recusas.parado;
  await registrar({ query } as never, { usuarioId: actor.id, acao: 'gclick.solicitacao_whatsapp', entidade: 'gclick', detalhes: { competencia: comp, teste, ...res } });
  return res;
}

/* ---------- Envio automático: num dia e hora do mês, faz sozinho os dois cliques para a competência anterior ---------- */
export type Agenda = { ativo: boolean; dia: number; hora: number; email: boolean; whatsapp: boolean; usuarioId: string | null };
export type UltimaExecucao = { competencia: string; em: string; resumo: string } | null;
const AGENDA = 'gclick_agenda', ULTIMA = 'gclick_agenda_ultima';
const JANELA_DIAS = 3; // se o agendador falhar no dia, ainda tenta nos 2 dias seguintes

export async function lerAgenda(): Promise<{ agenda: Agenda; ultima: UltimaExecucao }> {
  const m = new Map((await query(`SELECT chave, valor FROM configuracoes WHERE chave IN ($1,$2)`, [AGENDA, ULTIMA])).rows.map((r) => [r.chave as string, r.valor as string]));
  const ler = (k: string) => { try { return JSON.parse(m.get(k) ?? 'null'); } catch { return null; } };
  const a = ler(AGENDA) ?? {};
  return { agenda: { ativo: !!a.ativo, dia: a.dia ?? 4, hora: a.hora ?? 8, email: a.email ?? true, whatsapp: a.whatsapp ?? true, usuarioId: a.usuarioId ?? null }, ultima: ler(ULTIMA) };
}
const agendaSchema = z.object({ ativo: z.boolean(), dia: z.coerce.number().int().min(1, 'Dia entre 1 e 28.').max(28, 'Dia entre 1 e 28.'), hora: z.coerce.number().int().min(6, 'Hora entre 6h e 20h.').max(20, 'Hora entre 6h e 20h.'), email: z.boolean(), whatsapp: z.boolean() })
  .refine((a) => !a.ativo || a.email || a.whatsapp, 'Escolha pelo menos um canal (e-mail ou WhatsApp).');
export async function salvarAgenda(actor: Actor, input: z.input<typeof agendaSchema>) {
  exigirAdmin(actor); const d = agendaSchema.parse(input);
  await tx(async (c) => {
    await c.query(`INSERT INTO configuracoes(chave,valor,atualizado_por) VALUES ($1,$2,$3) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_por=EXCLUDED.atualizado_por, atualizado_em=now()`, [AGENDA, JSON.stringify({ ...d, usuarioId: actor.id }), actor.id]);
    await registrar(c, { usuarioId: actor.id, acao: d.ativo ? 'gclick.agenda_ligar' : 'gclick.agenda_desligar', entidade: 'configuracao', detalhes: d });
  });
}

/** Data e hora em Brasília. */
export function agoraBrasilia(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { ano: Number(p.year), mes: Number(p.month), dia: Number(p.day), hora: Number(p.hour) };
}
const compAnterior = (ano: number, mes: number) => new Date(Date.UTC(ano, mes - 2, 1)).toISOString().slice(0, 7);
/** Próxima data em que o envio automático roda (para mostrar na tela). */
export function proximoEnvio(a: Agenda, ultima: UltimaExecucao, d = new Date()) {
  const b = agoraBrasilia(d);
  for (let k = 0; k < 3; k++) {
    const ano = b.ano + Math.floor((b.mes - 1 + k) / 12), mes = ((b.mes - 1 + k) % 12) + 1; const comp = compAnterior(ano, mes);
    if (ultima?.competencia === comp) continue;
    if (k === 0 && b.dia >= a.dia + JANELA_DIAS) continue; // a janela deste mês já passou
    return { data: `${String(a.dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${ano}`, hora: a.hora, competencia: comp, atrasado: k === 0 && (b.dia > a.dia || (b.dia === a.dia && b.hora >= a.hora)) };
  }
  return null;
}

/** Chamado pelo agendador (de hora em hora). Roda uma vez por competência, no dia/hora marcados (ou até 2 dias depois, se falhou). */
export async function executarAgenda(d = new Date()): Promise<{ rodou: false; motivo: string } | { rodou: true; competencia: string; resumo: string }> {
  const { agenda: a } = await lerAgenda();
  if (!a.ativo || !a.usuarioId) return { rodou: false, motivo: 'desligado' };
  const b = agoraBrasilia(d);
  const naJanela = (b.dia === a.dia && b.hora >= a.hora) || (b.dia > a.dia && b.dia < a.dia + JANELA_DIAS);
  if (!naJanela) return { rodou: false, motivo: 'fora do dia/hora' };
  const comp = compAnterior(b.ano, b.mes);
  const u = (await query(`SELECT id FROM usuarios WHERE id=$1 AND ativo AND papel='admin'`, [a.usuarioId])).rows[0];
  if (!u) return { rodou: false, motivo: 'quem ligou o envio automático não é mais administrador ativo' };
  // reserva a competência (duas chamadas ao mesmo tempo não rodam duas vezes)
  const marca = JSON.stringify({ competencia: comp, em: d.toISOString(), resumo: 'em andamento…' });
  const r = await query(`INSERT INTO configuracoes(chave,valor) VALUES ($1,$2) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_em=now()
     WHERE (configuracoes.valor::jsonb->>'competencia') IS DISTINCT FROM $3 RETURNING chave`, [ULTIMA, marca, comp]);
  if (!r.rowCount) return { rodou: false, motivo: 'já rodou nesta competência' };
  const actor: Actor = { id: u.id, papel: 'admin' }; const partes: string[] = [];
  const passo = async (nome: string, fn: () => Promise<Resultado>) => {
    try { const x = await fn(); partes.push(`${nome}: ${x.enviados} enviado(s)${x.marcados ? `, ${x.marcados} com X/✔ no G-Click` : ''}${x.pulados ? `, ${x.pulados} já enviado(s)` : ''}${x.erros ? `, ${x.erros} com erro (${x.primeiroErro})` : ''}${x.naoTentadas ? `, ${x.naoTentadas} não tentada(s) no G-Click (parou porque o G-Click recusou a API)` : ''}`); }
    catch (e) { partes.push(`${nome}: não rodou (${msgErro(e)})`); }
  };
  if (a.email) await passo('E-mail pelo G-Click', () => enviarPorGclick(actor, { competencia: comp, teste: false }));
  if (a.whatsapp) await passo('WhatsApp', () => enviarPorWhatsapp(actor, { competencia: comp, teste: false }));
  const resumo = partes.join(' · ');
  await query(`UPDATE configuracoes SET valor=$2, atualizado_em=now() WHERE chave=$1`, [ULTIMA, JSON.stringify({ competencia: comp, em: d.toISOString(), resumo })]);
  await registrar({ query } as never, { usuarioId: actor.id, acao: 'gclick.agenda_executar', entidade: 'gclick', detalhes: { competencia: comp, resumo } });
  return { rodou: true, competencia: comp, resumo };
}

/** Resumo rápido para a tela inicial (só o banco do painel, sem chamar o G-Click). */
export async function resumoSolicitacao(competencia: string) {
  const comp = competenciaSchema.parse(competencia);
  const r = (await query(`SELECT count(*) FILTER (WHERE canal='gclick' AND status='ok')::int gclick, count(*) FILTER (WHERE canal='whatsapp' AND status='ok')::int whatsapp,
    count(*) FILTER (WHERE status='erro')::int erros FROM gclick_envios WHERE competencia=$1`, [comp])).rows[0];
  const { agenda } = await lerAgenda();
  return { gclick: r.gclick as number, whatsapp: r.whatsapp as number, erros: r.erros as number, agenda, ligado: !!(await lerCred()) };
}

/** Diagnóstico (só leitura): a 1ª tarefa aberta da competência e as atividades dela como o G-Click devolve, sem alterar nada.
 *  Serve para achar o "código de integração" das atividades e o formato que a API usa. */
export async function diagnosticoSolicitacao(actor: Actor, competencia: string) {
  exigirAdmin(actor); const comp = competenciaSchema.parse(competencia);
  const cfg = await lerConfigSolicitacao(); const t = await token(await credOuErro());
  const tarefas = await tarefasDaCompetencia(t, cfg.tarefa, comp);
  const tarefa = tarefas.find((x) => ABERTA.has(x.status)) ?? tarefas[0];
  if (!tarefa) return { competencia: comp, total: 0, tarefa: null, atividades: null };
  const atividades = await gclickGet<unknown>(t, `/tarefas/${encodeURIComponent(tarefa.id)}/atividades`);
  return { competencia: comp, total: tarefas.length, tarefa, atividades };
}

/* ---------- Teste da integração Baixa Atividade (não marca nada) ----------
   Manda à /v2/atividades/resposta um código de atividade que NÃO existe, com o "ID do Sistema" informado: o G-Click não tem
   o que realizar e só responde o que falta (ex.: "sistema" vazio ou não reconhecido, usuário inexistente) ou "nenhuma
   atividade para processar" — que quer dizer que a chave, o ID do Sistema e o usuário passaram. */
export const CODIGO_SONDA = 'PAINEL-TESTE-NAO-EXISTE';
const ID_SONDA_V1 = '0.0'; // ID de atividade que não existe (formato calendário.id)
type Tentativa = { api: 'v2' | 'v1'; usuario: string; sistema: string; status: number; corpo: string; leitura: string; liberada: boolean | null };
export type Sonda = { em: string; competencia: string; tarefa: string | null; tentativas: Tentativa[]; conclusao: string; liberada: boolean | null };
const SONDA = 'gclick_sonda_v2';

const mensagemDe = (corpo: string) => corpo.match(/"mensagemDesenvolvedor"\s*:\s*"([^"]*)"/)?.[1]?.slice(0, 160)
  ?? corpo.match(/"mensagem"\s*:\s*"([^"]*)"/)?.[1] ?? corpo.match(/"msg"\s*:\s*"([^"]*)"/)?.[1] ?? corpo.slice(0, 200);

/** Lê o que a resposta do G-Click quer dizer. `liberada`: true = passou da chave e do "sistema" (só não achou a atividade de mentira);
 *  false = recusou (chave, "sistema" vazio ou não reconhecido); null = não deu para saber. */
export function interpretarSonda(status: number, corpo: string, usuario: string): { conclusao: string; liberada: boolean | null } {
  const msg = mensagemDe(corpo);
  const erro200 = status >= 200 && status < 300 && /"status"\s*:\s*"erro"/i.test(corpo);
  if (/usu[aá]rio/i.test(msg) && /n[aã]o\s+(foi\s+)?encontrad/i.test(msg)) return { liberada: true, conclusao: `passou da chave e do ID do Sistema, mas o usuário "${usuario}" não está ligado à integração ("${msg}"). Use "gclickbot".` };
  if (/sistema/i.test(msg) && /(blank|obrigat|vazio|null)/i.test(msg)) return { liberada: false, conclusao: `exige o "ID do Sistema" (veio vazio).` };
  if (/sistema/i.test(msg) && /(n[aã]o\s+(foi\s+)?(encontrad|autoriz|cadastr|permit|habilit)|inv[aá]lid|desconhecid|inativ)/i.test(msg)) return { liberada: false, conclusao: `NÃO reconheceu o "ID do Sistema" ("${msg}"). Confira o ID na integração Baixa Atividade.` };
  if ((status === 404 || erro200 || status === 400) && /(nenhuma\s+atividade|atividade[^"]{0,40}n[aã]o\s+(foi\s+)?(encontrad|exist))/i.test(msg)) return { liberada: true, conclusao: `ACEITOU a chave e o ID do Sistema — só não achou a atividade de teste (como esperado): "${msg}".` };
  if (status === 404 && /cliente/i.test(msg)) return { liberada: true, conclusao: `passou da chave e do ID do Sistema, mas não achou o cliente pelo CNPJ ("${msg}").` };
  if (status === 401 || status === 403) return { liberada: false, conclusao: `RECUSOU a chave do escritório (erro ${status}${msg ? `: ${msg}` : ''}).` };
  if (status >= 500) { const tr = rastreioGclick(corpo); return { liberada: false, conclusao: `erro interno ${status}${tr ? ` (código de rastreio ${tr})` : ''}.` }; }
  if (status >= 200 && status < 300 && !erro200) return { liberada: true, conclusao: `respondeu ${status} (${msg}) — inesperado com uma atividade inexistente: confira no G-Click.` };
  return { liberada: null, conclusao: `respondeu ${status}: ${msg || 'sem detalhe'}.` };
}

export async function lerSonda(): Promise<Sonda | null> {
  const v = (await query(`SELECT valor FROM configuracoes WHERE chave=$1`, [SONDA])).rows[0]?.valor as string | undefined;
  try { const j = v ? (JSON.parse(v) as Sonda) : null; return j && Array.isArray(j.tentativas) ? j : null; } catch { return null; }
}

/** Testa a integração Baixa Atividade com uma atividade que não existe: a v2 (código) com o usuário configurado e com "gclickbot",
 *  e a API antiga (ID interno da atividade) com o mesmo ID do Sistema — se ela aceitar, o ✔ sai no checklist atual. Nada é marcado. */
export async function sondarBaixaV2(actor: Actor, competencia: string, agora = new Date(), sistemaTeste = ''): Promise<Sonda> {
  exigirAdmin(actor); const comp = competenciaSchema.parse(competencia);
  const cfg = await lerConfigSolicitacao();
  const S = z.string().trim().max(100).parse(sistemaTeste) || cfg.sistema;
  if (!S) throw new AppError('Informe o "ID do Sistema" da integração Baixa Atividade (G-Click → Configurações → Integrações & API → ⚙️ Configurar) para testar.');
  const t = await token(await credOuErro());
  const tarefas = await tarefasDaCompetencia(t, cfg.tarefa, comp);
  const tarefa = tarefas.find((x) => ABERTA.has(x.status) && soDigitos(x.clienteInscricao ?? '').length >= 11) ?? tarefas.find((x) => soDigitos(x.clienteInscricao ?? '').length >= 11);
  if (!tarefa) throw new AppError(`Nenhuma tarefa "${cfg.tarefa}" com CNPJ/CPF em ${mesPorExtenso(comp)} para testar.`);
  const tentativas: Tentativa[] = [];
  const planos: { api: 'v2' | 'v1'; usuario: string }[] = [...new Set([cfg.usuario, 'gclickbot'])].map((usuario) => ({ api: 'v2' as const, usuario }));
  planos.push({ api: 'v1', usuario: 'gclickbot' });
  for (const pl of planos) {
    const fd = new FormData();
    fd.set('inscricao', soDigitos(tarefa.clienteInscricao ?? '')); fd.set('competencia', comp.replace('-', '')); fd.set('usuario', pl.usuario); fd.set('sistema', S);
    if (pl.api === 'v2') { fd.set('idAtividade', CODIGO_SONDA); fd.set('status', 'REALIZAR'); } else fd.set('idAtividade', ID_SONDA_V1);
    let status = 0, corpo = '';
    try {
      const r = await fetch(`${GCLICK_BASE}${pl.api === 'v2' ? '/v2' : ''}/atividades/resposta`, { method: 'POST', headers: { authorization: `Bearer ${t}`, accept: 'application/json' }, body: fd, signal: AbortSignal.timeout(60000) });
      status = r.status; corpo = (await r.text().catch(() => '')).slice(0, 600);
    } catch { corpo = 'o G-Click não respondeu a tempo'; }
    let l = interpretarSonda(status, corpo, pl.usuario);
    // na API antiga, erro interno com uma atividade inexistente não prova nada (pode ser só a atividade de teste)
    if (pl.api === 'v1' && status >= 500) l = { liberada: null, conclusao: `${l.conclusao} Na API antiga isso não prova nada (pode ser só a atividade de teste).` };
    tentativas.push({ api: pl.api, usuario: pl.usuario, sistema: S, status, corpo, leitura: l.conclusao, liberada: l.liberada });
  }
  const liberada = tentativas.some((x) => x.liberada === true) ? true : tentativas.every((x) => x.liberada === false) ? false : null;
  const titulo = liberada === true ? 'O G-Click aceitou o ID do Sistema (só não achou a atividade de teste, como esperado):'
    : liberada === false ? 'O G-Click recusou:' : 'Resultado do teste:';
  const nomeApi = (x: Tentativa) => (x.api === 'v2' ? 'API nova (código)' : 'API antiga (checklist atual)');
  const sonda: Sonda = { em: agora.toISOString(), competencia: comp, tarefa: tarefa.id, tentativas,
    conclusao: [titulo, ...tentativas.map((x) => `• ${nomeApi(x)} · ID do Sistema "${x.sistema}" · usuário "${x.usuario}": ${x.leitura}`)].join('\n'), liberada };
  await tx(async (c) => {
    await c.query(`INSERT INTO configuracoes(chave,valor,atualizado_por) VALUES ($1,$2,$3) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_por=EXCLUDED.atualizado_por, atualizado_em=now()`, [SONDA, JSON.stringify(sonda), actor.id]);
    await registrar(c, { usuarioId: actor.id, acao: 'gclick.sondar_baixa', entidade: 'gclick', detalhes: { competencia: comp, liberada, status: tentativas.map((x) => `${x.usuario}:${x.status}`) } });
  });
  return sonda;
}
