'use server';
import { exigirUsuario } from '@/lib/session';
import { mensagemDeErro } from '@/lib/actions-util';
import { pedirAtivacao } from '@/lib/services/ia-campanha';

/** O cliente clica em "Quero ativar o Contvoo AI": registra o pedido para o escritório (repetir não duplica). */
export async function acaoQueroIA(empresaId: string, origem: 'painel' | 'robo' | 'conciliacao'): Promise<{ ok: true } | { ok: false; erro: string }> {
  const u = await exigirUsuario('cliente');
  try { await pedirAtivacao(u, empresaId, origem); return { ok: true }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}
