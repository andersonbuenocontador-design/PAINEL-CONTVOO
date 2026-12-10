import JSZip from 'jszip';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { criarEmpresa } from '../src/lib/services/empresas';
import { criarUsuario } from '../src/lib/services/usuarios';
import * as X from '../src/lib/services/extratos';
import * as K from '../src/lib/services/conciliacao';
import { enviarAvulsos, removerAvulso } from '../src/lib/services/documentos';
import { sugerirComIA, usarClienteIA, type ClienteIA } from '../src/lib/services/ia-conciliacao';
import { contarDocumentosPendentes, mascararComReferencia, notasCandidatas, type NotaLida } from '../src/lib/services/ia-documentos';
import type { Actor } from '../src/lib/errors';

const C = '2026-10';
const csv = (linhas: string[]) => Buffer.from('Data;Histórico;Valor\n' + linhas.join('\n') + '\n');
type Pedido = Record<string, any>;
let admin: Actor, ua: Actor, empA: string, contaA: string; let pedidos: Pedido[];
/** doc: responde a leitura de um documento; linhas: responde à classificação dos lançamentos */
let doc: (p: Pedido, texto: string) => any; let linhas: (p: Pedido, texto: string) => any;
const ehLeitura = (p: Pedido) => String(p.system?.[0]?.text ?? '').includes('Você lê documentos');
const corpo = (p: Pedido) => (typeof p.messages[0].content === 'string' ? p.messages[0].content : p.messages[0].content.map((b: any) => b.text ?? `[${b.type}]`).join('\n'));
const falso: ClienteIA = { beta: { messages: { create: (async () => { throw new Error('não usado'); }) as never, parse: (async (p: Pedido) => { pedidos.push(p); return ehLeitura(p) ? doc(p, corpo(p)) : linhas(p, corpo(p)); }) as never } } };
const usoPadrao = { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const leitura = (documentos: unknown[]) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', parsed_output: { documentos }, usage: usoPadrao });
const respostaLinhas = (itens: unknown[]) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', parsed_output: { itens }, usage: usoPadrao });
const nota = (o: Record<string, unknown> = {}) => ({ tipo: 'nota_fiscal', numero: '4521', emitente_nome: 'Auto Posto Ipiranga Ltda', emitente_ref: 1, destinatario_nome: 'Empresa A Ltda', destinatario_ref: 0, valor_total: 150, emissao: '2026-10-02', parcelas: [], resumo: 'Gasolina comum', certeza: 'alta', ...o });
/** itens para as linhas do pedido: cada um com o id e o primeiro "#id" de nota que aparece na linha (ou null) */
const itensPadrao = (texto: string, escolher: (idLinha: number, notas: number[]) => number | null = (_, n) => n[0] ?? null) =>
  texto.split('\n').slice(1).filter(Boolean).map((l) => ({ id: Number(l.split(' | ')[0]), codigo: null, certeza: 'media', motivo: 'ok', participante: null, nota: escolher(Number(l.split(' | ')[0]), [...l.matchAll(/#(\d+) /g)].map((m) => Number(m[1]))) }));
const xml = (n: string, v: string) => Buffer.from(`<?xml version="1.0"?><NFe><infNFe><ide><nNF>${n}</nNF></ide><emit><CNPJ>11444777000161</CNPJ><xNome>Auto Posto Ipiranga Ltda</xNome></emit><dest><CNPJ>11222333000181</CNPJ></dest><total><vNF>${v}</vNF></total></infNFe></NFe>`);
const enviar = (nome: string, dados: Buffer) => enviarAvulsos(ua, { empresaId: empA, competencia: C, arquivos: [{ nome, dados }] });
async function importar(ls: string[]) {
  const id = await X.criarPrevia(ua, { empresaId: empA, contaId: contaA, competencia: C, nome: 'a.csv', dados: csv(ls) }); await X.confirmarImportacao(ua, id);
  return K.listarConciliacao(ua, empA, C);
}
const lid = (ls: K.LinhaConciliacao[], t: string) => ls.find((l) => l.descricao_original.includes(t))!;

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA;
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE documentos_lidos, documentos_avulsos, ia_uso, participantes, dicionario_classificacao, conciliacoes, plano_contas, movimentacoes, importacoes, contas_bancarias, arquivos, exigencias, modelo_itens, modelos_documento, usuario_empresas, empresas, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  empA = await criarEmpresa(admin, { razaoSocial: 'Empresa A Ltda', cnpj: '11.222.333/0001-81' });
  ua = { id: await criarUsuario(admin, { nome: 'Cliente A', email: 'a@a.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empA] }), papel: 'cliente' };
  contaA = await X.criarConta(admin, empA, { banco: 'Banrisul', conta: '123-4' });
  await K.garantirPlanoGenerico({ query } as never, empA);
  await query('UPDATE empresas SET ia_ativa=true'); // modulo vendido por empresa: nos testes ja vem ativo
  pedidos = []; doc = () => leitura([nota()]); linhas = (_, t) => respostaLinhas(itensPadrao(t)); usarClienteIA(falso);
});
afterEach(() => { usarClienteIA(null); vi.restoreAllMocks(); });
afterAll(() => getPool().end());

describe('Contvoo AI lê os documentos enviados e usa na conciliação', () => {
  it('lê a nota (CPF/CNPJ trocados por marcadores), guarda os dados e coloca o número da nota e o fornecedor no lançamento que tem o mesmo valor', async () => {
    await enviar('nf4521.xml', xml('4521', '150.00'));
    const ls = await importar(['02/10/2026;ACERTO POSTO IPIRANGA 77;-150,00', '03/10/2026;ACERTO OUTRO 5;-40,00']);
    expect(await contarDocumentosPendentes(empA, C)).toBe(1);
    const r = await sugerirComIA(ua, empA, C);
    expect(r).toMatchObject({ documentos: 1, analisadas: 2, notas: 1, vinculados: 1, restantes: 0 });
    const leituraPedido = pedidos.find(ehLeitura)!; const texto = corpo(leituraPedido);
    expect(texto).not.toMatch(/11444777000161|11222333000181/); expect(texto).toContain('[DOC#1]'); expect(texto).toContain('[DOC#0]'); expect(texto).toContain('4521');
    const d = (await query(`SELECT * FROM documentos_lidos`)).rows[0];
    expect(d).toMatchObject({ status: 'ok', tipo: 'nota_fiscal', numero: '4521', emitente_nome: 'Auto Posto Ipiranga Ltda', emitente_doc: '11444777000161', destinatario_doc: '11222333000181', valor_centavos: '15000', resumo: 'Gasolina comum' });
    const pedidoLinhas = pedidos.find((p) => !ehLeitura(p))!; const textoLinhas = corpo(pedidoLinhas);
    expect(textoLinhas).toMatch(new RegExp(`${lid(ls, 'POSTO').id} \\|.*#${d.id} NF 4521 · de Auto Posto Ipiranga Ltda`)); // candidata só na linha de R$ 150
    expect(textoLinhas.split('\n').find((l: string) => l.startsWith(`${lid(ls, 'OUTRO').id} |`))!.endsWith(' | -')).toBe(true); // a outra não tem nota
    const dep = await K.listarConciliacao(ua, empA, C);
    expect(lid(dep, 'POSTO')).toMatchObject({ nota_fiscal: '4521', sem_nota: false, nota_ia: true, nota_origem: 'nf4521.xml', participante_nome: 'Auto Posto Ipiranga Ltda', participante_ia: true, revisado: false });
    expect(lid(dep, 'OUTRO')).toMatchObject({ nota_fiscal: null, nota_ia: false });
    const forn = (await query(`SELECT tipo, documento, criado_por_ia FROM participantes WHERE empresa_id=$1`, [empA])).rows[0];
    expect(forn).toMatchObject({ tipo: 'fornecedor', documento: '11444777000161', criado_por_ia: true }); // CNPJ veio da nota, não do Claude
    expect(await contarDocumentosPendentes(empA, C)).toBe(0);
    // uma segunda rodada não lê de novo
    pedidos = []; await sugerirComIA(ua, empA, C); expect(pedidos.length).toBe(0);
  });

  it('ZIP: cada arquivo aceito vira um documento; programas, Word e ZIP corrompido não; PDF escaneado vai como PDF', async () => {
    const zip = new JSZip();
    zip.file('a.xml', xml('1', '10.00')); zip.file('pasta/b.xml', xml('2', '20.00')); zip.file('scan.pdf', '%PDF-1.4\n%âãÏÓ\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF');
    zip.file('virus.exe', 'MZ....'); zip.file('contrato.docx', 'PK..'); zip.file('__MACOSX/._a.xml', 'lixo'); zip.file('.oculto.xml', 'x');
    await enviar('NOTAS 11-2026.zip', await zip.generateAsync({ type: 'nodebuffer' }));
    await importar(['02/10/2026;ACERTO X 1;-10,00']);
    doc = (p, t) => leitura([nota({ numero: t.includes('<nNF>1<') ? '1' : t.includes('<nNF>2<') ? '2' : '99', valor_total: 10 })]);
    const r = await sugerirComIA(ua, empA, C);
    expect(r.documentos).toBe(3);
    const rows = (await query(`SELECT entrada, status FROM documentos_lidos ORDER BY entrada`)).rows;
    expect(rows).toEqual([{ entrada: 'a.xml', status: 'ok' }, { entrada: 'pasta/b.xml', status: 'ok' }, { entrada: 'scan.pdf', status: 'ok' }]);
    const comPdf = pedidos.filter(ehLeitura).find((p) => p.messages[0].content.some?.((b: any) => b.type === 'document'));
    expect(comPdf?.messages[0].content[0]).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf' } });
    // ZIP corrompido: ignorado, sem derrubar nada
    await enviar('quebrado.zip', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('não é um zip de verdade')]));
    await sugerirComIA(ua, empA, C);
    expect((await query(`SELECT status, detalhe FROM documentos_lidos WHERE entrada='' `)).rows[0]).toMatchObject({ status: 'ignorado', detalhe: 'Não foi possível abrir o ZIP.' });
  });

  it('mais de 6 documentos: a tela chama de novo; os lançamentos só são analisados depois de ler todos os documentos', async () => {
    for (let i = 1; i <= 8; i++) await enviar(`nf${i}.xml`, xml(String(i), `${i}0.00`));
    await importar(['02/10/2026;ACERTO X 1;-10,00']);
    doc = (_, t) => leitura([nota({ numero: /<nNF>(\d+)</.exec(t)?.[1] ?? '0' })]);
    const r1 = await sugerirComIA(ua, empA, C);
    expect(r1).toMatchObject({ documentos: 6, analisadas: 0 }); expect(r1.restantes).toBe(2 + 1); // 2 documentos + 1 lançamento
    expect(pedidos.some((p) => !ehLeitura(p))).toBe(false);
    const r2 = await sugerirComIA(ua, empA, C);
    expect(r2).toMatchObject({ documentos: 2, analisadas: 1, restantes: 0 });
  });

  it('duas notas com o mesmo valor: o Claude escolhe; id que não é candidato da linha é descartado; nota sem número não vira nota', async () => {
    await enviar('a.xml', xml('100', '50.00')); await enviar('b.xml', xml('200', '50.00')); await enviar('c.xml', xml('300', '70.00'));
    const ls = await importar(['02/10/2026;ACERTO ALFA 1;-50,00', '03/10/2026;ACERTO BETA 2;-70,00', '04/10/2026;ACERTO GAMA 3;-80,00']);
    doc = (_, t) => { const n = /<nNF>(\d+)</.exec(t)![1]; return leitura([nota({ numero: n === '300' ? null : n, valor_total: n === '300' ? 70 : 50 })]); };
    const ids = (await query(`SELECT id, numero FROM documentos_lidos ORDER BY id`)).rows;
    linhas = (_, t) => { const idDe = (num: string) => Number((/(\d+)/.exec(String(ids.find((x) => x.numero === num)?.id ?? '')) ?? [0, 0])[1]);
      return respostaLinhas(itensPadrao(t, (idLinha, notas) => (idLinha === lid(ls, 'ALFA').id ? notas.at(-1)! /* a 2ª candidata */ : idLinha === lid(ls, 'GAMA').id ? 999999 /* inventado */ : notas[0] ?? null))); };
    await sugerirComIA(ua, empA, C);
    const dep = await K.listarConciliacao(ua, empA, C);
    expect(lid(dep, 'ALFA').nota_fiscal).toBe('200');   // escolheu entre as duas de R$ 50
    expect(lid(dep, 'BETA').nota_fiscal).toBeNull();     // a nota de R$ 70 foi lida sem número
    expect(lid(dep, 'GAMA').nota_fiscal).toBeNull();     // id inventado
    expect(corpo(pedidos.find((p) => !ehLeitura(p))!).match(/#\d+ NF/g)!.length).toBe(3); // 2 candidatas em ALFA + 1 em BETA (a de R$ 70 existe, sem número)
  });

  it('chegou nota depois: os lançamentos que ficaram sem nota são reanalisados; os com nota e a categoria já dada não mudam', async () => {
    const ls = await importar(['02/10/2026;ACERTO POSTO 1;-150,00', '03/10/2026;ACERTO OUTRO 2;-40,00']);
    await sugerirComIA(ua, empA, C); const antes = pedidos.length; expect(antes).toBe(1);        // 1ª rodada: sem documentos
    expect((await K.listarConciliacao(ua, empA, C)).every((l) => l.ia_ok)).toBe(true);
    await enviar('nf.xml', xml('4521', '150.00'));
    const r = await sugerirComIA(ua, empA, C);
    expect(r).toMatchObject({ documentos: 1, analisadas: 2, notas: 1 });                         // reanalisou
    const dep = await K.listarConciliacao(ua, empA, C);
    expect(lid(dep, 'POSTO')).toMatchObject({ nota_fiscal: '4521', nota_ia: true }); expect(lid(dep, 'OUTRO').nota_fiscal).toBeNull();
    pedidos = []; await sugerirComIA(ua, empA, C); expect(pedidos.length).toBe(0);               // e não fica reanalisando
    expect(ls.length).toBe(2);
  });

  it('erro de leitura: tenta 3 vezes e marca "erro" sem travar a conciliação; as linhas continuam sendo analisadas', async () => {
    await enviar('ruim.xml', xml('1', '10.00')); await importar(['02/10/2026;ACERTO X 1;-10,00']);
    doc = () => { throw new Error('rede caiu'); }; vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await sugerirComIA(ua, empA, C)).analisadas).toBe(1); // 1ª: a leitura falha, mas o lançamento é analisado
    expect((await query(`SELECT status, tentativas FROM documentos_lidos`)).rows[0]).toMatchObject({ status: 'pendente', tentativas: 1 });
    for (const i of [2, 3]) { // depois só sobra o documento: mostra o motivo; na 3ª vez ele vira "erro" e deixa de ser tentado
      await expect(sugerirComIA(ua, empA, C)).rejects.toThrow(/Não foi possível pedir/);
      expect((await query(`SELECT status, tentativas FROM documentos_lidos`)).rows[0]).toMatchObject({ status: i < 3 ? 'pendente' : 'erro', tentativas: i });
    }
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 0, documentos: 0, restantes: 0 });
    expect(await contarDocumentosPendentes(empA, C)).toBe(0);
    expect((await query(`SELECT detalhe FROM documentos_lidos`)).rows[0].detalhe).toMatch(/Não foi possível pedir/);
  });

  it('remover o arquivo apaga a leitura e tira a marca de sugestão (o número da nota continua no lançamento)', async () => {
    const [idAvulso] = await enviar('nf.xml', xml('4521', '150.00')); await importar(['02/10/2026;ACERTO POSTO 1;-150,00']);
    await sugerirComIA(ua, empA, C);
    expect(lid(await K.listarConciliacao(ua, empA, C), 'POSTO')).toMatchObject({ nota_fiscal: '4521', nota_ia: true });
    await removerAvulso(ua, idAvulso);
    expect((await query('SELECT count(*)::int n FROM documentos_lidos')).rows[0].n).toBe(0);
    expect(lid(await K.listarConciliacao(ua, empA, C), 'POSTO')).toMatchObject({ nota_fiscal: '4521', nota_ia: false, nota_origem: null });
  });

  it('o cliente troca ou tira só a nota sugerida, sem confirmar a categoria; editar na mão também tira a marca', async () => {
    await enviar('nf.xml', xml('4521', '150.00')); const ls = await importar(['02/10/2026;ACERTO POSTO 1;-150,00']);
    await sugerirComIA(ua, empA, C); const id = lid(ls, 'POSTO').id;
    await K.definirNota(ua, id, '9999');
    expect(lid(await K.listarConciliacao(ua, empA, C), 'POSTO')).toMatchObject({ nota_fiscal: '9999', nota_ia: false, revisado: false });
    await K.definirNota(ua, id, null);
    expect(lid(await K.listarConciliacao(ua, empA, C), 'POSTO')).toMatchObject({ nota_fiscal: null, sem_nota: false, nota_ia: false, revisado: false });
    await expect(K.definirNota(ua, id, 'x'.repeat(61))).rejects.toThrow();
  });

  it('marcadores e candidatas: CPF/CNPJ viram [DOC#n] (o mesmo documento, o mesmo número); candidata = mesmo valor, no máximo 3, mais próximas da data', () => {
    const m = mascararComReferencia('Emitente 11.444.777/0001-61 para 11222333000181 e 123.456.789-09, de novo 11444777000161 e eu@x.com; 12345678901234 inválido', '11.222.333/0001-81');
    expect(m.texto).toBe('Emitente [DOC#1] para [DOC#0] e [DOC#2], de novo [DOC#1] e [E-MAIL]; 12345678901234 inválido'); expect(m.docs).toEqual(['11444777000161', '12345678909']);
    const n = (id: number, valor: number, emissao: string | null, parcelas: number[] = []): NotaLida => ({ id, numero: String(id), tipo: 'nota_fiscal', emitenteNome: 'X', emitenteDoc: null, destinatarioNome: null, destinatarioDoc: null, valor, emissao, parcelas, resumo: null });
    const notas = [n(1, 5000, '2026-10-20'), n(2, 5000, '2026-10-03'), n(3, 9000, '2026-10-03', [5000, 4000]), n(4, 5000, null), n(5, 5000, '2026-09-01'), n(6, 7000, '2026-10-03')];
    expect(notasCandidatas(-5000, '2026-10-02', notas).map((x) => x.id)).toEqual([2, 3, 1]);   // valor total ou parcela; a mais próxima primeiro; no máximo 3
    expect(notasCandidatas(5000, '2026-10-02', [n(9, 4999, '2026-10-02')])).toEqual([]);
  });
});
