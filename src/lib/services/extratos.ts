import { createHash } from 'node:crypto';
import { z } from 'zod';
import { query, tx } from '../db';
import { Actor, AppError, exigirAdmin } from '../errors';
import { ExtratoIlegivel, lerExtrato, type Movimento } from '../extrato-parser';
import { competenciaSchema, TAMANHO_MAX } from './documentos';
import { apagar, ler } from '../storage';
import { obterEmpresa } from './empresas';
import { registrar } from './auditoria';


import { chaveNormalizada } from '../chave';
import { classificarImportacao, exigirEditavel } from './conciliacao';
export { chaveNormalizada };
const vazio = (s?: string | null) => (s && s.trim() ? s.trim() : null);

/* ---------- Contas bancárias ---------- */
const contaSchema = z.object({
  banco: z.string().trim().min(1, 'Informe o banco.'),
  apelido: z.string().optional().transform(vazio),
  agencia: z.string().optional().transform(vazio),
  conta: z.string().optional().transform(vazio),
});
export async function criarConta(actor: Actor, empresaId: string, input: z.input<typeof contaSchema>) {
  exigirAdmin(actor); await obterEmpresa(actor, empresaId);
  const d = contaSchema.parse(input);
  return tx(async (c) => {
    try {
      const r = await c.query('INSERT INTO contas_bancarias(empresa_id,banco,apelido,agencia,conta) VALUES ($1,$2,$3,$4,$5) RETURNING id', [empresaId, d.banco, d.apelido, d.agencia, d.conta]);
      await registrar(c, { usuarioId: actor.id, empresaId, acao: 'conta.criar', entidade: 'conta', entidadeId: r.rows[0].id });
      return r.rows[0].id as string;
    } catch (e: any) { if (e.code === '23505') throw new AppError('Essa conta já está cadastrada para a empresa.', 'conflito'); throw e; }
  });
}
export async function definirContaAtiva(actor: Actor, id: string, ativo: boolean) {
  exigirAdmin(actor);
  await tx(async (c) => {
    const r = await c.query('UPDATE contas_bancarias SET ativo=$2 WHERE id=$1 RETURNING empresa_id', [id, ativo]);
    if (!r.rowCount) throw new AppError('Conta não encontrada.', 'nao_encontrado');
    await registrar(c, { usuarioId: actor.id, empresaId: r.rows[0].empresa_id, acao: ativo ? 'conta.ativar' : 'conta.desativar', entidade: 'conta', entidadeId: id });
  });
}
export async function listarContas(actor: Actor, empresaId: string, apenasAtivas = false) {
  const e = await obterEmpresa(actor, empresaId);
  return (await query(`SELECT id,banco,apelido,agencia,conta,ativo FROM contas_bancarias WHERE empresa_id=$1 ${apenasAtivas ? 'AND ativo' : ''} ORDER BY ativo DESC, banco, conta`, [e.id])).rows;
}

/** "Detectar pelo extrato": usa a conta da empresa com o mesmo número (e banco); se não houver, cadastra com o que o extrato informa. */
const digitos = (v?: string | null) => (v ?? '').replace(/\D/g, '').replace(/^0+/, '');
export async function contaDoExtrato(actor: Actor, empresaId: string, info?: { banco?: string; agencia?: string; conta?: string }) {
  await obterEmpresa(actor, empresaId); // cliente só na própria empresa
  const banco = (info?.banco && info.banco !== 'BANCO' ? info.banco : '').trim();
  const numero = digitos(info?.conta);
  const contas = (await query('SELECT id,banco,conta,ativo FROM contas_bancarias WHERE empresa_id=$1', [empresaId])).rows as { id: string; banco: string; conta: string | null; ativo: boolean }[];
  const igual = (c: { banco: string; conta: string | null }) => numero && digitos(c.conta) === numero && (!banco || !c.banco || c.banco.toUpperCase().includes(banco.toUpperCase()) || banco.toUpperCase().includes(c.banco.toUpperCase()));
  const achada = contas.find((c) => c.ativo && igual(c)) ?? contas.find(igual);
  if (achada) { if (!achada.ativo) throw new AppError(`A conta ${achada.banco} ${achada.conta ?? ''} está desativada. Fale com o escritório.`); return achada.id; }
  if (!numero) {
    const ativas = contas.filter((c) => c.ativo);
    if (ativas.length === 1) return ativas[0].id;
    throw new AppError('Não consegui identificar a conta pelo extrato. Escolha a conta na lista (ou peça ao escritório para cadastrá-la).');
  }
  return tx(async (c) => {
    const r = await c.query('INSERT INTO contas_bancarias(empresa_id,banco,agencia,conta) VALUES ($1,$2,$3,$4) RETURNING id', [empresaId, banco || 'Banco não identificado', info?.agencia || null, info?.conta || null]);
    await registrar(c, { usuarioId: actor.id, empresaId, acao: 'conta.criar_pelo_extrato', entidade: 'conta', entidadeId: r.rows[0].id, detalhes: { banco: banco || null } });
    return r.rows[0].id as string;
  });
}

