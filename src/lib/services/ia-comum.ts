import Anthropic from '@anthropic-ai/sdk';
import { AppError } from '../errors';
import { soDigitos } from '../cnpj';

/* Peças comuns do Contvoo AI com o Claude (conciliação, leitura de documentos e assistente): chave, modelo, cliente e erros. */

export const MODELO_PADRAO = 'claude-opus-5-5';
export const iaLigada = () => !!process.env.ANTHROPIC_API_KEY?.trim() && process.env.CONTVOO_IA !== 'desligada';
export const modelo = () => process.env.CONTVOO_IA_MODELO?.trim() || MODELO_PADRAO;
export const esforco = (): 'low' | 'medium' | 'high' => (['low', 'medium', 'high'] as const).find((e) => e === process.env.CONTVOO_IA_ESFORCO?.trim()) ?? 'medium';

/** O que o painel usa do SDK (nos testes entra um cliente falso). */
export type ClienteIA = { beta: { messages: { parse: Anthropic['beta']['messages']['parse']; create: Anthropic['beta']['messages']['create'] } } };
let clienteFalso: ClienteIA | null = null;
let clienteReal: Anthropic | null = null;
/** Só para os testes. */
export function usarClienteIA(c: ClienteIA | null) { clienteFalso = c; }
export const cliente = (): ClienteIA => clienteFalso ?? (clienteReal ??= new Anthropic({ timeout: 120_000, maxRetries: 2 }));

/* ---------- dados pessoais: saem do painel trocados por marcadores ---------- */
export function mascararDocumentos(texto: string, cnpjEmpresa?: string | null): string {
  const proprio = soDigitos(cnpjEmpresa ?? '');
  return texto
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[E-MAIL]')
    .replace(/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g, (m) => (proprio.length === 14 && soDigitos(m) === proprio ? '[CNPJ DA PRÓPRIA EMPRESA]' : '[CNPJ]'))
    .replace(/(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g, '[CPF]')
    .replace(/[*xX]{3}\.?\d{3}\.?\d{3}-?[*xX]{2}/g, '[CPF]');
}


export function traduzirErro(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new AppError('A chave da API do Claude (ANTHROPIC_API_KEY) foi recusada. Confira a chave no Render.');
  if (e instanceof Anthropic.RateLimitError) return new AppError('O Claude está recebendo muitos pedidos agora. Tente de novo em alguns minutos.');
  if (e instanceof Anthropic.BadRequestError) return new AppError(`O Claude recusou o pedido: ${e.message.slice(0, 200)}`);
  if (e instanceof Anthropic.APIConnectionError) return new AppError('Não foi possível falar com o Claude agora. Tente de novo em alguns minutos.');
  if (e instanceof Anthropic.APIError) return new AppError(`O Claude respondeu com erro ${e.status ?? ''}. Tente de novo em alguns minutos.`);
  console.error('[contvoo ai]', e); return new AppError('Não foi possível pedir as sugestões ao Claude.');
}


/* ---------- custo aproximado ---------- */
// preço por milhão de tokens (US$): entrada, saída, leitura de cache, escrita de cache (5 min)
const PRECOS: Record<string, [number, number, number, number]> = { 'claude-opus-5-5': [4, 20, 0.2, 5] };
/** Custo em US$ de um uso; null quando o modelo não tem preço cadastrado. */
export function custoUsd(modeloUsado: string, entrada: number, saida: number, cacheLeitura: number, cacheEscrita: number): number | null {
  const p = PRECOS[modeloUsado]; if (!p) return null;
  return (entrada * p[0] + saida * p[1] + cacheLeitura * p[2] + cacheEscrita * p[3]) / 1e6;
}
