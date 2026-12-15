'use server';
import { exigirUsuario } from '@/lib/session';
import { mensagemDeErro } from '@/lib/actions-util';
import { perguntarChatbot } from '@/lib/services/chatbot-conversas';

/** Chat Bot do escritório: só lê as conversas do Digisac e devolve o texto da resposta. */
export async function acaoPerguntarChatbot(conversa: { role: 'user' | 'assistant'; content: string }[]): Promise<{ ok: true; texto: string; consultas: number } | { ok: false; erro: string }> {
  const u = await exigirUsuario('admin');
  try { return { ok: true, ...(await perguntarChatbot(u, conversa)) }; } catch (e) { return { ok: false, erro: mensagemDeErro(e) }; }
}