/* ---------- Importação com prévia ---------- */
export type LinhaPrevia = Movimento & { duplicada: 'certa' | 'possivel' | null; foraPeriodo: boolean };

const mesDe = (comp: string) => comp;
export async function criarPrevia(actor: Actor, p: { empresaId: string; contaId: string; competencia: string; nome: string; dados: Buffer }) {
  const emp = await obterEmpresa(actor, p.empresaId);
  competenciaSchema.parse(p.competencia);
  await exigirEditavel(actor, emp.id, p.competencia);
  if (p.contaId && !(await query('SELECT 1 FROM contas_bancarias WHERE id=$1 AND empresa_id=$2 AND ativo', [p.contaId, emp.id])).rowCount) throw new AppError('Conta bancária não encontrada.', 'nao_encontrado');
  if (!p.dados.length) throw new AppError('O arquivo está vazio.');
  if (p.dados.length > TAMANHO_MAX) throw new AppError('Arquivo maior que 20 MB.');
  let ex;
  try { ex = await lerExtrato(p.nome, p.dados); } catch (e) { if (e instanceof ExtratoIlegivel) throw new AppError(e.message); throw e; }
  const conta = { id: p.contaId || await contaDoExtrato(actor, emp.id, ex.conta) };

  const ids = ex.movimentos.map((m) => m.idExterno).filter((x): x is string => !!x);
  const jaId = new Set(ids.length ? (await query('SELECT id_externo FROM movimentacoes WHERE conta_id=$1 AND id_externo = ANY($2)', [conta.id, ids])).rows.map((r) => r.id_externo) : []);
  const datas = ex.movimentos.map((m) => m.data).sort();
  const existentes = datas.length ? (await query(
    `SELECT data::text d, valor_centavos::text v, descricao_original t FROM movimentacoes WHERE conta_id=$1 AND data BETWEEN $2 AND $3`, [conta.id, datas[0], datas[datas.length - 1]])).rows : [];
  const setPossivel = new Set(existentes.map((r) => `${r.d}|${r.v}|${r.t}`));

  const linhas: LinhaPrevia[] = ex.movimentos.map((m) => ({
    ...m,
    foraPeriodo: mesDe(m.data.slice(0, 7)) !== p.competencia,
    duplicada: m.idExterno ? (jaId.has(m.idExterno) ? 'certa' : null) : setPossivel.has(`${m.data}|${m.valor}|${m.descricao}`) ? 'possivel' : null,
  }));
  const sha = createHash('sha256').update(p.dados).digest('hex');
  const arquivoRepetido = (await query(`SELECT 1 FROM importacoes WHERE conta_id=$1 AND sha256=$2 AND status='confirmada' LIMIT 1`, [conta.id, sha])).rowCount! > 0;
  const novas = linhas.filter((l) => !l.duplicada && !l.foraPeriodo);
  const resumo = {
    registros: linhas.length, entradas: linhas.filter((l) => l.valor > 0).reduce((a, l) => a + l.valor, 0), saidas: linhas.filter((l) => l.valor < 0).reduce((a, l) => a + l.valor, 0),
    periodo: datas.length ? [datas[0], datas[datas.length - 1]] : null, incompletos: ex.erros.length, erros: ex.erros.slice(0, 20),
    duplicadasCertas: linhas.filter((l) => l.duplicada === 'certa').length, duplicadasPossiveis: linhas.filter((l) => l.duplicada === 'possivel').length,
    foraPeriodo: linhas.filter((l) => l.foraPeriodo).length, aImportar: novas.length, saldoFinalInformado: ex.saldoFinalInformado ?? null, conferenciaSaldo: ex.conferenciaSaldo ?? null, arquivoRepetido,
  };
  return tx(async (c) => {
    const r = await c.query(
      `INSERT INTO importacoes(empresa_id,conta_id,competencia,nome_arquivo,formato,sha256,dados,resumo,criado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [emp.id, conta.id, p.competencia, p.nome.slice(-180), ex.formato, sha, JSON.stringify(linhas), JSON.stringify(resumo), actor.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: emp.id, acao: 'importacao.previa', entidade: 'importacao', entidadeId: r.rows[0].id, detalhes: { registros: linhas.length } });
    return r.rows[0].id as string;
  });
}

async function carregarImportacao(actor: Actor, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('Importação não encontrada.', 'nao_encontrado');
  const i = (await query('SELECT * FROM importacoes WHERE id=$1', [id])).rows[0];
  if (!i) throw new AppError('Importação não encontrada.', 'nao_encontrado');
  await obterEmpresa(actor, i.empresa_id);
  return i;
}
export async function obterPrevia(actor: Actor, id: string) {
  const i = await carregarImportacao(actor, id);
  const conta = (await query('SELECT banco,apelido,agencia,conta FROM contas_bancarias WHERE id=$1', [i.conta_id])).rows[0];
  return { id: i.id as string, empresaId: i.empresa_id as string, competencia: i.competencia as string, nomeArquivo: i.nome_arquivo as string, status: i.status as string, conta, resumo: i.resumo, linhas: i.dados as LinhaPrevia[] };
}
export async function cancelarImportacao(actor: Actor, id: string) {
  const i = await carregarImportacao(actor, id);
  if (i.status !== 'previa') throw new AppError('Esta importação já foi concluída.');
  await tx(async (c) => {
    await c.query(`UPDATE importacoes SET status='cancelada', dados='[]'::jsonb WHERE id=$1`, [id]);
    await registrar(c, { usuarioId: actor.id, empresaId: i.empresa_id, acao: 'importacao.cancelar', entidade: 'importacao', entidadeId: id });
  });
}
/** Retira da conciliação um extrato já gravado (ex.: entrou por engano): apaga os lançamentos dele.
 *  Só o escritório, enquanto a competência não estiver concluída. */
export async function excluirImportacao(actor: Actor, id: string) {
  exigirAdmin(actor); // a pedido do escritório, só ele exclui um extrato inteiro
  const i = await carregarImportacao(actor, id);
  if (i.status !== 'confirmada') throw new AppError('Este extrato não está na conciliação.');
  await tx(async (c) => {
    const st = (await c.query('SELECT status FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [i.empresa_id, i.competencia])).rows[0]?.status;
    if (st === 'concluida') throw new AppError(actor.papel === 'admin' ? 'A competência já foi concluída. Reabra para o cliente antes de excluir o extrato.' : 'Esta competência já foi concluída pelo escritório.');
    if (actor.papel !== 'admin' && st === 'enviada') throw new AppError('Esta competência já foi enviada ao escritório. Para excluir um extrato, fale com o escritório.');
    const r = await c.query('DELETE FROM movimentacoes WHERE importacao_id=$1', [id]);
    await c.query(`UPDATE importacoes SET status='cancelada' WHERE id=$1`, [id]);
    await registrar(c, { usuarioId: actor.id, empresaId: i.empresa_id, acao: 'importacao.excluir', entidade: 'importacao', entidadeId: id, detalhes: { lancamentos: r.rowCount, arquivo: i.nome_arquivo } });
  });
}
/** Grava as movimentações. Duplicadas certas nunca entram; possíveis duplicadas só se listadas em `incluirPossiveis` (índices).
 *  Linhas de outro mês (extrato que passa da virada do mês) vão para a competência do próprio mês, desde que ela ainda esteja
 *  aberta (não enviada nem concluída); se estiver fechada, ficam de fora. */
export async function confirmarImportacao(actor: Actor, id: string, incluirPossiveis: number[] = []) {
  const i = await carregarImportacao(actor, id);
  await exigirEditavel(actor, i.empresa_id, i.competencia);
  return tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`conta:${i.conta_id}`]);
    const atual = (await c.query('SELECT status,dados FROM importacoes WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (atual.status !== 'previa') throw new AppError('Esta importação já foi concluída ou cancelada.');
    const linhas = atual.dados as LinhaPrevia[]; const extras = new Set(incluirPossiveis);
    let gravadas = 0, ignoradas = 0; const outrosMeses: Record<string, number> = {};
    const aberta = new Map<string, boolean>(); // competência de outro mês ainda aberta?
    for (let k = 0; k < linhas.length; k++) {
      const l = linhas[k];
      if (l.duplicada === 'certa' || (l.duplicada === 'possivel' && !extras.has(k)) || l.valor === 0) { ignoradas++; continue; }
      const comp = l.foraPeriodo ? l.data.slice(0, 7) : i.competencia as string;
      if (l.foraPeriodo) {
        if (!aberta.has(comp)) {
          const st = (await c.query('SELECT status FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [i.empresa_id, comp])).rows[0]?.status;
          aberta.set(comp, st !== 'enviada' && st !== 'concluida');
        }
        if (!aberta.get(comp)) { ignoradas++; continue; }
      }
      const r = await c.query(
        `INSERT INTO movimentacoes(empresa_id,conta_id,importacao_id,competencia,data,descricao_original,valor_centavos,saldo_centavos,id_externo,documento,chave_normalizada)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
        [i.empresa_id, i.conta_id, id, comp, l.data, l.descricao, l.valor, l.saldo, l.idExterno, l.documento, chaveNormalizada(l.descricao)]);
      if (!r.rowCount) ignoradas++;
      else if (l.foraPeriodo) outrosMeses[comp] = (outrosMeses[comp] ?? 0) + 1;
      else gravadas++;
    }
    await classificarImportacao(c, i.empresa_id, id);
    await c.query(`UPDATE importacoes SET status='confirmada', confirmada_em=now(), dados='[]'::jsonb WHERE id=$1`, [id]);
    await registrar(c, { usuarioId: actor.id, empresaId: i.empresa_id, acao: 'importacao.confirmar', entidade: 'importacao', entidadeId: id, detalhes: { gravadas, ignoradas, outrosMeses } });
    return { gravadas, ignoradas, outrosMeses };
  });
}
export async function listarImportacoes(actor: Actor, empresaId: string, competencia: string) {
  const e = await obterEmpresa(actor, empresaId);
  return (await query(
    `SELECT i.id,i.nome_arquivo,i.status,i.criado_em,i.resumo,c.banco FROM importacoes i JOIN contas_bancarias c ON c.id=i.conta_id
      WHERE i.empresa_id=$1 AND i.competencia=$2 AND i.status<>'cancelada' ORDER BY i.criado_em DESC`, [e.id, competencia])).rows;
}


