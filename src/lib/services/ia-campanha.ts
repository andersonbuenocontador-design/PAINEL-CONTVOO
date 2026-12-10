import { z } from 'zod';
import { query, tx } from '../db';
import { Actor, AppError, exigirAdmin } from '../errors';
import { registrar } from './auditoria';
import { obterEmpresa } from './empresas';
import { iaAtivaDaEmpresa } from './ia-acesso';
import { iaLigada } from './ia-comum';

/* ================= Campanha de venda do Contvoo AI no painel do cliente =================
   Para as empresas que ainda NÃO têm o módulo, o painel mostra uma apresentação (cartão na tela inicial, faixa na conciliação e o robô
   como vitrine) com o botão "Quero ativar", que registra um pedido para o escritório. O texto, o preço e o liga/desliga ficam em
   configuracoes (chave ia_campanha) e o escritório edita em /admin/ia. Nada aparece sem a chave do Claude, para empresa que já tem o
   módulo, nem para o escritório. */

const CHAVE = 'ia_campanha';
export type Campanha = { ligada: boolean; titulo: string; texto: string; itens: string[]; nota: string; preco: string; botao: string };
export const CAMPANHA_PADRAO: Campanha = {
  ligada: false,
  titulo: 'Conheça o Contvoo AI',
  texto: 'Seu assistente dentro do painel: organiza o extrato do banco para você só conferir, e tira suas dúvidas na hora.',
  itens: [
    'Já sugere a categoria de cada lançamento do extrato',
    'Identifica o cliente ou fornecedor pelo nome no extrato e deixa cadastrado',
    'Lê as notas fiscais que você envia e coloca o número da nota no lançamento',
    'Assistente que responde dúvidas e diz o que falta enviar no mês',
  ],
  nota: 'Você sempre confere e confirma antes de enviar ao escritório. Usa inteligência artificial (Claude, da Anthropic).',
  preco: '',
  botao: 'Quero ativar o Contvoo AI',
};

const campanhaSchema = z.object({
  ligada: z.boolean(),
  titulo: z.string().trim().min(3, 'Escreva o título da campanha (mínimo 3 letras).').max(80, 'Título muito longo (máximo 80).'),
  texto: z.string().trim().max(300, 'Texto muito longo (máximo 300 caracteres).'),
  itens: z.array(z.string().trim().min(1).max(140, 'Cada vantagem pode ter até 140 caracteres.')).max(6, 'No máximo 6 vantagens.'),
  nota: z.string().trim().max(240, 'Aviso muito longo (máximo 240).'),
  preco: z.string().trim().max(80, 'Preço muito longo (máximo 80).'),
  botao: z.string().trim().min(3, 'Escreva o texto do botão.').max(40, 'Texto do botão muito longo (máximo 40).'),
});

/** A campanha salva (campos que faltam usam o texto padrão). */
export async function lerCampanha(): Promise<Campanha> {
  const v = (await query('SELECT valor FROM configuracoes WHERE chave=$1', [CHAVE])).rows[0]?.valor as string | undefined;
  let j: unknown = {}; try { j = v ? JSON.parse(v) : {}; } catch { /* config inválida: usa o padrão */ }
  const r = campanhaSchema.partial().safeParse(j);
  return { ...CAMPANHA_PADRAO, ...(r.success ? Object.fromEntries(Object.entries(r.data).filter(([, x]) => x !== undefined)) : {}) } as Campanha;
}

/** Salva a campanha (só o escritório). `itens` pode vir como texto, uma vantagem por linha. */
export async function salvarCampanha(actor: Actor, input: Omit<z.input<typeof campanhaSchema>, 'itens'> & { itens: string[] | string }) {
  exigirAdmin(actor);
  const itens = (typeof input.itens === 'string' ? input.itens.split(/\r?\n/) : input.itens).map((x) => x.trim()).filter(Boolean);
  const d = campanhaSchema.parse({ ...input, itens });
  await tx(async (c) => {
    await c.query(`INSERT INTO configuracoes(chave,valor,atualizado_por) VALUES ($1,$2,$3) ON CONFLICT (chave) DO UPDATE SET valor=EXCLUDED.valor, atualizado_por=EXCLUDED.atualizado_por, atualizado_em=now()`, [CHAVE, JSON.stringify(d), actor.id]);
    await registrar(c, { usuarioId: actor.id, acao: d.ligada ? 'ia.campanha_ligar' : 'ia.campanha_desligar', entidade: 'configuracao', detalhes: { titulo: d.titulo } });
  });
}

