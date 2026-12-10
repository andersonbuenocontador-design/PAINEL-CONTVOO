'use server';
import { redirect } from 'next/navigation';
import { exigirUsuario } from '@/lib/session';
import { executar, mensagemDeErro } from '@/lib/actions-util';
import { definirNota, classificarEmLote, concluirConciliacao, confirmarLinhas, definirContaPlanoAtiva, devolverParaCorrecao, editarLinha, enviarParaConferencia, importarPlano, limparCorrecao, pedirCorrecao, reabrirConciliacao, reclassificarNaoRevisadas, salvarContaPlano, marcarSemNota, anexarComprovante, removerComprovante, criarParticipante, definirParticipante, excluirLinhas, informarSaldoAnterior, type Participante } from '@/lib/services/conciliacao';

import { sugerirComIA, type ResultadoIA } from '@/lib/services/ia-conciliacao';
import { perguntarAssistente } from '@/lib/services/assistente';

type R = { ok: true } | { ok: false; erro: string };
const rodar = async (fn: () => Promise<unknown>): Promise<R> => { try { await fn(); return { ok: true }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; } };

/* chamadas da tabela interativa (retornam resultado; a tela atualiza sem recarregar tudo) */
export async function acaoClassificarLote(ids: number[], contaCodigo: number): Promise<R> { const u = await exigirUsuario(); return rodar(() => classificarEmLote(u, ids, contaCodigo)); }
export async function acaoConfirmarLinhas(ids: number[]): Promise<R> { const u = await exigirUsuario(); return rodar(() => confirmarLinhas(u, ids)); }
export async function acaoEditarLinha(id: number, d: { contaCodigo?: number | null; complemento?: string; observacao?: string; notaFiscal?: string; semNota?: boolean }): Promise<R> { const u = await exigirUsuario(); return rodar(() => editarLinha(u, id, d)); }
export async function acaoExcluirLinhas(ids: number[]): Promise<R> { const u = await exigirUsuario(); return rodar(() => excluirLinhas(u, ids)); }
/** Troca ou tira só o número da nota de um lançamento (não confirma a categoria). */
export async function acaoDefinirNota(id: number, nota: string | null): Promise<R> { const u = await exigirUsuario(); return rodar(() => definirNota(u, id, nota)); }
export async function acaoSemNota(ids: number[]): Promise<R> { const u = await exigirUsuario(); return rodar(() => marcarSemNota(u, ids)); }
/** Contvoo AI com o Claude: sugere a categoria dos lançamentos que o histórico e as regras não reconheceram (até 150 por chamada). */
export async function acaoSugerirIA(empresaId: string, competencia: string): Promise<({ ok: true } & ResultadoIA) | { ok: false; erro: string }> {
  const u = await exigirUsuario();
  try { return { ok: true, ...(await sugerirComIA(u, empresaId, competencia)) }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}

/** Comprovante por lançamento (PDF ou foto). Devolve o comprovante criado para a tela mostrar sem recarregar. */
export async function acaoAnexarComprovante(fd: FormData): Promise<{ ok: true; id: string; nome: string } | { ok: false; erro: string }> {
  const u = await exigirUsuario(); const f = fd.get('arquivo');
  if (!(f instanceof File)) return { ok: false, erro: 'Selecione o arquivo do comprovante.' };
  try { return { ok: true, ...(await anexarComprovante(u, Number(fd.get('movimentacaoId')), { nome: f.name, dados: Buffer.from(await f.arrayBuffer()) })) }; }
  catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}
export async function acaoRemoverComprovante(id: string): Promise<R> { const u = await exigirUsuario(); return rodar(() => removerComprovante(u, id)); }

/** Botão "+" do cliente/fornecedor e escolha do cliente/fornecedor do lançamento. */
export async function acaoCriarParticipante(empresaId: string, d: { tipo: 'cliente' | 'fornecedor'; nome: string; documento?: string }): Promise<{ ok: true; participante: Participante } | { ok: false; erro: string }> {
  const u = await exigirUsuario();
  try { return { ok: true, participante: await criarParticipante(u, empresaId, d) }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}
export async function acaoDefinirParticipante(ids: number[], participanteId: string | null): Promise<R> { const u = await exigirUsuario(); return rodar(() => definirParticipante(u, ids, participanteId)); }

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const baseDe = (papel: string, e: string) => (papel === 'admin' ? `/admin/empresas/${e}/extratos` : `/cliente/${e}/extratos`);
export async function acaoPedirCorrecao(ids: number[], motivo: string): Promise<R> { const u = await exigirUsuario('admin'); return rodar(() => pedirCorrecao(u, ids, motivo)); }
export async function acaoLimparCorrecao(ids: number[]): Promise<R> { const u = await exigirUsuario('admin'); return rodar(() => limparCorrecao(u, ids)); }

const voltarPara = (papel: string, e: string, c: string) => `${baseDe(papel, e)}?competencia=${c}`;
export async function acaoEnviarConferencia(fd: FormData) {
  const u = await exigirUsuario(); const e = s(fd, 'empresaId'), c = s(fd, 'competencia');
  await executar(voltarPara(u.papel, e, c), 'Competência enviada ao escritório para conferência.', () => enviarParaConferencia(u, e, c));
}
export async function acaoSaldoAnterior(fd: FormData) {
  const u = await exigirUsuario(); const e = s(fd, 'empresaId'), c = s(fd, 'competencia');
  await executar(voltarPara(u.papel, e, c), 'Saldo anterior salvo.', () => informarSaldoAnterior(u, e, s(fd, 'contaId'), c, s(fd, 'saldo')));
}
export async function acaoConcluirConciliacao(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId'), c = s(fd, 'competencia');
  await executar(voltarPara(u.papel, e, c), 'Competência concluída.', () => concluirConciliacao(u, e, c));
}
export async function acaoDevolverConciliacao(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId'), c = s(fd, 'competencia');
  await executar(voltarPara(u.papel, e, c), 'Competência devolvida ao cliente para correção.', () => devolverParaCorrecao(u, e, c, s(fd, 'mensagem')));
}
export async function acaoReabrirConciliacao(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId'), c = s(fd, 'competencia');
  await executar(voltarPara(u.papel, e, c), 'Competência reaberta para o cliente.', () => reabrirConciliacao(u, e, c));
}

/* plano de contas (somente escritório) */
export async function acaoSalvarContaPlano(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId');
  await executar(`/admin/empresas/${e}/plano`, 'Conta salva.', () => salvarContaPlano(u, e, { codigo: Number(s(fd, 'codigo')), classificacao: s(fd, 'classificacao'), nome: s(fd, 'nome') }));
}
export async function acaoAtivarContaPlano(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId');
  await executar(`/admin/empresas/${e}/plano`, 'Conta atualizada.', () => definirContaPlanoAtiva(u, s(fd, 'id'), s(fd, 'ativo') === 'true'));
}
export async function acaoImportarPlano(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId'); let destino: string;
  try { const r = await importarPlano(u, e, s(fd, 'texto')); destino = `/admin/empresas/${e}/plano?ok=${encodeURIComponent(`${r.lidas} conta(s) lida(s): ${r.novas} nova(s), ${r.atualizadas} atualizada(s).`)}`; }
  catch (x) { destino = `/admin/empresas/${e}/plano?erro=${encodeURIComponent(mensagemDeErro(x))}`; }
  redirect(destino);
}
export async function acaoReclassificar(fd: FormData) {
  const u = await exigirUsuario('admin'); const e = s(fd, 'empresaId'); let destino: string;
  try { const n = await reclassificarNaoRevisadas(u, e); destino = `/admin/empresas/${e}/plano?ok=${encodeURIComponent(`${n} lançamento(s) não revisado(s) reclassificado(s) com o plano atual.`)}`; }
  catch (x) { destino = `/admin/empresas/${e}/plano?erro=${encodeURIComponent(mensagemDeErro(x))}`; }
  redirect(destino);
}

/** Chat do assistente do Contvoo AI (painel do cliente): só lê; devolve o texto da resposta. */
export async function acaoPerguntarAssistente(empresaId: string, conversa: { role: 'user' | 'assistant'; content: string }[], competencia?: string): Promise<{ ok: true; texto: string } | { ok: false; erro: string }> {
  const u = await exigirUsuario('cliente');
  try { return { ok: true, ...(await perguntarAssistente(u, empresaId, conversa, competencia)) }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}