/** Envio direto para a conciliação (sem tela de prévia): lê, grava o que é novo e devolve o resumo.
 *  Ignora o que já existe (mesmo lançamento já importado) e o que é de outro mês; se o extrato inteiro é de UM outro mês,
 *  importa na conciliação desse mês. */
export async function importarDireto(actor: Actor, p: { empresaId: string; contaId?: string; competencia: string; nome: string; dados: Buffer }) {
  let competencia = p.competencia;
  let id = await criarPrevia(actor, { ...p, contaId: p.contaId ?? '' });
  let prev = await obterPrevia(actor, id);
  const meses = [...new Set(prev.linhas.map((l) => l.data.slice(0, 7)))];
  if (prev.resumo.aImportar === 0 && prev.linhas.length && prev.linhas.every((l) => l.foraPeriodo) && meses.length === 1) {
    const contaId = (await query('SELECT conta_id FROM importacoes WHERE id=$1', [id])).rows[0].conta_id as string; // a mesma conta já detectada
    await cancelarImportacao(actor, id);
    competencia = meses[0];
    id = await criarPrevia(actor, { ...p, contaId, competencia });
    prev = await obterPrevia(actor, id);
  }
  const r = await confirmarImportacao(actor, id, []);
  const contaId = (await query('SELECT conta_id FROM importacoes WHERE id=$1', [id])).rows[0].conta_id as string;
  const res = prev.resumo as { duplicadasCertas: number; duplicadasPossiveis: number; foraPeriodo: number; conferenciaSaldo: { confere: boolean | null } | null };
  const levados = Object.values(r.outrosMeses).reduce((a, n) => a + n, 0);
  return { competencia, contaId, gravadas: r.gravadas, jaExistiam: res.duplicadasCertas + res.duplicadasPossiveis, outrosMeses: r.outrosMeses, outroMes: Math.max(0, res.foraPeriodo - levados), banco: prev.conta?.banco as string | undefined, saldoConfere: res.conferenciaSaldo?.confere ?? null };
}

