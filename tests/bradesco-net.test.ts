import { describe, expect, it } from 'vitest';
import { ehBradescoNet, lerBradescoNet } from '../src/lib/pdf/bradesco-net';

// Linhas como o pdf.js entrega o extrato Bradesco Net Empresa (dados fictícios): descrição acima e abaixo da linha da data,
// dias do mais recente para o mais antigo, "Saldo do dia" fechando cada dia.
const L: [number, string][] = [
  [745, 'Extrato'], [709, 'Período: 01/11/2026 a 30/11/2026'],
  [655, 'Empresa | CNPJ: EMPRESA FICTICIA LTDA | 11.222.333/0001-81'], [638, 'Agência | Conta: 1234 | 56789-0'],
  [589, 'Lançamentos'],
  [568, 'Data         Descrição                     Documento    Tipo       Valor   Saldo (R$)'],
  [539, '30/11/2026  OPERACOES VENCIDAS                 3100341   Débito   -1.000,00   -1.000,00'],
  [524, 'TARIFA BANCARIA'], [519, '30/11/2026                              10426   Débito     -159,90    -1.159,90'], [513, 'CESTA PJ FACIL 1'],
  [498, '30/11/2026   Saldo do dia                              -1.159,90'],
  [483, 'PIX RECEBIDO'], [478, '25/11/2026                             1527034  Crédito     5.960,14     5.960,14'], [473, 'REM: FULANO DE TAL 25/11'],
  [458, 'BX.ANT.FINANC/EMP'], [453, '25/11/2026                             6347976   Débito    -5.960,14        0,00'], [448, 'CONTRATO 006347976 PARC 017/021'],
  [433, '25/11/2026    Saldo do dia                              0,00'],
  [400, 'Extrato para simples conferência, sujeito a alterações.'], [380, 'Telefones de contato      SAC - Alô Bradesco'],
];
const linhas = Object.assign(L.map((x) => x[1]), { ys: L.map((x) => x[0]) });

describe('leitor Bradesco Net Empresa (PDF)', () => {
  it('reconhece o layout', () => expect(ehBradescoNet(linhas)).toBe(true));
  it('junta a descrição de cima e de baixo, põe os dias em ordem e fecha o saldo', () => {
    const e = lerBradescoNet(linhas);
    expect(e).toMatchObject({ banco: 'BRADESCO', agencia: '1234', conta: '56789-0', cnpj: '11222333000181', saldoAnterior: 0, saldoFinal: -1159.9 });
    expect(e.lancamentos.map((l) => [l.data, l.tipo, l.valor, l.historico, l.complemento ?? '', l.documento])).toEqual([
      ['25/11/2026', 'C', 5960.14, 'PIX RECEBIDO', 'REM: FULANO DE TAL 25/11', '1527034'],
      ['25/11/2026', 'D', 5960.14, 'BX.ANT.FINANC/EMP', 'CONTRATO 006347976 PARC 017/021', '6347976'],
      ['30/11/2026', 'D', 1000, 'OPERACOES VENCIDAS', '', '3100341'],
      ['30/11/2026', 'D', 159.9, 'TARIFA BANCARIA', 'CESTA PJ FACIL 1', '10426'],
    ]);
  });
});
