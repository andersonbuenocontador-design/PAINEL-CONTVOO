// Leitor do extrato "Conta corrente - PJ" do BTG Pactual. Colunas: Data lançamento | Descrição | Entradas / Saídas (R$) | Saldo (R$),
// do mais recente para o mais antigo. O valor vem numa coluna só, com sinal (débito negativo). A descrição pode ter várias linhas
// ("Pix enviado para X" / "Mensagem - ..." / "Banco 033 | CNPJ ..."), centralizadas em volta da linha da data: parte fica acima
// e parte abaixo. Por isso os lançamentos são separados pela distância vertical entre as linhas (y), não pela ordem do texto.

type Lanc = { data: string; historico: string; complemento?: string; valor: number; tipo: 'C' | 'D' };
export type ExtBtg = {
  banco: string; agencia: string; conta: string; cnpj: string; saldoAnterior: number | null; saldoFinal: number | null;
  totais?: { cred: number; deb: number }; lancamentos: Lanc[];
};

const num = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const VALOR = String.raw`(-?\d{1,3}(?:\.\d{3})*,\d{2})`;
const reLinhaData = new RegExp(String.raw`^\s*(\d{2}\/\d{2}\/\d{4})\s*(.*?)\s+${VALOR}\s+${VALOR}\s*$`);
const reSaldo = new RegExp(String.raw`^\s*(\d{2}\/\d{2}\/\d{4})\s+Saldo de (abertura|fechamento)\s+${VALOR}\s*$`, 'i');
const reRodape = /Fale com nossa central|Ligue para:|Atendimento 24 horas|Ouvidoria:|Das 9h|©\s*\d{4} BTG|Data lan[çc]amento/i;

export const ehBtg = (linhas: string[]) =>
  linhas.some((l) => /BTG Pactual/i.test(l)) && linhas.some((l) => /Entradas \/ Sa[íi]das \(R\$\)/i.test(l));

export function lerBtg(linhas: string[] & { ys: number[] }): ExtBtg {
  // Cabeçalho: "Razão social   CNPJ   Banco   Agência   Conta" e, na linha seguinte, os valores
  const iCab = linhas.findIndex((l) => /CNPJ/i.test(l) && /Ag[êe]ncia/i.test(l) && /Conta\s*$/i.test(l.trim()));
  const campos = iCab >= 0 ? (linhas[iCab + 1] ?? '').trim().split(/\s{2,}/) : [];
  const [cnpj = '', , agencia = '', conta = ''] = campos.slice(-4);

  let saldoAnterior: number | null = null, saldoFinal: number | null = null;
  const totEnt = linhas.map((l) => l.match(/Total de entradas\s+R\$\s*([\d.]+,\d{2})/i)?.[1]).find(Boolean);
  const totSai = linhas.map((l) => l.match(/Total de sa[íi]das\s+R\$\s*([\d.]+,\d{2})/i)?.[1]).find(Boolean);

  // Só as linhas da tabela de lançamentos ("02. Lançamentos" em diante), sem cabeçalho de coluna e rodapé
  const ini = linhas.findIndex((l) => /^\s*02\.\s*Lan[çc]amentos/i.test(l));
  type Bloco = { data?: string; valor?: number; desc: string[] };
  const blocos: Bloco[] = [];
  let atual: Bloco | null = null; let yAnt = Infinity;
  for (let i = Math.max(ini, 0) + 1; i < linhas.length; i++) {
    const l = linhas[i]; const y = linhas.ys[i];
    if (!l.trim() || reRodape.test(l)) { atual = null; continue; }
    const s = l.match(reSaldo);
    if (s) { if (/abertura/i.test(s[2])) saldoAnterior = num(s[3]); else saldoFinal = num(s[3]); atual = null; continue; }
    // dentro de um lançamento as linhas ficam a ~7–14 pt; entre lançamentos, ~24 pt
    if (!atual || yAnt - y > 18) { atual = { desc: [] }; blocos.push(atual); }
    yAnt = y;
    const m = l.match(reLinhaData);
    if (m) {
      if (atual.data) { atual = { desc: [] }; blocos.push(atual); } // duas datas no mesmo bloco: separa
      atual.data = m[1]; atual.valor = num(m[3]);
      if (m[2].trim()) atual.desc.push(m[2].trim());
    } else atual.desc.push(l.trim().replace(/\s+/g, ' '));
  }

  const lancamentos: Lanc[] = [];
  for (const b of blocos) {
    if (!b.data || b.valor == null || !b.valor) continue;
    const [historico = 'Lançamento BTG', ...resto] = b.desc;
    lancamentos.push({ data: b.data, historico, complemento: resto.join(' | ') || undefined, valor: Math.abs(b.valor), tipo: b.valor < 0 ? 'D' : 'C' });
  }
  lancamentos.reverse(); // do mais antigo para o mais recente
  return {
    banco: 'BTG PACTUAL', agencia, conta, cnpj: cnpj.replace(/\D/g, ''), saldoAnterior, saldoFinal,
    totais: totEnt && totSai ? { cred: num(totEnt), deb: num(totSai) } : undefined, lancamentos,
  };
}