/** Barra extrato do período errado: se nenhum lançamento cai no mês pedido, o cliente provavelmente escolheu o arquivo errado.
 *  Arquivo ilegível ou sem lançamentos passa (o escritório confere). */
export async function conferirPeriodoExtrato(nome: string, dados: Buffer, competencia: string) {
  let datas: string[];
  try { datas = (await lerExtrato(nome, dados)).movimentos.map((m) => m.data).filter(Boolean).sort(); } catch { return; }
  if (!datas.length || datas.some((d) => d.slice(0, 7) === competencia)) return;
  const br = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const mes = (c: string) => `${c.slice(5, 7)}/${c.slice(0, 4)}`;
  throw new AppError(`Este extrato é de outro período (${br(datas[0])} a ${br(datas[datas.length - 1])}), mas você está enviando o documento de ${mes(competencia)}. Confira se escolheu o arquivo certo. Se ele for mesmo de outro mês, troque o mês no topo da página antes de enviar.`);
}

/** Escritório: tira da conciliação os lançamentos importados de um arquivo (ex.: extrato do período errado aprovado por engano). */
export async function retirarLancamentosDoArquivo(actor: Actor, arquivoId: string) {
  exigirAdmin(actor);
  const a = (await query('SELECT * FROM arquivos WHERE id=$1', [arquivoId])).rows[0];
  if (!a) throw new AppError('Arquivo não encontrado.', 'nao_encontrado');
  return tx(async (c) => {
    const imps = (await c.query(`SELECT id FROM importacoes WHERE empresa_id=$1 AND sha256=$2 AND status='confirmada'`, [a.empresa_id, a.sha256])).rows;
    let lancamentos = 0;
    for (const i of imps) {
      lancamentos += (await c.query('DELETE FROM movimentacoes WHERE importacao_id=$1', [i.id])).rowCount ?? 0;
      await c.query(`UPDATE importacoes SET status='cancelada' WHERE id=$1`, [i.id]);
    }
    await registrar(c, { usuarioId: actor.id, empresaId: a.empresa_id, acao: 'arquivo.retirar_lancamentos', entidade: 'arquivo', entidadeId: a.id, detalhes: { nome: a.nome_original, lancamentos_retirados: lancamentos } });
    return lancamentos;
  });
}

