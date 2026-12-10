import type pg from 'pg';
import { enviarAoConciliador } from '../enviar-conciliador';
import { z } from 'zod';
import { query, tx } from '../db';
import { chaveNormalizada } from '../chave';
import { Actor, AppError, exigirAdmin } from '../errors';
import { Core, Local } from '../pdf/core';
import { createHash, randomUUID } from 'node:crypto';
import { assinaturaOk, competenciaSchema, gravarOuAvisar, nomeSeguro } from './documentos';
import { apagar, ler } from '../storage';
import { obterEmpresa } from './empresas';
import { registrar } from './auditoria';
import { servePara, sugerirGenerico } from '../regras-generico';
import { PLANO_GENERICO } from '../plano-generico';
/** Categoria "Não sei identificar" (vai para a revisão do escritório e não ensina o sistema). */
export const CODIGO_NAO_SEI = PLANO_GENERICO.find((c) => c.referencia === 'OUT006')!.codigo;
/** Categorias do plano genérico em que o cliente precisa dizer QUEM pagou ou recebeu (cliente ou fornecedor). */
const REF_CLIENTE = ['REC001', 'REC002', 'REC003', 'REC004', 'OUT002'];
const REF_FORNECEDOR = ['CMP001', 'CMP002', 'CMP003', 'CMP004', 'CMP005', 'CMP006', 'DES001', 'DES007', 'DES010', 'TRA005', 'ATI001', 'ATI002', 'ATI003', 'ATI004', 'ATI005', 'ATI007'];
const EXIGE_PARTICIPANTE = new Map<number, 'cliente' | 'fornecedor'>();
for (const c of PLANO_GENERICO) { if (REF_CLIENTE.includes(c.referencia)) EXIGE_PARTICIPANTE.set(c.codigo, 'cliente'); else if (REF_FORNECEDOR.includes(c.referencia)) EXIGE_PARTICIPANTE.set(c.codigo, 'fornecedor'); }
export const participanteExigido = (codigo: number | null | undefined) => (codigo == null ? null : EXIGE_PARTICIPANTE.get(codigo) ?? null);
export const CODIGOS_COM_PARTICIPANTE = [...EXIGE_PARTICIPANTE.keys()];

type Runner = Pick<pg.PoolClient, 'query'>;
export { chaveNormalizada };

