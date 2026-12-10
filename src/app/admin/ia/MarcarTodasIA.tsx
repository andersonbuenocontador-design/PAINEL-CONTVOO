'use client';
// Caixinha do cabeçalho: marca/desmarca todas as empresas da lista (as caixinhas pertencem ao formulário "lote").
export function MarcarTodasIA() {
  return <input type="checkbox" aria-label="Marcar todas as empresas da lista" onChange={(e) => { const marcar = e.currentTarget.checked; document.querySelectorAll<HTMLInputElement>('input[name=ids][form=lote]').forEach((c) => { c.checked = marcar; }); }} />;
}
