import { z } from 'zod';
import { query, tx } from '../db';
import { Actor, AppError, exigirAdmin } from '../errors';
import { soDigitos } from '../cnpj';
import { registrar } from './auditoria';
import { competenciaSchema } from './documentos';
import { custoUsd, iaLigada, modelo } from './ia-comum';

/* ================= Contvoo AI como módulo por empresa =================
   O escritório liga e desliga o Contvoo AI para cada empresa (padrão: desligado). Vale para tudo que usa IA no painel:
   sugestões da conciliação (categoria, cliente/fornecedor, nota), leitura de documentos e o assistente do cliente.
   Duas travas: a chave do Claude no Render (ANTHROPIC_API_KEY, geral) e o interruptor da empresa (aqui). */

const uuid = z.string().uuid();

/** A IA está disponível para esta empresa? (chave ligada no Render E módulo ativo para a empresa) */
export async function iaAtivaDaEmpresa(empresaId: string): Promise<boolean> {
  if (!iaLigada() || !uuid.safeParse(empresaId).success) return false;
  return !!(await query('SELECT ia_ativa FROM empresas WHERE id=$1', [empresaId])).rows[0]?.ia_ativa;
}
export async function exigirIaDaEmpresa(empresaId: string) {
  if (!(await iaAtivaDaEmpresa(empresaId))) throw new AppError('O Contvoo AI não está ativo para esta empresa. Fale com o escritório para ativar.', 'proibido');
}

/** Liga ou desliga o módulo para uma ou várias empresas (só o escritório). Fica na auditoria. */
export async function definirIaEmpresas(actor: Actor, idsIn: string[], ativa: boolean) {
  exigirAdmin(actor);
  const ids = [...new Set(z.array(uuid).max(3000).parse(idsIn))];
  if (!ids.length) throw new AppError('Escolha ao menos uma empresa.');
  return tx(async (c) => {
    const r = await c.query(
      `UPDATE empresas SET ia_ativa=$2, ia_ativada_em=CASE WHEN $2 THEN now() ELSE ia_ativada_em END, atualizado_em=now() WHERE id = ANY($1) AND ia_ativa IS DISTINCT FROM $2 RETURNING id`, [ids, ativa]);
    for (const x of r.rows) await registrar(c, { usuarioId: actor.id, empresaId: x.id, acao: ativa ? 'ia.ativar' : 'ia.desativar', entidade: 'empresa', entidadeId: x.id });
    // ativar atende o pedido de ativação que o cliente fez pela campanha
    if (ativa) await c.query('UPDATE ia_interesse SET atendido_em=now(), atendido_por=$2 WHERE empresa_id = ANY($1) AND atendido_em IS NULL', [ids, actor.id]);
    return r.rowCount ?? 0;
  });
}

/* ---------- uso e custo por empresa (para cobrar o módulo) ---------- */
export type UsoEmpresa = { linhas: number; sugeridas: number; documentos: number; perguntas: number; custoUsd: number | null };
const vazio = (): UsoEmpresa => ({ linhas: 0, sugeridas: 0, documentos: 0, perguntas: 0, custoUsd: 0 });
const somaCusto = (a: number | null, b: number | null) => (a == null || b == null ? null : a + b);

/** Uso do mês (conciliação, leitura de documentos e assistente) por empresa; só entram as que usaram. */
export async function usoPorEmpresa(competenciaDoUso: string): Promise<Map<string, UsoEmpresa>> {
  const comp = competenciaSchema.parse(competenciaDoUso); const mapa = new Map<string, UsoEmpresa>();
  const da = (id: string) => { let u = mapa.get(id); if (!u) { u = vazio(); mapa.set(id, u); } return u; };
  const NO_MES = `to_char(criado_em AT TIME ZONE 'America/Sao_Paulo','YYYY-MM')=$1`;
  for (const r of (await query(
    `SELECT empresa_id, modelo, origem, sum(linhas)::int linhas, sum(sugeridas)::int sugeridas, count(*)::int chamadas, sum(entrada)::bigint e, sum(saida)::bigint s, sum(cache_leitura)::bigint cl, sum(cache_escrita)::bigint ce
       FROM ia_uso WHERE ${NO_MES} GROUP BY empresa_id, modelo, origem`, [comp])).rows) {
    const u = da(r.empresa_id); u.custoUsd = somaCusto(u.custoUsd, custoUsd(r.modelo, Number(r.e), Number(r.s), Number(r.cl), Number(r.ce)));
    if (r.origem === 'documento') u.documentos += r.chamadas; else { u.linhas += r.linhas; u.sugeridas += r.sugeridas; }
  }
  for (const r of (await query(
    `SELECT empresa_id, modelo, count(*)::int perguntas, sum(entrada)::bigint e, sum(saida)::bigint s, sum(cache_leitura)::bigint cl, sum(cache_escrita)::bigint ce
       FROM assistente_uso WHERE ${NO_MES} GROUP BY empresa_id, modelo`, [comp])).rows) {
    const u = da(r.empresa_id); u.perguntas += r.perguntas; u.custoUsd = somaCusto(u.custoUsd, custoUsd(r.modelo, Number(r.e), Number(r.s), Number(r.cl), Number(r.ce)));
  }
  return mapa;
}