/* ================= Plano de contas do cliente (editado pelo escritório) ================= */
const contaSchema = z.object({
  codigo: z.coerce.number({ message: 'Informe o código.' }).int().min(1, 'Informe o código.'),
  classificacao: z.string().trim().regex(/^\d(\.\d{1,5}){0,6}$/, 'Classificação inválida (ex.: 3.1.2.01.0004).'),
  nome: z.string().trim().min(2, 'Informe o nome da conta.'),
});
export async function listarPlano(actor: Actor, empresaId: string, incluirInativas = false) {
  const e = await obterEmpresa(actor, empresaId);
  return (await query(`SELECT id,codigo,classificacao,nome,ativo,grupo,descricao,tipo,generico FROM plano_contas WHERE empresa_id=$1 ${incluirInativas ? '' : 'AND ativo'} ORDER BY generico DESC, codigo`, [e.id])).rows as
    { id: string; codigo: number; classificacao: string; nome: string; ativo: boolean; grupo: string | null; descricao: string | null; tipo: 'C' | 'D' | 'T' | 'CD' | null; generico: boolean }[];
}
export async function salvarContaPlano(actor: Actor, empresaId: string, input: z.input<typeof contaSchema>) {
  exigirAdmin(actor); await obterEmpresa(actor, empresaId);
  const d = contaSchema.parse(input);
  await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO plano_contas(empresa_id,codigo,classificacao,nome) VALUES ($1,$2,$3,$4)
       ON CONFLICT (empresa_id,codigo) DO UPDATE SET classificacao=EXCLUDED.classificacao, nome=EXCLUDED.nome RETURNING id, (xmax = 0) AS nova`, [empresaId, d.codigo, d.classificacao, d.nome]);
    await registrar(c, { usuarioId: actor.id, empresaId, acao: r.rows[0].nova ? 'plano.criar_conta' : 'plano.editar_conta', entidade: 'plano_conta', entidadeId: r.rows[0].id, detalhes: { codigo: d.codigo } });
  });
}
export async function definirContaPlanoAtiva(actor: Actor, id: string, ativo: boolean) {
  exigirAdmin(actor);
  await tx(async (c) => {
    const r = await c.query('UPDATE plano_contas SET ativo=$2 WHERE id=$1 RETURNING empresa_id', [id, ativo]);
    if (!r.rowCount) throw new AppError('Conta não encontrada.', 'nao_encontrado');
    await registrar(c, { usuarioId: actor.id, empresaId: r.rows[0].empresa_id, acao: ativo ? 'plano.ativar_conta' : 'plano.desativar_conta', entidade: 'plano_conta', entidadeId: id });
  });
}
/** Importa o relatório "Relacionamento de contas com o plano referencial" do Domínio (texto colado) com o mesmo leitor do Conciliador. */
export async function importarPlano(actor: Actor, empresaId: string, texto: string) {
  exigirAdmin(actor); await obterEmpresa(actor, empresaId);
  if (texto.length > 2_000_000) throw new AppError('Texto grande demais.');
  const contas: [number, string, string][] = Core.parsePlano(texto.split(/\r?\n/));
  const validas = contas.filter(([cod, cl, nome]) => cod > 0 && /^\d(\.\d{1,5}){0,6}$/.test(cl) && nome.length > 1);
  if (!validas.length) throw new AppError('Não encontrei contas no texto. Cole o relatório do plano de contas do Domínio (código, classificação e nome).');
  return tx(async (c) => {
    let novas = 0, atualizadas = 0;
    for (const [cod, cl, nome] of validas) {
      const r = await c.query(
        `INSERT INTO plano_contas(empresa_id,codigo,classificacao,nome) VALUES ($1,$2,$3,$4)
         ON CONFLICT (empresa_id,codigo) DO UPDATE SET classificacao=EXCLUDED.classificacao, nome=EXCLUDED.nome RETURNING (xmax = 0) AS nova`, [empresaId, cod, cl, nome.slice(0, 200)]);
      r.rows[0].nova ? novas++ : atualizadas++;
    }
    await registrar(c, { usuarioId: actor.id, empresaId, acao: 'plano.importar', entidade: 'plano_conta', detalhes: { novas, atualizadas } });
    return { lidas: validas.length, novas, atualizadas };
  });
}

/* ================= Motor de classificação (regras do Conciliador + aprendizado por cliente) ================= */
type LinhaMotor = { id: number; descricao: string; valor: number; chave: string; banco: string };
export async function classificarLinhasAutomatico(r: Runner, empresaId: string, linhas: LinhaMotor[]) {
  if (!linhas.length) return;
  const todas = (await r.query('SELECT codigo,classificacao,nome,tipo,generico FROM plano_contas WHERE empresa_id=$1 AND ativo', [empresaId])).rows as { codigo: number; classificacao: string; nome: string; tipo: string | null; generico: boolean }[];
  // com o plano genérico, as sugestões usam só as categorias que o cliente enxerga (o plano do Domínio fica para o escritório)
  const usarGenerico = todas.some((c) => c.generico);
  const visiveis = usarGenerico ? todas.filter((c) => c.generico) : todas;
  const tipoDe = new Map(todas.map((c) => [c.codigo, c.tipo]));
  const porCod = new Set(todas.map((c) => c.codigo));
  const plano = Local.prepararPlano(visiveis.map((c) => [c.codigo, c.classificacao, c.nome]), Core);
  const cnpj = usarGenerico ? (await r.query('SELECT cnpj FROM empresas WHERE id=$1', [empresaId])).rows[0]?.cnpj as string | undefined : undefined;
  const dicRows = (await r.query('SELECT chave,sentido,conta_codigo,participante_id FROM dicionario_classificacao WHERE empresa_id=$1', [empresaId])).rows;
  const dic = new Map<string, number>(dicRows.map((x) => [`${x.chave}|${x.sentido}`, x.conta_codigo]));
  const dicPart = new Map<string, string>(dicRows.filter((x) => x.participante_id).map((x) => [`${x.chave}|${x.sentido}`, x.participante_id]));
  for (const l of linhas) {
    const sentido = l.valor > 0 ? 'C' : 'D';
    let conta: number | null = null, conf = 'B', motivo = '', origem = 'regra';
    const hit = l.chave ? dic.get(`${l.chave}|${sentido}`) : undefined;
    const sugestao = usarGenerico ? sugerirGenerico(l.descricao, l.valor, cnpj) : null;
    if (hit && porCod.has(hit)) { conta = hit; conf = 'A'; origem = 'historico'; motivo = 'Igual a lançamento já confirmado deste cliente.'; }
    else if (sugestao && porCod.has(sugestao.codigo)) { conta = sugestao.codigo; conf = sugestao.conf; motivo = sugestao.motivo; }
    else {
      let cl: { c?: number | null; n?: string; m?: string; r?: string };
      try { cl = Local.classificar({ historico: l.descricao, complemento: '', tipo: sentido, valor: Math.abs(l.valor) / 100, bn: l.banco }, plano, Core); }
      catch { cl = { c: null, n: 'B', r: 'Não foi possível classificar automaticamente.' }; }
      conf = ({ A: 'A', M: 'M', B: 'B' } as Record<string, string>)[cl.n ?? 'B'] ?? 'B';
      if (cl.c != null && porCod.has(cl.c) && servePara(tipoDe.get(cl.c), sentido)) conta = cl.c;
      else if (cl.c != null && porCod.has(cl.c)) { conf = 'B'; motivo = 'Sugestão descartada: a categoria não combina com ' + (sentido === 'C' ? 'uma entrada' : 'uma saída') + '. '; }
      else if (cl.c != null) { conf = 'B'; motivo = `O código ${cl.c} não existe no plano deste cliente. `; }
      if (conta == null && conf === 'A') conf = 'M';
      if (conta == null && usarGenerico) motivo = (motivo + 'Não reconheci este lançamento: escolha a categoria ou marque "Não sei identificar".').trim();
      else motivo += cl.m || cl.r || '';
    }
    // regra que não achou nada não apaga a sugestão que a IA (Contvoo AI com o Claude) já deu
    await r.query(`UPDATE movimentacoes SET conta_codigo=$2,confianca=$3,motivo=$4,origem=$5 WHERE id=$1 AND NOT revisado AND NOT (origem='ia' AND conta_codigo IS NOT NULL AND $2::int IS NULL)`, [l.id, conta, conf, motivo.trim() || null, origem]);
    const part = l.chave ? dicPart.get(`${l.chave}|${sentido}`) : undefined;
    if (part) await r.query('UPDATE movimentacoes SET participante_id=$2 WHERE id=$1 AND participante_id IS NULL', [l.id, part]);
  }
}
export async function classificarImportacao(r: Runner, empresaId: string, importacaoId: string) {
  const { rows } = await r.query(
    `SELECT m.id, m.descricao_original descricao, m.valor_centavos::text valor, m.chave_normalizada chave, cb.banco FROM movimentacoes m JOIN contas_bancarias cb ON cb.id=m.conta_id WHERE m.importacao_id=$1 ORDER BY m.id`, [importacaoId]);
  await classificarLinhasAutomatico(r, empresaId, rows.map((x) => ({ id: Number(x.id), descricao: x.descricao, valor: Number(x.valor), chave: x.chave, banco: x.banco })));
}
/** Reaplica as regras às linhas ainda NÃO revisadas (útil depois de editar o plano de contas). Linhas revisadas nunca mudam. */
export async function reclassificarNaoRevisadas(actor: Actor, empresaId: string) {
  exigirAdmin(actor); await obterEmpresa(actor, empresaId);
  return tx(async (c) => {
    const { rows } = await c.query(
      `SELECT m.id, m.descricao_original descricao, m.valor_centavos::text valor, m.chave_normalizada chave, cb.banco FROM movimentacoes m JOIN contas_bancarias cb ON cb.id=m.conta_id WHERE m.empresa_id=$1 AND NOT m.revisado ORDER BY m.id`, [empresaId]);
    await classificarLinhasAutomatico(c, empresaId, rows.map((x) => ({ id: Number(x.id), descricao: x.descricao, valor: Number(x.valor), chave: x.chave, banco: x.banco })));
    await registrar(c, { usuarioId: actor.id, empresaId, acao: 'plano.reclassificar', entidade: 'empresa', entidadeId: empresaId, detalhes: { linhas: rows.length } });
    return rows.length;
  });
}

/* ================= Tela de conciliação ================= */
export type LinhaConciliacao = {
  id: number; data: string; descricao_original: string; valor: number; documento: string | null; banco: string; conta_bancaria_id: string;
  conta_codigo: number | null; conta_nome: string | null; classificacao: string | null; complemento: string | null;
  confianca: 'A' | 'M' | 'B'; motivo: string | null; observacao: string | null; origem: string; revisado: boolean; revisado_por: string | null;
  correcao_pedida: boolean; correcao_motivo: string | null; conta_grupo: string | null; nota_fiscal: string | null; sem_nota: boolean; chave: string | null;
  participante_id: string | null; participante_nome: string | null;
  comprovantes: { id: string; nome: string }[];
  /** a IA (Claude) já analisou este lançamento, com ou sem sugestão */
  ia_ok: boolean;
  /** o cliente/fornecedor deste lançamento é sugestão da IA (ainda não confirmada pelo cliente) */
  participante_ia: boolean;
  /** a nota fiscal deste lançamento é sugestão da IA (veio de um documento lido) e `nota_origem` diz de qual arquivo */
  nota_ia: boolean; nota_origem: string | null;
};
export async function listarConciliacao(actor: Actor, empresaId: string, competencia: string): Promise<LinhaConciliacao[]> {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  return (await query(
    `SELECT m.id,m.data::text data,m.descricao_original,m.valor_centavos::text valor,m.documento,cb.banco,cb.id conta_bancaria_id,m.conta_codigo,p.nome conta_nome,p.classificacao,
            m.complemento,m.confianca,m.motivo,m.observacao,m.origem,m.revisado,u.nome revisado_por,m.correcao_pedida,m.correcao_motivo,p.grupo conta_grupo,m.nota_fiscal,m.sem_nota,m.chave_normalizada chave,m.participante_id,pa.nome participante_nome,m.ia_ok,m.participante_ia,m.nota_ia,CASE WHEN dl.id IS NULL THEN NULL WHEN dl.entrada<>'' THEN da.nome_original || ' › ' || dl.entrada ELSE da.nome_original END nota_origem,
            COALESCE((SELECT json_agg(json_build_object('id',k.id,'nome',k.nome_original) ORDER BY k.enviado_em) FROM movimentacao_comprovantes k WHERE k.movimentacao_id=m.id AND k.removido_em IS NULL),'[]') comprovantes
       FROM movimentacoes m JOIN contas_bancarias cb ON cb.id=m.conta_id
       LEFT JOIN plano_contas p ON p.empresa_id=m.empresa_id AND p.codigo=m.conta_codigo LEFT JOIN usuarios u ON u.id=m.revisado_por
       LEFT JOIN participantes pa ON pa.id=m.participante_id
       LEFT JOIN documentos_lidos dl ON dl.id=m.nota_documento_id LEFT JOIN documentos_avulsos da ON da.id=dl.avulso_id
      WHERE m.empresa_id=$1 AND m.competencia=$2 ORDER BY m.data, m.id`, [e.id, competencia])).rows.map((r) => ({ ...r, id: Number(r.id), valor: Number(r.valor) }));
}
export function resumoLinhas(ls: { confianca: string; revisado: boolean }[]) {
  return { linhas: ls.length, alta: ls.filter((l) => l.confianca === 'A').length, media: ls.filter((l) => l.confianca === 'M').length, baixa: ls.filter((l) => l.confianca === 'B').length, naoRev: ls.filter((l) => !l.revisado && l.confianca !== 'A').length };
}
export async function bancosConciliacao(actor: Actor, empresaId: string, competencia: string) {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  return (await query(
    `SELECT i.id, cb.id conta_bancaria_id, cb.banco, cb.conta, i.nome_arquivo, i.resumo FROM importacoes i JOIN contas_bancarias cb ON cb.id=i.conta_id
      WHERE i.empresa_id=$1 AND i.competencia=$2 AND i.status='confirmada'
        AND EXISTS (SELECT 1 FROM movimentacoes m WHERE m.importacao_id=i.id) -- reenvio que não trouxe nada novo não aparece de novo
      ORDER BY i.confirmada_em`, [e.id, competencia])).rows;
}
export type StatusConc = 'revisao' | 'enviada' | 'devolvida' | 'concluida';
export type Conciliacao = { status: StatusConc; mensagem: string | null; enviadaEm: string | null; devolvidaEm: string | null; concluidaEm: string | null };
export async function obterConciliacao(actor: Actor, empresaId: string, competencia: string): Promise<Conciliacao> {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  const r = (await query('SELECT status,mensagem,enviada_em,devolvida_em,concluida_em FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [e.id, competencia])).rows[0];
  return { status: (r?.status ?? 'revisao') as StatusConc, mensagem: r?.mensagem ?? null, enviadaEm: r?.enviada_em ?? null, devolvidaEm: r?.devolvida_em ?? null, concluidaEm: r?.concluida_em ?? null };
}
export async function obterStatusConciliacao(actor: Actor, empresaId: string, competencia: string): Promise<StatusConc> { return (await obterConciliacao(actor, empresaId, competencia)).status; }

/** Cliente não altera a competência depois de enviada ou concluída; o escritório sempre pode. */
export async function exigirEditavel(actor: Actor, empresaId: string, competencia: string, r: Runner = { query } as Runner) {
  if (actor.papel !== 'cliente') return;
  const st = (await r.query('SELECT status FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [empresaId, competencia])).rows[0]?.status;
  if (st === 'enviada' || st === 'concluida') throw new AppError(st === 'enviada' ? 'Esta competência foi enviada ao escritório e está aguardando conferência. Para alterar, aguarde a devolução.' : 'Esta competência já foi concluída pelo escritório e não pode mais ser alterada.');
}
async function travarConciliacao(c: Runner, empresaId: string, competencia: string) {
  await c.query('INSERT INTO conciliacoes(empresa_id,competencia) VALUES ($1,$2) ON CONFLICT DO NOTHING', [empresaId, competencia]);
  return (await c.query('SELECT status FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2 FOR UPDATE', [empresaId, competencia])).rows[0].status as StatusConc;
}
/** Cliente conclui o preenchimento e envia ao escritório: exige movimentações, todas com conta, e sem correção pendente. */
export async function enviarParaConferencia(actor: Actor, empresaId: string, competencia: string) {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  await tx(async (c) => {
    const st = await travarConciliacao(c, e.id, competencia);
    if (st !== 'revisao' && st !== 'devolvida') throw new AppError(st === 'enviada' ? 'Esta competência já foi enviada ao escritório.' : 'Esta competência já foi concluída.');
    const s = (await c.query(`SELECT count(*)::int total, count(*) FILTER (WHERE conta_codigo IS NULL)::int sem_conta, count(*) FILTER (WHERE correcao_pedida)::int correcoes,
        count(*) FILTER (WHERE nota_fiscal IS NULL AND NOT sem_nota)::int sem_nota_informada,
        count(*) FILTER (WHERE participante_id IS NULL AND conta_codigo = ANY($3))::int sem_participante FROM movimentacoes WHERE empresa_id=$1 AND competencia=$2`, [e.id, competencia, CODIGOS_COM_PARTICIPANTE])).rows[0];
    if (!s.total) throw new AppError('Não há movimentações importadas nesta competência.');
    if (s.sem_conta) throw new AppError(`Ainda há ${s.sem_conta} movimentação(ões) sem conta contábil. Classifique todas antes de enviar.`);
    if (s.correcoes) throw new AppError(`Ainda há ${s.correcoes} movimentação(ões) com correção pedida pelo escritório. Ajuste-as antes de enviar de novo.`);
    if (s.sem_nota_informada) throw new AppError(`Falta informar a nota fiscal em ${s.sem_nota_informada} lançamento(s): digite o número da nota ou marque "Sem nota". Use o filtro "Falta nota" para encontrá-los.`);
    if (s.sem_participante) throw new AppError(`Falta informar o cliente ou fornecedor em ${s.sem_participante} lançamento(s) (pagamentos a fornecedor e recebimentos de cliente). Use o filtro "Falta cliente/fornecedor" para encontrá-los.`);
    await c.query(`UPDATE conciliacoes SET status='enviada',enviada_em=now(),enviada_por=$3,mensagem=NULL,atualizado_por=$3,atualizado_em=now() WHERE empresa_id=$1 AND competencia=$2`, [e.id, competencia, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'conciliacao.enviar', entidade: 'conciliacao', entidadeId: `${e.id}:${competencia}`, detalhes: { competencia, movimentacoes: s.total } });
  });
}
/** Escritório aponta as linhas que precisam de ajuste (com o motivo). */
export async function pedirCorrecao(actor: Actor, idsIn: number[], motivo: string) {
  exigirAdmin(actor);
  const m = z.string().trim().min(3, 'Informe o que precisa ser corrigido.').max(500).parse(motivo);
  const ls = await linhasAcessiveis(actor, idsIn);
  await tx(async (c) => {
    await c.query('UPDATE movimentacoes SET correcao_pedida=true,correcao_motivo=$2,correcao_por=$3,correcao_em=now() WHERE id=ANY($1)', [ls.map((l) => l.id), m, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.pedir_correcao', entidade: 'movimentacao', entidadeId: String(ls[0].id), detalhes: { linhas: ls.length, motivo: m } });
  });
  return ls.length;
}
export async function limparCorrecao(actor: Actor, idsIn: number[]) {
  exigirAdmin(actor); const ls = await linhasAcessiveis(actor, idsIn);
  await tx(async (c) => {
    await c.query('UPDATE movimentacoes SET correcao_pedida=false,correcao_motivo=NULL WHERE id=ANY($1)', [ls.map((l) => l.id)]);
    await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.limpar_correcao', entidade: 'movimentacao', entidadeId: String(ls[0].id), detalhes: { linhas: ls.length } });
  });
}
/** Escritório devolve a competência ao cliente: precisa ter linhas marcadas ou uma mensagem. */
export async function devolverParaCorrecao(actor: Actor, empresaId: string, competencia: string, mensagem: string) {
  exigirAdmin(actor); const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  const msg = z.string().max(1000).parse(mensagem ?? '').trim();
  await tx(async (c) => {
    const st = await travarConciliacao(c, e.id, competencia);
    if (st !== 'enviada') throw new AppError('Só dá para devolver uma competência que o cliente enviou para conferência.');
    const n = (await c.query('SELECT count(*)::int n FROM movimentacoes WHERE empresa_id=$1 AND competencia=$2 AND correcao_pedida', [e.id, competencia])).rows[0].n;
    if (!n && !msg) throw new AppError('Marque as movimentações que precisam de ajuste ou escreva uma mensagem para o cliente.');
    await c.query(`UPDATE conciliacoes SET status='devolvida',devolvida_em=now(),mensagem=$3,atualizado_por=$4,atualizado_em=now() WHERE empresa_id=$1 AND competencia=$2`, [e.id, competencia, msg || null, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'conciliacao.devolver', entidade: 'conciliacao', entidadeId: `${e.id}:${competencia}`, detalhes: { competencia, linhas: n, mensagem: msg } });
  });
}
export async function concluirConciliacao(actor: Actor, empresaId: string, competencia: string) {
  exigirAdmin(actor); const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  await tx(async (c) => {
    const st = await travarConciliacao(c, e.id, competencia);
    if (st !== 'enviada') throw new AppError('Só dá para concluir uma competência enviada pelo cliente.');
    const n = (await c.query('SELECT count(*)::int n FROM movimentacoes WHERE empresa_id=$1 AND competencia=$2 AND (correcao_pedida OR conta_codigo IS NULL)', [e.id, competencia])).rows[0].n;
    if (n) throw new AppError(`Há ${n} movimentação(ões) sem conta ou com correção pedida. Resolva antes de concluir.`);
    await c.query(`UPDATE conciliacoes SET status='concluida',concluida_em=now(),atualizado_por=$3,atualizado_em=now() WHERE empresa_id=$1 AND competencia=$2`, [e.id, competencia, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'conciliacao.concluir', entidade: 'conciliacao', entidadeId: `${e.id}:${competencia}`, detalhes: { competencia } });
  });
  // leva a conciliação concluída ao Conciliador Contvoo (Integrador); falha aqui não desfaz a conclusão
  await enviarAoConciliador(e, competencia, await listarConciliacao(actor, e.id, competencia));
}
export async function reabrirConciliacao(actor: Actor, empresaId: string, competencia: string) {
  exigirAdmin(actor); const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  await tx(async (c) => {
    const st = await travarConciliacao(c, e.id, competencia);
    if (st === 'revisao') throw new AppError('Esta competência já está aberta para o cliente.');
    await c.query(`UPDATE conciliacoes SET status='revisao',mensagem=NULL,atualizado_por=$3,atualizado_em=now() WHERE empresa_id=$1 AND competencia=$2`, [e.id, competencia, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'conciliacao.reabrir', entidade: 'conciliacao', entidadeId: `${e.id}:${competencia}`, detalhes: { competencia, de: st } });
  });
}

/** Conferência de saldos por conta (só afirma "confere" quando há saldo inicial e final no arquivo; senão: sem dados). */
export type SaldoConta = { contaId: string; banco: string; conta: string | null; lancamentos: number; entradas: number; saidas: number; saldoInicial: number | null; saldoInicialDoExtrato: number | null; saldoInicialInformado: boolean; saldoCalculado: number | null; saldoFinalExtrato: number | null; confere: boolean | null; diferenca: number | null };
export async function conferenciaSaldos(actor: Actor, empresaId: string, competencia: string): Promise<SaldoConta[]> {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  const somas = (await query(
    `SELECT cb.id, cb.banco, cb.conta, count(m.id)::int n, coalesce(sum(m.valor_centavos) FILTER (WHERE m.valor_centavos>0),0)::text ent, coalesce(sum(m.valor_centavos) FILTER (WHERE m.valor_centavos<0),0)::text sai
       FROM contas_bancarias cb JOIN movimentacoes m ON m.conta_id=cb.id AND m.competencia=$2 WHERE cb.empresa_id=$1 GROUP BY cb.id ORDER BY cb.banco, cb.conta`, [e.id, competencia])).rows;
  const imps = (await query(`SELECT conta_id, resumo FROM importacoes WHERE empresa_id=$1 AND competencia=$2 AND status='confirmada' ORDER BY resumo->'periodo'->>0, criado_em`, [e.id, competencia])).rows;
  const informados = new Map((await query('SELECT conta_id, saldo_anterior::text v FROM saldos_informados WHERE empresa_id=$1 AND competencia=$2', [e.id, competencia])).rows.map((r) => [r.conta_id as string, Number(r.v)]));
  return somas.map((s) => {
    const mine = imps.filter((i) => i.conta_id === s.id).map((i) => i.resumo as { saldoFinalInformado?: number | null; conferenciaSaldo?: { saldoAnterior: number | null; saldoFinalInformado: number | null } | null });
    const doExtrato = mine.find((r) => r.conferenciaSaldo?.saldoAnterior != null)?.conferenciaSaldo?.saldoAnterior ?? null;
    const ini = informados.get(s.id) ?? doExtrato; // o informado na tela vale mais que o lido do extrato
    const ultimo = [...mine].reverse().find((r) => r.conferenciaSaldo?.saldoFinalInformado != null || r.saldoFinalInformado != null);
    const fim = ultimo ? (ultimo.conferenciaSaldo?.saldoFinalInformado ?? ultimo.saldoFinalInformado ?? null) : null;
    const entradas = Number(s.ent), saidas = Number(s.sai);
    const calc = ini != null ? ini + entradas + saidas : null;
    const confere = calc != null && fim != null ? calc === fim : null;
    return { contaId: s.id, banco: s.banco, conta: s.conta, lancamentos: s.n, entradas, saidas, saldoInicial: ini, saldoInicialDoExtrato: doExtrato, saldoInicialInformado: informados.has(s.id), saldoCalculado: calc, saldoFinalExtrato: fim, confere, diferenca: calc != null && fim != null ? calc - fim : null };
  });
}

/** Campo "Saldo anterior" do cartão do banco: o cliente (enquanto a competência está com ele) ou o escritório informa o saldo de abertura;
 *  vazio volta a usar o saldo lido do extrato. Aceita "24.481,05", "-1.200,00" ou "24481.05". */
export function lerValorBr(txt: string): number | null {
  const t = txt.trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (!t) return null;
  const n = /,\d{1,2}$/.test(t) || t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  if (!/^-?\d+(\.\d{1,2})?$/.test(n)) throw new AppError('Valor inválido. Use, por exemplo, 24.481,05');
  return Math.round(Number(n) * 100);
}
export async function informarSaldoAnterior(actor: Actor, empresaId: string, contaId: string, competencia: string, valorTxt: string) {
  const e = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  if (!z.string().uuid().safeParse(contaId).success || !(await query('SELECT 1 FROM contas_bancarias WHERE id=$1 AND empresa_id=$2', [contaId, e.id])).rowCount) throw new AppError('Conta bancária não encontrada.', 'nao_encontrado');
  await exigirEditavel(actor, e.id, competencia);
  if (actor.papel === 'admin' && (await query(`SELECT 1 FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2 AND status='concluida'`, [e.id, competencia])).rowCount) throw new AppError('A competência já foi concluída. Reabra para o cliente antes de alterar o saldo.');
  const v = lerValorBr(valorTxt);
  await tx(async (c) => {
    if (v == null) await c.query('DELETE FROM saldos_informados WHERE conta_id=$1 AND competencia=$2', [contaId, competencia]);
    else await c.query(`INSERT INTO saldos_informados(conta_id,competencia,empresa_id,saldo_anterior,informado_por) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (conta_id,competencia) DO UPDATE SET saldo_anterior=EXCLUDED.saldo_anterior, informado_por=EXCLUDED.informado_por, informado_em=now()`, [contaId, competencia, e.id, v, actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'conciliacao.saldo_anterior', entidade: 'conta_bancaria', entidadeId: contaId, detalhes: { competencia, saldo_anterior_centavos: v } });
  });
}

/** Fila do escritório: situação de todas as empresas ativas na competência. */
export async function listarConciliacoesEscritorio(actor: Actor, competencia: string) {
  exigirAdmin(actor); competenciaSchema.parse(competencia);
  return (await query(
    `SELECT e.id, e.razao_social, coalesce(c.status,'revisao') status, c.enviada_em,
            count(m.id)::int linhas, count(m.id) FILTER (WHERE m.conta_codigo IS NULL)::int sem_conta,
            count(m.id) FILTER (WHERE NOT m.revisado AND m.confianca<>'A')::int nao_rev, count(m.id) FILTER (WHERE m.correcao_pedida)::int correcoes
       FROM empresas e LEFT JOIN conciliacoes c ON c.empresa_id=e.id AND c.competencia=$1 LEFT JOIN movimentacoes m ON m.empresa_id=e.id AND m.competencia=$1
      WHERE e.situacao='ativa' GROUP BY e.id, c.status, c.enviada_em
      ORDER BY (coalesce(c.status,'revisao')='enviada') DESC, (count(m.id)=0), e.razao_social`, [competencia])).rows as
    { id: string; razao_social: string; status: StatusConc; enviada_em: string | null; linhas: number; sem_conta: number; nao_rev: number; correcoes: number }[];
}

/* ---------- edição de linhas ---------- */
const ids = z.array(z.number().int().positive()).min(1).max(5000);
async function linhasAcessiveis(actor: Actor, idsIn: number[], opts: { paraEditar?: boolean } = {}) {
  const lista = ids.parse([...new Set(idsIn)]);
  const { rows } = await query('SELECT id,empresa_id,competencia,valor_centavos::text valor,chave_normalizada chave,conta_codigo,participante_id FROM movimentacoes WHERE id = ANY($1)', [lista]);
  if (rows.length !== lista.length) throw new AppError('Movimentação não encontrada.', 'nao_encontrado');
  if (opts.paraEditar) for (const k of new Set(rows.map((r) => `${r.empresa_id}|${r.competencia}`))) { const [emp, comp] = k.split('|'); await obterEmpresa(actor, emp); await exigirEditavel(actor, emp, comp); }
  for (const emp of new Set(rows.map((r) => r.empresa_id as string))) await obterEmpresa(actor, emp); // mesma regra de acesso da empresa
  return rows.map((r) => ({ id: Number(r.id), competencia: r.competencia as string, empresaId: r.empresa_id as string, valor: Number(r.valor), chave: r.chave as string, conta: r.conta_codigo as number | null, participanteId: r.participante_id as string | null }));
}
/** O cliente/fornecedor da linha (inclusive o sugerido pela IA) vira lembrança: no mês seguinte a mesma descrição já vem com ele. */
async function lembrarParticipante(c: Runner, empresaId: string, chave: string, valor: number, participanteId: string | null) {
  if (!chave || !participanteId) return;
  await c.query('UPDATE dicionario_classificacao SET participante_id=$4 WHERE empresa_id=$1 AND chave=$2 AND sentido=$3', [empresaId, chave, valor > 0 ? 'C' : 'D', participanteId]);
}
async function aprender(c: Runner, empresaId: string, chave: string, valor: number, conta: number) {
  if (!chave || conta === CODIGO_NAO_SEI) return; // "Não sei identificar" não vira regra para os próximos meses
  await c.query(
    `INSERT INTO dicionario_classificacao(empresa_id,chave,sentido,conta_codigo) VALUES ($1,$2,$3,$4)
     ON CONFLICT (empresa_id,chave,sentido) DO UPDATE SET conta_codigo=EXCLUDED.conta_codigo, vezes=dicionario_classificacao.vezes+1, atualizado_em=now()`, [empresaId, chave, valor > 0 ? 'C' : 'D', conta]);
}
/** Escolher a conta (uma linha ou várias de uma vez). Conta humana = confiança Alta, revisada, e vira regra deste cliente. */
export async function classificarEmLote(actor: Actor, idsIn: number[], contaCodigo: number) {
  const ls = await linhasAcessiveis(actor, idsIn, { paraEditar: true });
  await tx(async (c) => {
    for (const emp of new Set(ls.map((l) => l.empresaId))) {
      if (!(await c.query('SELECT 1 FROM plano_contas WHERE empresa_id=$1 AND codigo=$2 AND ativo', [emp, contaCodigo])).rowCount) throw new AppError('Essa conta não existe no plano deste cliente.');
    }
    for (const l of ls) {
      await c.query(`UPDATE movimentacoes SET conta_codigo=$2,confianca='A',origem='manual',motivo=NULL,revisado=true,revisado_por=$3,revisado_em=now(),classificado_por=$3,classificado_em=now() WHERE id=$1`, [l.id, contaCodigo, actor.id]);
      await aprender(c, l.empresaId, l.chave, l.valor, contaCodigo);
      await lembrarParticipante(c, l.empresaId, l.chave, l.valor, l.participanteId);
    }
    if (actor.papel === 'cliente') await c.query('UPDATE movimentacoes SET correcao_pedida=false WHERE id=ANY($1)', [ls.map((l) => l.id)]);
    await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.classificar', entidade: 'movimentacao', entidadeId: String(ls[0].id), detalhes: { linhas: ls.length, conta: contaCodigo } });
  });
  return ls.length;
}
/** Botão OK: confirma a classificação sugerida (exige conta) e ensina o sistema. */
export async function confirmarLinhas(actor: Actor, idsIn: number[]) {
  const ls = await linhasAcessiveis(actor, idsIn, { paraEditar: true });
  if (ls.some((l) => l.conta == null)) throw new AppError('Escolha uma conta antes de confirmar.');
  await tx(async (c) => {
    for (const l of ls) {
      await c.query(`UPDATE movimentacoes SET confianca='A',revisado=true,revisado_por=$2,revisado_em=now() WHERE id=$1`, [l.id, actor.id]);
      await aprender(c, l.empresaId, l.chave, l.valor, l.conta!);
      await lembrarParticipante(c, l.empresaId, l.chave, l.valor, l.participanteId);
    }
    if (actor.papel === 'cliente') await c.query('UPDATE movimentacoes SET correcao_pedida=false WHERE id=ANY($1)', [ls.map((l) => l.id)]);
    await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.confirmar', entidade: 'movimentacao', entidadeId: String(ls[0].id), detalhes: { linhas: ls.length } });
  });
  return ls.length;
}
/** Editor da linha (botão Salvar): complemento, observação, nota e, se informada, a conta. Linha com categoria fica confirmada (Alta). */
const notaSchema = z.string().trim().max(60, 'Número da nota muito longo.').regex(/^[\w./ -]*$/, 'Use só números, letras, ponto, barra ou hífen no número da nota.');
export async function editarLinha(actor: Actor, id: number, input: { contaCodigo?: number | null; complemento?: string; observacao?: string; notaFiscal?: string; semNota?: boolean }) {
  const d = z.object({ contaCodigo: z.number().int().positive().nullish(), complemento: z.string().max(300).optional(), observacao: z.string().max(1000).optional(), notaFiscal: notaSchema.optional(), semNota: z.boolean().optional() }).parse(input);
  const [l] = await linhasAcessiveis(actor, [id], { paraEditar: true });
  await tx(async (c) => {
    await c.query('UPDATE movimentacoes SET complemento=$2, observacao=$3 WHERE id=$1', [id, d.complemento?.trim() || null, d.observacao?.trim() || null]);
    if (d.notaFiscal !== undefined || d.semNota !== undefined) {
      const nota = d.semNota ? null : d.notaFiscal || null; // número informado tira o "sem nota"; "sem nota" apaga o número
      await c.query('UPDATE movimentacoes SET nota_fiscal=$2, sem_nota=$3, nota_ia=false WHERE id=$1', [id, nota, !!d.semNota && !nota]);
    }
    if (actor.papel === 'cliente') await c.query('UPDATE movimentacoes SET correcao_pedida=false WHERE id=$1', [id]);
    await registrar(c, { usuarioId: actor.id, empresaId: l.empresaId, acao: 'conciliacao.editar', entidade: 'movimentacao', entidadeId: String(id) });
  });
  // Salvar no editor = a pessoa conferiu a linha: com categoria, vira confiança Alta (revisada) e ensina o sistema.
  if (d.contaCodigo && d.contaCodigo !== l.conta) await classificarEmLote(actor, [id], d.contaCodigo);
  else if (l.conta != null) await confirmarLinhas(actor, [id]);
}

/** Excluir lançamentos um a um ou em lote (ex.: linha que não é da empresa). Fica registrado na auditoria com data, descrição e valor.
 *  Cliente: enquanto a competência estiver com ele. Escritório: enquanto não estiver concluída. */
export async function excluirLinhas(actor: Actor, idsIn: number[]) {
  const ls = await linhasAcessiveis(actor, idsIn, { paraEditar: true });
  await tx(async (c) => {
    for (const k of new Set(ls.map((l) => `${l.empresaId}|${l.competencia}`))) {
      const [emp, comp] = k.split('|');
      const st = (await c.query('SELECT status FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [emp, comp])).rows[0]?.status;
      if (st === 'concluida') throw new AppError('A competência já foi concluída. Reabra para o cliente antes de excluir lançamentos.');
    }
    const apagadas = (await c.query('DELETE FROM movimentacoes WHERE id=ANY($1) RETURNING id, data::text data, descricao_original, valor_centavos::text valor', [ls.map((l) => l.id)])).rows;
    for (const r of apagadas) await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.excluir_lancamento', entidade: 'movimentacao', entidadeId: String(r.id), detalhes: { data: r.data, descricao: r.descricao_original, valor_centavos: Number(r.valor) } });
  });
  return ls.length;
}

/* ================= Clientes e fornecedores (cadastro feito pelo próprio cliente ao conciliar) ================= */
export type Participante = { id: string; tipo: 'cliente' | 'fornecedor'; nome: string; documento: string | null };
const participanteSchema = z.object({
  tipo: z.enum(['cliente', 'fornecedor']),
  nome: z.string().trim().min(2, 'Informe o nome.').max(120, 'Nome muito longo.'),
  documento: z.string().optional().transform((v) => (v ?? '').replace(/\D/g, '') || null)
    .refine((v) => !v || v.length === 11 || v.length === 14, 'CPF ou CNPJ inválido (11 ou 14 números).'),
});
export async function listarParticipantes(actor: Actor, empresaId: string): Promise<Participante[]> {
  const e = await obterEmpresa(actor, empresaId);
  return (await query('SELECT id,tipo,nome,documento FROM participantes WHERE empresa_id=$1 ORDER BY lower(nome)', [e.id])).rows;
}
/** Botão "+": cadastra o cliente ou fornecedor. Se já existir com o mesmo nome, devolve o existente (sem duplicar). */
export async function criarParticipante(actor: Actor, empresaId: string, input: z.input<typeof participanteSchema>): Promise<Participante> {
  const e = await obterEmpresa(actor, empresaId); const d = participanteSchema.parse(input);
  return tx(async (c) => {
    const ja = (await c.query('SELECT id,tipo,nome,documento FROM participantes WHERE empresa_id=$1 AND tipo=$2 AND lower(nome)=lower($3)', [e.id, d.tipo, d.nome])).rows[0];
    if (ja) return ja;
    const r = (await c.query('INSERT INTO participantes(empresa_id,tipo,nome,documento,criado_por) VALUES ($1,$2,$3,$4,$5) RETURNING id,tipo,nome,documento', [e.id, d.tipo, d.nome, d.documento, actor.id])).rows[0];
    await registrar(c, { usuarioId: actor.id, empresaId: e.id, acao: 'participante.criar', entidade: 'participante', entidadeId: r.id, detalhes: { tipo: d.tipo } });
    return r;
  });
}
/** Define o cliente/fornecedor de uma ou várias linhas (null tira). O histórico lembra para os próximos meses. */
export async function definirParticipante(actor: Actor, idsIn: number[], participanteId: string | null) {
  const ls = await linhasAcessiveis(actor, idsIn, { paraEditar: true });
  if (participanteId !== null) {
    if (!z.string().uuid().safeParse(participanteId).success) throw new AppError('Cliente ou fornecedor não encontrado.', 'nao_encontrado');
    const p = (await query('SELECT empresa_id FROM participantes WHERE id=$1', [participanteId])).rows[0];
    if (!p || ls.some((l) => l.empresaId !== p.empresa_id)) throw new AppError('Cliente ou fornecedor não encontrado.', 'nao_encontrado');
  }
  await tx(async (c) => {
    await c.query('UPDATE movimentacoes SET participante_id=$2, participante_ia=false WHERE id=ANY($1)', [ls.map((l) => l.id), participanteId]);
    for (const l of ls) if (l.chave) await c.query('UPDATE dicionario_classificacao SET participante_id=$4 WHERE empresa_id=$1 AND chave=$2 AND sentido=$3', [l.empresaId, l.chave, l.valor > 0 ? 'C' : 'D', participanteId]);
    if (actor.papel === 'cliente') await c.query('UPDATE movimentacoes SET correcao_pedida=false WHERE id=ANY($1)', [ls.map((l) => l.id)]);
    await registrar(c, { usuarioId: actor.id, empresaId: ls[0].empresaId, acao: 'conciliacao.participante', entidade: 'movimentacao', entidadeId: String(ls[0].id), detalhes: { linhas: ls.length } });
  });
  return ls.length;
}

/* ================= Comprovante por lançamento (nota, boleto ou recibo) ================= */
export const COMPROVANTE_MAX = 10 * 1024 * 1024; export const COMPROVANTES_POR_LINHA = 5;
const EXT_COMPROVANTE: Record<string, string> = { pdf: 'pdf', jpg: 'jpg', jpeg: 'jpg', png: 'png' };
/** Anexa um PDF ou foto à movimentação (quem pode editar a linha pode anexar). */
export async function anexarComprovante(actor: Actor, movimentacaoId: number, arq: { nome: string; dados: Buffer }) {
  const [l] = await linhasAcessiveis(actor, [movimentacaoId], { paraEditar: true });
  if (!arq.dados.length) throw new AppError('Selecione o arquivo do comprovante.');
  if (arq.dados.length > COMPROVANTE_MAX) throw new AppError('O comprovante passa de 10 MB. Envie um arquivo menor (ou uma foto com menos resolução).');
  const ext = EXT_COMPROVANTE[(arq.nome.split('.').pop() ?? '').toLowerCase()];
  if (!ext) throw new AppError('Envie o comprovante em PDF, JPG ou PNG.');
  if (!assinaturaOk(ext, arq.dados)) throw new AppError(`"${nomeSeguro(arq.nome)}" não é um ${ext.toUpperCase()} válido.`);
  const n = (await query('SELECT count(*)::int n FROM movimentacao_comprovantes WHERE movimentacao_id=$1 AND removido_em IS NULL', [l.id])).rows[0].n as number;
  if (n >= COMPROVANTES_POR_LINHA) throw new AppError(`Cada lançamento aceita até ${COMPROVANTES_POR_LINHA} comprovantes.`);
  const chave = `${l.empresaId}/comprovantes/${randomUUID()}`;
  await gravarOuAvisar(chave, arq.dados);
  return tx(async (c) => {
    const r = await c.query(
      `INSERT INTO movimentacao_comprovantes(movimentacao_id,empresa_id,nome_original,chave_storage,tamanho,sha256,enviado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [l.id, l.empresaId, nomeSeguro(arq.nome), chave, arq.dados.length, createHash('sha256').update(arq.dados).digest('hex'), actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: l.empresaId, acao: 'conciliacao.comprovante_anexar', entidade: 'movimentacao', entidadeId: String(l.id) });
    return { id: r.rows[0].id as string, nome: nomeSeguro(arq.nome) };
  });
}
async function obterComprovante(actor: Actor, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('Comprovante não encontrado.', 'nao_encontrado');
  const k = (await query('SELECT * FROM movimentacao_comprovantes WHERE id=$1 AND removido_em IS NULL', [id])).rows[0];
  if (!k) throw new AppError('Comprovante não encontrado.', 'nao_encontrado');
  await obterEmpresa(actor, k.empresa_id); // mesma regra de acesso da empresa; mesma resposta se não for sua
  return k;
}
export async function baixarComprovante(actor: Actor, id: string) {
  const k = await obterComprovante(actor, id);
  const dados = await ler(k.chave_storage);
  await tx((c) => registrar(c, { usuarioId: actor.id, empresaId: k.empresa_id, acao: 'conciliacao.comprovante_baixar', entidade: 'movimentacao', entidadeId: String(k.movimentacao_id) }));
  return { dados, nome: k.nome_original as string };
}
/** Retirar um comprovante errado (enquanto a competência estiver aberta para quem remove). */
export async function removerComprovante(actor: Actor, id: string) {
  const k = await obterComprovante(actor, id);
  await linhasAcessiveis(actor, [Number(k.movimentacao_id)], { paraEditar: true });
  await tx(async (c) => {
    await c.query('UPDATE movimentacao_comprovantes SET removido_em=now() WHERE id=$1', [id]);
    await registrar(c, { usuarioId: actor.id, empresaId: k.empresa_id, acao: 'conciliacao.comprovante_remover', entidade: 'movimentacao', entidadeId: String(k.movimentacao_id), detalhes: { nome: k.nome_original } });
  });
  await apagar(k.chave_storage);
}

