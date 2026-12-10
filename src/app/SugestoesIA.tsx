'use client';
// Contvoo AI com o Claude: pede categoria e cliente/fornecedor dos lançamentos (150 por rodada, até acabar) e mostra o andamento.
import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { acaoSugerirIA } from './conciliacao-actions';
import type { Linha } from './ConciliacaoTabela';

/** Lançamentos que ainda podem ir para a IA: não revisados, ainda não analisados e que não vieram do histórico do cliente. */
export const pendentesIA = (ls: Linha[]) => ls.filter((l) => !l.revisado && !l.ia_ok && l.origem !== 'historico').length;

export function useSugestoesIA(empresaId: string, mes: string) {
  const router = useRouter(); const ocupado = useRef(false);
  const [rodando, setRodando] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [erro, setErro] = useState<string | null>(null);
  const iniciar = useCallback(async (quantos: number) => {
    if (ocupado.current || quantos <= 0) return; ocupado.current = true;
    setRodando(true); setErro(null);
    setMsg(`O Contvoo AI está consultando a inteligência artificial (Claude) para sugerir a categoria e identificar o cliente ou fornecedor de ${quantos} lançamento(s)…`);
    let analisadas = 0, sugeridas = 0, vinculados = 0;
    try {
      for (let rodada = 0; rodada < 12; rodada++) {
        const r = await acaoSugerirIA(empresaId, mes);
        if (!r.ok) { setErro(r.erro); break; }
        analisadas += r.analisadas; sugeridas += r.sugeridas; vinculados += r.vinculados; router.refresh();
        if (!r.restantes || !r.analisadas) break;
        setMsg(`O Contvoo AI já analisou ${analisadas} lançamento(s) com a inteligência artificial. Faltam ${r.restantes}…`);
      }
    } finally {
      ocupado.current = false; setRodando(false);
      setMsg(!analisadas ? null : sugeridas || vinculados
        ? `A inteligência artificial analisou ${analisadas} lançamento(s): sugeriu categoria para ${sugeridas}${vinculados ? ` e deixou ${vinculados} com cliente ou fornecedor já cadastrado` : ''}. Confira cada um antes de confirmar: você pode trocar a categoria e o cliente/fornecedor.`
        : `A inteligência artificial analisou ${analisadas} lançamento(s), mas não teve segurança para sugerir. Escolha a categoria ou marque "Não sei identificar".`);
    }
  }, [empresaId, mes, router]);
  return { rodando, msg, erro, iniciar };
}

export function AvisoIA({ rodando, msg, erro }: { rodando: boolean; msg: string | null; erro: string | null }) {
  if (erro) return <div className="aviso erro" role="alert">Contvoo AI: {erro}</div>;
  if (!msg) return null;
  return <div className="aviso info" role="status" aria-live="polite">{rodando && <span className="ia-girando" aria-hidden="true" />}{msg}</div>;
}
