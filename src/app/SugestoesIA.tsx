'use client';
// Contvoo AI com o Claude: pede sugestões para os lançamentos sem categoria (150 por rodada, até acabar) e mostra o andamento.
import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { acaoSugerirIA } from './conciliacao-actions';
import type { Linha } from './ConciliacaoTabela';

/** Lançamentos que ainda podem ir para a IA: sem categoria, não revisados e não analisados. */
export const pendentesIA = (ls: Linha[]) => ls.filter((l) => !l.revisado && l.conta_codigo == null && !l.ia_ok).length;

export function useSugestoesIA(empresaId: string, mes: string) {
  const router = useRouter(); const ocupado = useRef(false);
  const [rodando, setRodando] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [erro, setErro] = useState<string | null>(null);
  const iniciar = useCallback(async (quantos: number) => {
    if (ocupado.current || quantos <= 0) return; ocupado.current = true;
    setRodando(true); setErro(null);
    setMsg(`O Contvoo AI está consultando a inteligência artificial (Claude) para sugerir a categoria de ${quantos} lançamento(s) que ele não reconheceu…`);
    let analisadas = 0, sugeridas = 0;
    try {
      for (let rodada = 0; rodada < 12; rodada++) {
        const r = await acaoSugerirIA(empresaId, mes);
        if (!r.ok) { setErro(r.erro); break; }
        analisadas += r.analisadas; sugeridas += r.sugeridas; router.refresh();
        if (!r.restantes || !r.analisadas) break;
        setMsg(`O Contvoo AI já analisou ${analisadas} lançamento(s) com a inteligência artificial. Faltam ${r.restantes}…`);
      }
    } finally {
      ocupado.current = false; setRodando(false);
      setMsg(!analisadas ? null : sugeridas
        ? `A inteligência artificial sugeriu a categoria de ${sugeridas} de ${analisadas} lançamento(s). Confira cada sugestão antes de confirmar.`
        : `A inteligência artificial analisou ${analisadas} lançamento(s), mas não teve segurança para sugerir categoria. Escolha a categoria ou marque "Não sei identificar".`);
    }
  }, [empresaId, mes, router]);
  return { rodando, msg, erro, iniciar };
}

export function AvisoIA({ rodando, msg, erro }: { rodando: boolean; msg: string | null; erro: string | null }) {
  if (erro) return <div className="aviso erro" role="alert">Contvoo AI: {erro}</div>;
  if (!msg) return null;
  return <div className="aviso info" role="status" aria-live="polite">{rodando && <span className="ia-girando" aria-hidden="true" />}{msg}</div>;
}