/* ================= Plano genérico de categorias (todas as empresas) ================= */
/** Garante o plano genérico na(s) empresa(s): insere as categorias que faltarem, sem mexer nas existentes nem no plano do Domínio. */
export async function garantirPlanoGenerico(r: Runner, empresaId?: string) {
  const { PLANO_GENERICO } = await import('../plano-generico');
  const empresas = empresaId ? [empresaId] : (await r.query('SELECT id FROM empresas')).rows.map((x) => x.id as string);
  const col = (k: keyof (typeof PLANO_GENERICO)[number]) => PLANO_GENERICO.map((c) => c[k]);
  for (const e of empresas) {
    await r.query(
      `INSERT INTO plano_contas(empresa_id,codigo,classificacao,nome,grupo,descricao,tipo,generico)
       SELECT $1, * , true FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       ON CONFLICT (empresa_id,codigo) DO NOTHING`,
      [e, col('codigo'), col('classificacao'), col('nome'), col('grupo'), col('descricao'), col('tipo')]);
  }
  return empresas.length;
}

/** Marca vários lançamentos como "sem nota" de uma vez (o número, se houver, é apagado). */
/** Troca ou tira só o número da nota (usado ao corrigir a sugestão da IA); não confirma a categoria. `null` = deixa sem nota informada. */
export async function definirNota(actor: Actor, id: number, notaIn: string | null) {
  const nota = notaIn === null ? null : notaSchema.parse(notaIn) || null;
  const [l] = await linhasAcessiveis(actor, [id], { paraEditar: true });
  await query('UPDATE movimentacoes SET nota_fiscal=$2, sem_nota=false, nota_ia=false, nota_documento_id=NULL WHERE id=$1', [id, nota]);
  await registrar({ query } as never, { usuarioId: actor.id, empresaId: l.empresaId, acao: 'conciliacao.nota', entidade: 'movimentacao', entidadeId: String(id), detalhes: { limpa: nota === null } });
}
export async function marcarSemNota(actor: Actor, idsIn: number[]) {
  const ls = await linhasAcessiveis(actor, idsIn, { paraEditar: true });
  await tx(async (c) => {
    await c.query('UPDATE movimentacoes SET nota_fiscal=NULL, sem_nota=true, nota_ia=false, nota_documento_id=NULL WHERE id = ANY($1)', [ls.map((l) => l.id)]);
    for (const emp of new Set(ls.map((l) => l.empresaId))) await registrar(c, { usuarioId: actor.id, empresaId: emp, acao: 'conciliacao.sem_nota', entidade: 'movimentacao', detalhes: { linhas: ls.filter((l) => l.empresaId === emp).length } });
  });
  return ls.length;
}