/** A campanha a mostrar para esta empresa no painel do cliente, ou null (sem chave do Claude, módulo já ativo, campanha desligada, ou quem vê não é cliente da empresa). */
export async function campanhaParaEmpresa(actor: Actor, empresaId: string): Promise<(Campanha & { jaPediu: boolean }) | null> {
  if (actor.papel !== 'cliente' || !iaLigada()) return null;
  let emp; try { emp = await obterEmpresa(actor, empresaId); } catch (e) { if (e instanceof AppError) return null; throw e; }
  if (await iaAtivaDaEmpresa(emp.id)) return null;
  const c = await lerCampanha(); if (!c.ligada) return null;
  const jaPediu = !!(await query('SELECT 1 FROM ia_interesse WHERE empresa_id=$1 AND atendido_em IS NULL', [emp.id])).rowCount;
  return { ...c, jaPediu };
}

/** O cliente pede para ativar o Contvoo AI na empresa. Um pedido em aberto por empresa (repetir não duplica). */
export async function pedirAtivacao(actor: Actor, empresaId: string, origem: 'painel' | 'robo' | 'conciliacao') {
  if (actor.papel !== 'cliente') throw new AppError('O pedido é feito pelo painel do cliente.', 'proibido');
  const o = z.enum(['painel', 'robo', 'conciliacao']).parse(origem);
  const emp = await obterEmpresa(actor, empresaId);
  if (await iaAtivaDaEmpresa(emp.id)) throw new AppError('O Contvoo AI já está ativo para esta empresa.');
  const r = await query(`INSERT INTO ia_interesse(empresa_id,usuario_id,origem) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [emp.id, actor.id, o]);
  if (r.rowCount) await registrar({ query } as never, { usuarioId: actor.id, empresaId: emp.id, acao: 'ia.interesse', entidade: 'empresa', entidadeId: emp.id, detalhes: { origem: o } });
  return { novo: !!r.rowCount };
}

export type Interesse = { id: number; empresaId: string; empresa: string; usuario: string; email: string; origem: string; criadoEm: string };
/** Pedidos de ativação ainda não atendidos (os mais antigos primeiro). */
export async function listarInteresses(actor: Actor): Promise<Interesse[]> {
  exigirAdmin(actor);
  return (await query(
    `SELECT i.id, i.empresa_id, coalesce(nullif(e.nome_fantasia,''), e.razao_social) empresa, u.nome usuario, u.email, i.origem, i.criado_em
       FROM ia_interesse i JOIN empresas e ON e.id=i.empresa_id JOIN usuarios u ON u.id=i.usuario_id WHERE i.atendido_em IS NULL ORDER BY i.criado_em`)).rows
    .map((r) => ({ id: Number(r.id), empresaId: r.empresa_id, empresa: r.empresa, usuario: r.usuario, email: r.email, origem: r.origem, criadoEm: new Date(r.criado_em).toISOString() }));
}
export async function contarInteressesPendentes(): Promise<number> {
  return (await query('SELECT count(*)::int n FROM ia_interesse WHERE atendido_em IS NULL')).rows[0].n as number;
}
/** Marca o pedido como atendido sem ativar (ex.: já conversou e o cliente não quis). Ativar a empresa também atende o pedido. */
export async function atenderInteresse(actor: Actor, id: number) {
  exigirAdmin(actor);
  const r = await query('UPDATE ia_interesse SET atendido_em=now(), atendido_por=$2 WHERE id=$1 AND atendido_em IS NULL RETURNING empresa_id', [z.number().int().positive().parse(id), actor.id]);
  if (!r.rowCount) throw new AppError('Pedido não encontrado ou já atendido.', 'nao_encontrado');
  await registrar({ query } as never, { usuarioId: actor.id, empresaId: r.rows[0].empresa_id, acao: 'ia.interesse_atender', entidade: 'empresa', entidadeId: r.rows[0].empresa_id });
}