export type EmpresaIA = { id: string; nome: string; razaoSocial: string; cnpj: string; ativa: boolean; ativadaEm: string | null; uso: UsoEmpresa };
export type ListaIA = { empresas: EmpresaIA[]; totalEmpresas: number; totalAtivas: number; mostrando: number; limite: number; uso: UsoEmpresa; chaveLigada: boolean; modelo: string };
const LIMITE = 300;

/** Empresas ativas do escritório com o interruptor do Contvoo AI e o uso do mês. `so`: 'ativas' (com IA) ou 'usaram' (usaram no mês). */
export async function listarIaEmpresas(actor: Actor, competenciaDoUso: string, filtro: { q?: string; so?: string } = {}): Promise<ListaIA> {
  exigirAdmin(actor); const comp = competenciaSchema.parse(competenciaDoUso);
  const q = (filtro.q ?? '').trim().slice(0, 80); const usoMes = await usoPorEmpresa(comp);
  const total = (await query(`SELECT count(*)::int n, count(*) FILTER (WHERE ia_ativa)::int ativas FROM empresas WHERE situacao='ativa'`)).rows[0];
  const params: unknown[] = []; const where = [`e.situacao='ativa'`];
  if (q) {
    params.push(`%${q}%`); const p = `$${params.length}`; const dig = soDigitos(q); let porCnpj = '';
    if (dig.length >= 3) { params.push(`%${dig}%`); porCnpj = ` OR e.cnpj LIKE $${params.length}`; }
    where.push(`(e.razao_social ILIKE ${p} OR coalesce(e.nome_fantasia,'') ILIKE ${p}${porCnpj})`);
  }
  if (filtro.so === 'ativas') where.push('e.ia_ativa');
  if (filtro.so === 'usaram') { params.push([...usoMes.keys()]); where.push(`e.id = ANY($${params.length}::uuid[])`); }
  const rows = (await query(
    `SELECT e.id, e.razao_social, e.nome_fantasia, e.cnpj, e.ia_ativa, e.ia_ativada_em FROM empresas e WHERE ${where.join(' AND ')}
      ORDER BY e.ia_ativa DESC, lower(coalesce(nullif(e.nome_fantasia,''), e.razao_social)) LIMIT ${LIMITE + 1}`, params)).rows;
  const soma = [...usoMes.values()].reduce((t, u) => ({ linhas: t.linhas + u.linhas, sugeridas: t.sugeridas + u.sugeridas, documentos: t.documentos + u.documentos, perguntas: t.perguntas + u.perguntas, custoUsd: somaCusto(t.custoUsd, u.custoUsd) }), vazio());
  const empresas = rows.slice(0, LIMITE).map((r) => ({ id: r.id as string, nome: (r.nome_fantasia || r.razao_social) as string, razaoSocial: r.razao_social as string, cnpj: r.cnpj as string, ativa: !!r.ia_ativa,
    ativadaEm: r.ia_ativada_em ? new Date(r.ia_ativada_em).toISOString() : null, uso: usoMes.get(r.id) ?? vazio() }));
  return { empresas, totalEmpresas: total.n, totalAtivas: total.ativas, mostrando: empresas.length, limite: LIMITE, uso: soma, chaveLigada: iaLigada(), modelo: modelo() };
}