/** Extratos do mês (Documentos do mês com "extrato" no nome/categoria + PDFs avulsos que viraram importação). */
type Runner = Pick<import('pg').PoolClient, 'query'>;
async function extratosDoMes(r: Runner, empresaId: string, competencia: string) {
  const arquivos = (await r.query(
    `SELECT a.id, a.sha256, a.chave_storage, a.situacao FROM arquivos a JOIN exigencias x ON x.id=a.exigencia_id
      WHERE a.empresa_id=$1 AND a.competencia=$2 AND (x.nome || ' ' || coalesce(x.categoria,'')) ~* 'extrato'`, [empresaId, competencia])).rows;
  const avulsos = (await r.query(
    `SELECT d.id, d.sha256, d.chave_storage FROM documentos_avulsos d
      WHERE d.empresa_id=$1 AND d.competencia=$2 AND d.sha256 IN (SELECT sha256 FROM importacoes WHERE empresa_id=$1 AND status='confirmada')`, [empresaId, competencia])).rows;
  return { arquivos, avulsos };
}
export async function contarExtratosDoMes(actor: Actor, empresaId: string, competencia: string) {
  const emp = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  const { arquivos, avulsos } = await extratosDoMes({ query } as unknown as Runner, emp.id, competencia);
  const lancamentos = Number((await query('SELECT count(*) n FROM movimentacoes WHERE empresa_id=$1 AND competencia=$2', [emp.id, competencia])).rows[0].n);
  return { extratos: arquivos.filter((a) => a.situacao !== 'substituido').length + avulsos.length, lancamentos };
}

