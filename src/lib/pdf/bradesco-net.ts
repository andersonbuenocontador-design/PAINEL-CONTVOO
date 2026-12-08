// Leitor do extrato de conta corrente do Bradesco Net Empresa ("Extrato" com "Dados da empresa" e a tabela
// Data | Descrição | Documento | Tipo | Valor | Saldo (R$)), do mais recente para o mais antigo.
// A descrição de cada lançamento fica em duas linhas, uma ACIMA e outra ABAIXO da linha da data
// ("PIX RECEBIDO" / data, documento, valor / "REM: FULANO 25/11"); às vezes vem inteira na própria linha da data.
// Por isso os lançamentos são separados pela distância vertical (y): dentro de um lançamento as linhas ficam a ~5 pt,
// entre lançamentos a ~15 pt. "Saldo do dia" fecha cada dia e dá o saldo final. Os dias vêm do mais recente
// para o mais antigo, mas dentro do dia a ordem já é cronológica.

type Lanc = { data: string; historico: string; complemento?: string; valor: number; tipo: 'C' | 'D'; documento?: string };
export type ExtBradescoNet = {
  banco: string; agencia: string; conta: string; cnpj: string; saldoAnterior: number | null; saldoFinal: number | null; lancamentos: Lanc[];
};

const num = (v: string) => Number(v.replace(/\./g, '').replace(',', '.'));
const VALOR = String.raw`(-?\d{1,3}(?:\.\d{3})*,\d{2})`;
// data  [descrição]  [documento]  Débito|Crédito  valor  saldo
const reLinhaData = new RegExp(String.raw`^\s*(\d{2}\/\d{2}\/\d{4})\s*(.*?)\s+(D[ée]bito|Cr[ée]dito)\s+${VALOR}\s+${VALOR}\s*$`, 'i');
const reSaldoDia = new RegExp(String.raw`^\s*(\d{2}\/\d{2}\/\d{4})\s+Saldo do dia\s+${VALOR}\s*$`, 'i');
const reCabecalho = /^\s*Data\s+Descri[çc][ãa]o\s+Documento\s+Tipo\s+Valor\s+Saldo/i;
const reFim = /Extrato para simples confer|Telefones de contato|SAC - Al[ôo] Bradesco|Ouvidoria:|apoioaempresa@bradesco/i;
const reRuido = /^\s*(P[áa]gina\s+\d+|\d+\s*\/\s*\d+\s*$|Extrato\s*$|Lan[çc]amentos\s*$|Data e hora:|Per[íi]odo:|Busca de lan[çc]amentos)/i;

export const ehBradescoNet = (linhas: string[]) =>
  linhas.some((l) => reCabecalho.test(l)) &&
  (linhas.some((l) => /bradesco/i.test(l)) || linhas.some((l) => /Empresa \| CNPJ:/i.test(l)));

export function lerBradescoNet(linhas: string[] & { ys: number[] }): ExtBradescoNet {
  const emp = linhas.map((l) => l.match(/Empresa \| CNPJ:\s*(.*?)\s*\|\s*([\d./-]+)/i)).find(Boolean);
  const ag = linhas.map((l) => l.match(/Ag[êe]ncia \| Conta:\s*([\d-]+)\s*\|\s*([\d-]+)/i)).find(Boolean);

  type Bloco = { data?: string; valor?: number; saldo?: number; tipo?: 'C' | 'D'; doc?: string; desc: string[] };
  const blocos: Bloco[] = [];
  const saldosDia: { data: string; saldo: number }[] = [];
  let atual: Bloco | null = null; let yAnt = Infinity; let naTabela = false;

  for (let i = 0; i < linhas.length; i++) {
    const l = linhas[i]; const y = linhas.ys[i];
    if (reCabecalho.test(l)) { naTabela = true; atual = null; continue; } // cabeçalho (repete em cada página)
    if (!naTabela) continue;
    if (reFim.test(l)) { naTabela = false; atual = null; continue; }
    if (!l.trim() || reRuido.test(l)) { atual = null; continue; }
    const s = l.match(reSaldoDia);
    if (s) { saldosDia.push({ data: s[1], saldo: num(s[2]) }); atual = null; continue; }
    if (!atual || yAnt - y > 9) { atual = { desc: [] }; blocos.push(atual); }
    yAnt = y;
    const m = l.match(reLinhaData);
    if (m) {
      if (atual.data) { atual = { desc: [] }; blocos.push(atual); } // duas datas coladas: separa
      atual.data = m[1]; atual.valor = num(m[4]); atual.saldo = num(m[5]);
      atual.tipo = /^d/i.test(m[3]) || atual.valor < 0 ? 'D' : 'C';
      // o que sobra entre a data e o tipo: descrição e/ou nº do documento (último número solto)
      let meio = m[2].trim().replace(/\s+/g, ' ');
      const doc = meio.match(/(?:^|\s)(\d{3,})$/);
      if (doc) { atual.doc = doc[1]; meio = meio.slice(0, doc.index).trim(); }
      if (meio) atual.desc.push(meio);
    } else atual.desc.push(l.trim().replace(/\s+/g, ' '));
  }

  // Os dias vêm do mais recente para o mais antigo, mas dentro de cada dia os lançamentos já estão em ordem cronológica
  // (o saldo da linha anda para a frente). Então só os dias são invertidos: ordenação estável pela data.
  const chave = (d: string) => d.slice(6, 10) + d.slice(3, 5) + d.slice(0, 2);
  const validos = blocos.filter((b) => b.data && b.valor)
    .map((b, i) => ({ b, i })).sort((x, y) => chave(x.b.data!).localeCompare(chave(y.b.data!)) || x.i - y.i).map((x) => x.b);
  const lancamentos: Lanc[] = validos.map((b) => {
    const [historico = b.tipo === 'D' ? 'DÉBITO BRADESCO' : 'CRÉDITO BRADESCO', ...resto] = b.desc;
    return { data: b.data!, historico, complemento: resto.join(' ') || undefined, valor: Math.abs(b.valor!), tipo: b.tipo!, documento: b.doc };
  });

  // Saldo anterior = saldo depois do lançamento mais antigo menos o próprio lançamento; saldo final = "Saldo do dia" mais recente.
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const pri = validos[0]; const ult = validos[validos.length - 1];
  const saldoAnterior = pri?.saldo != null ? r2(pri.saldo - pri.valor!) : null;
  const diaFinal = [...saldosDia].sort((a, b) => chave(b.data).localeCompare(chave(a.data)))[0];
  const saldoFinal = diaFinal ? diaFinal.saldo : (ult?.saldo ?? null);

  return {
    banco: 'BRADESCO', agencia: ag?.[1] ?? '', conta: ag?.[2] ?? '', cnpj: (emp?.[2] ?? '').replace(/\D/g, ''),
    saldoAnterior, saldoFinal, lancamentos,
  };
}