/** Cliente (ou escritório) apaga todos os extratos enviados no mês, mesmo aprovados, e zera a conciliação do mês.
 *  Também tira lançamentos desses extratos que tenham ido para outro mês (ex.: extrato do período errado).
 *  Para o cliente, só enquanto a conciliação não foi enviada ao escritório nem concluída. */
export async function apagarExtratosDoMes(actor: Actor, empresaId: string, competencia: string) {
  const emp = await obterEmpresa(actor, empresaId); competenciaSchema.parse(competencia);
  const r = await tx(async (c) => {
    const { arquivos, avulsos } = await extratosDoMes(c, emp.id, competencia);
    const shas = [...new Set([...arquivos, ...avulsos].map((a) => a.sha256 as string))];
    const imps = (await c.query(`SELECT id, competencia FROM importacoes WHERE empresa_id=$1 AND (competencia=$2 OR sha256 = ANY($3::char(64)[]))`, [emp.id, competencia, shas])).rows;
    const comps = new Set<string>([competencia, ...imps.map((i) => i.competencia as string)]);
    for (const comp of comps) await exigirEditavel(actor, emp.id, comp, c);
    const ids = imps.map((i) => i.id as string);
    const lancamentos = ids.length ? (await c.query('DELETE FROM movimentacoes WHERE importacao_id = ANY($1::uuid[])', [ids])).rowCount ?? 0 : 0;
    if (ids.length) await c.query('DELETE FROM importacoes WHERE id = ANY($1::uuid[])', [ids]);
    await c.query('DELETE FROM conciliacoes WHERE empresa_id=$1 AND competencia=$2', [emp.id, competencia]);
    if (arquivos.length) await c.query('DELETE FROM arquivos WHERE id = ANY($1::uuid[])', [arquivos.map((a) => a.id)]);
    if (avulsos.length) await c.query('DELETE FROM documentos_avulsos WHERE id = ANY($1::uuid[])', [avulsos.map((a) => a.id)]);
    await registrar(c, { usuarioId: actor.id, empresaId: emp.id, acao: 'extratos.apagar_mes', entidade: 'empresa', entidadeId: emp.id,
      detalhes: { competencia, arquivos: arquivos.length, avulsos: avulsos.length, aprovados: arquivos.filter((a) => a.situacao === 'aprovado').length, lancamentos, outros_meses: [...comps].filter((x) => x !== competencia) } });
    return { extratos: arquivos.filter((a) => a.situacao !== 'substituido').length + avulsos.length, lancamentos, chaves: [...arquivos, ...avulsos].map((a) => a.chave_storage as string) };
  });
  for (const k of r.chaves) await apagar(k).catch(() => {});
  return { extratos: r.extratos, lancamentos: r.lancamentos };
}

/** Frase para o usuário depois do envio direto. */
export function resumoImportacao(r: Awaited<ReturnType<typeof importarDireto>>, mesPedido?: string) {
  const mes = (c: string) => `${c.slice(5)}/${c.slice(0, 4)}`;
  const partes = [r.gravadas ? `${r.gravadas} lançamento(s)${r.banco ? ` do ${r.banco}` : ''} foram para a conciliação de ${mes(r.competencia)}` : 'Nenhum lançamento novo neste extrato'];
  if (mesPedido && mesPedido !== r.competencia) partes.push(`o extrato é de ${mes(r.competencia)}`);
  if (r.jaExistiam) partes.push(`${r.jaExistiam} já existiam e foram ignorados`);
  for (const [c, n] of Object.entries(r.outrosMeses ?? {})) partes.push(`${n} de ${mes(c)} foram para a conciliação de ${mes(c)}`);
  if (r.outroMes) partes.push(`${r.outroMes} de outro mês ficaram de fora (a competência já foi enviada ou concluída)`);
  if (r.saldoConfere === true) partes.push('saldo do extrato conferido');
  if (r.saldoConfere === false) partes.push('ATENÇÃO: o saldo do extrato não fechou; confira se faltou alguma página');
  return partes.join('; ') + '.';
}

/** O arquivo é extrato bancário? OFX; PDF de banco com leitor próprio; ou PDF de outro banco cujo saldo fecha. Evita tratar nota fiscal, recibo etc. como extrato. */
export async function pareceExtratoBancario(nome: string, dados: Buffer) {
  try {
    const ex = await lerExtrato(nome, dados);
    if (!ex.movimentos.length) return false;
    if (ex.formato === 'ofx') return true; // OFX é sempre extrato bancário (padrão de todos os bancos)
    // banco com leitor próprio, ou banco desconhecido lido pelo leitor genérico com o saldo do extrato fechando (prova de que é extrato e foi bem lido)
    return (!!ex.conta?.banco && ex.conta.banco !== 'BANCO') || ex.conferenciaSaldo?.confere === true;
  } catch { return false; }
}
/** Se o arquivo for extrato bancário, leva os lançamentos direto para a conciliação; senão devolve null sem efeito nenhum. */
export async function tentarImportarExtrato(actor: Actor, p: { empresaId: string; competencia: string; nome: string; dados: Buffer }) {
  if (!/\.(pdf|ofx)$/i.test(p.nome) || !(await pareceExtratoBancario(p.nome, p.dados))) return null;
  try { return await importarDireto(actor, p); } catch { return null; }
}
/** Endereço da conciliação já mostrando só os lançamentos daquela conta. */
export const urlConciliacao = (base: string, r: { competencia: string; contaId?: string }, msg: { ok?: string; erro?: string }) =>
  `${base}?competencia=${r.competencia}${r.contaId ? `&conta=${r.contaId}` : ''}${msg.erro ? `&erro=${encodeURIComponent(msg.erro)}` : ''}${msg.ok ? `&ok=${encodeURIComponent(msg.ok)}` : ''}#lancamentos`;

/** Conciliação puxa sozinha os extratos dos documentos anexados (Documentos do mês e Outros documentos) ainda não verificados.
 *  Cada arquivo é verificado uma vez; só vira lançamento o que for extrato de banco reconhecido. */
export async function puxarExtratosDosDocumentos(actor: Actor, empresaId: string) {
  const emp = await obterEmpresa(actor, empresaId);
  // só os arquivos enviados num documento que o escritório configurou como extrato (nome ou categoria com "extrato");
  // "Outros documentos" e os demais documentos pedidos nunca vão para a conciliação
  const pend = (await query(
    `SELECT 'arquivos' t, a.id, a.competencia, a.nome_original, a.chave_storage FROM arquivos a JOIN exigencias x ON x.id=a.exigencia_id
      WHERE a.empresa_id=$1 AND a.extrato_verificado_em IS NULL AND a.situacao<>'substituido' AND a.descartado_em IS NULL AND a.nome_original ~* '\\.(pdf|ofx)$'
        AND (x.nome || ' ' || coalesce(x.categoria,'')) ~* 'extrato'
      LIMIT 20`, [emp.id])).rows as { t: 'arquivos'; id: string; competencia: string; nome_original: string; chave_storage: string }[];
  const resultados: NonNullable<Awaited<ReturnType<typeof importarDireto>>>[] = [];
  for (const a of pend) {
    let dados: Buffer | null = null;
    try { dados = await ler(a.chave_storage); } catch { continue; } // armazenamento fora do ar: tenta de novo na próxima vez
    const r = await tentarImportarExtrato(actor, { empresaId: emp.id, competencia: a.competencia, nome: a.nome_original, dados });
    await marcarExtratoVerificado(a.t, a.id);
    if (r) resultados.push(r);
  }
  return resultados;
}
/** Escritório: lê na conciliação o extrato anexado num documento do mês (botão "Ler na conciliação" e "Anexar pelo escritório").
 *  Diferente da leitura automática, aqui o motivo da falha aparece (arquivo ilegível, conta não identificada, outro período...). */
export async function lerExtratoDoDocumento(actor: Actor, arquivoId: string) {
  exigirAdmin(actor);
  if (!z.string().uuid().safeParse(arquivoId).success) throw new AppError('Arquivo não encontrado.', 'nao_encontrado');
  const a = (await query(
    `SELECT a.id, a.empresa_id, a.competencia, a.nome_original, a.chave_storage, a.situacao, (x.nome || ' ' || coalesce(x.categoria,'')) rotulo
       FROM arquivos a JOIN exigencias x ON x.id=a.exigencia_id WHERE a.id=$1`, [arquivoId])).rows[0];
  if (!a) throw new AppError('Arquivo não encontrado.', 'nao_encontrado');
  await obterEmpresa(actor, a.empresa_id);
  if (a.situacao === 'substituido') throw new AppError('Esta versão já foi substituída. Use a versão atual do documento.');
  if (!/extrato/i.test(a.rotulo)) throw new AppError('Este documento não está configurado como extrato bancário (o nome ou a categoria precisa ter "extrato").');
  let dados: Buffer;
  try { dados = await ler(a.chave_storage); } catch { throw new AppError('Não consegui abrir o arquivo guardado. Tente de novo em instantes.'); }
  const r = await importarDireto(actor, { empresaId: a.empresa_id, competencia: a.competencia, nome: a.nome_original, dados });
  await marcarExtratoVerificado('arquivos', a.id);
  return r;
}
export async function marcarExtratoVerificado(tabela: 'arquivos' | 'documentos_avulsos', id: string) {
  await query(`UPDATE ${tabela === 'arquivos' ? 'arquivos' : 'documentos_avulsos'} SET extrato_verificado_em=now() WHERE id=$1`, [id]);
}

/** Cliente (ou escritório) exclui um documento pedido que enviou por engano, enquanto o escritório ainda não conferiu.
 *  Se era extrato, os lançamentos dele saem da conciliação (enquanto a competência estiver com o cliente). */
export async function excluirArquivoEnviado(actor: Actor, arquivoId: string) {
  if (!z.string().uuid().safeParse(arquivoId).success) throw new AppError('Arquivo não encontrado.', 'nao_encontrado');
  const a = (await query('SELECT * FROM arquivos WHERE id=$1', [arquivoId])).rows[0];
  if (!a) throw new AppError('Arquivo não encontrado.', 'nao_encontrado');
  await obterEmpresa(actor, a.empresa_id);
  if (actor.papel === 'cliente' && a.situacao !== 'enviado') throw new AppError(a.situacao === 'aprovado' ? 'Este documento já foi aprovado pelo escritório.' : 'O escritório já está conferindo este documento. Para trocar, fale com o escritório.');
  if (a.situacao === 'substituido') throw new AppError('Esta versão já foi substituída.');
  const imps = (await query(`SELECT id, competencia FROM importacoes WHERE empresa_id=$1 AND sha256=$2 AND status='confirmada'`, [a.empresa_id, a.sha256])).rows;
  for (const comp of new Set(imps.map((i) => i.competencia as string))) await exigirEditavel(actor, a.empresa_id, comp);
  await tx(async (c) => {
    let lancamentos = 0;
    for (const i of imps) {
      lancamentos += (await c.query('DELETE FROM movimentacoes WHERE importacao_id=$1', [i.id])).rowCount ?? 0;
      await c.query(`UPDATE importacoes SET status='cancelada' WHERE id=$1`, [i.id]);
    }
    await c.query('DELETE FROM arquivos WHERE id=$1', [a.id]);
    await registrar(c, { usuarioId: actor.id, empresaId: a.empresa_id, acao: 'arquivo.excluir', entidade: 'arquivo', entidadeId: a.id, detalhes: { nome: a.nome_original, competencia: a.competencia, versao: a.versao, lancamentos_retirados: lancamentos } });
  });
  await apagar(a.chave_storage).catch(() => {});
  return { competencia: a.competencia as string };
}
