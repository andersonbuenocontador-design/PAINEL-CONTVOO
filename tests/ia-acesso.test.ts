import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { criarEmpresa } from '../src/lib/services/empresas';
import { criarUsuario } from '../src/lib/services/usuarios';
import * as X from '../src/lib/services/extratos';
import * as K from '../src/lib/services/conciliacao';
import { exigirIaDaEmpresa, definirIaEmpresas, iaAtivaDaEmpresa, listarIaEmpresas, usoPorEmpresa } from '../src/lib/services/ia-acesso';
import { sugerirComIA, usarClienteIA, usoIAdoMes, type ClienteIA } from '../src/lib/services/ia-conciliacao';
import { perguntarAssistente } from '../src/lib/services/assistente';
import type { Actor } from '../src/lib/errors';

type Pedido = Record<string, any>;
let chamadas: number;
const usoBase = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 };
const falso: ClienteIA = { beta: { messages: {
  parse: (async () => { chamadas++; return { model: 'claude-opus-5-5', stop_reason: 'end_turn', parsed_output: { itens: [] }, usage: usoBase }; }) as never,
  create: (async (_p: Pedido) => { chamadas++; return { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Oi!' }], usage: usoBase }; }) as never } } };
let admin: Actor, uA: Actor, uB: Actor, empA: string, empB: string, empC: string, contaA: string;
const mes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
const ativa = async (id: string) => (await query('SELECT ia_ativa FROM empresas WHERE id=$1', [id])).rows[0].ia_ativa as boolean;

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA;
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE assistente_uso, ia_uso, documentos_lidos, documentos_avulsos, participantes, dicionario_classificacao, conciliacoes, plano_contas, movimentacoes, importacoes, contas_bancarias, arquivos, exigencias, modelo_itens, modelos_documento, usuario_empresas, empresas, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  empA = await criarEmpresa(admin, { razaoSocial: 'Padaria Alfa Ltda', nomeFantasia: 'Alfa', cnpj: '11.222.333/0001-81' });
  empB = await criarEmpresa(admin, { razaoSocial: 'Oficina Beta Ltda', cnpj: '45.723.174/0001-10' });
  empC = await criarEmpresa(admin, { razaoSocial: 'Gama Serviços Ltda', cnpj: '11.444.777/0001-61' });
  uA = { id: await criarUsuario(admin, { nome: 'Cliente A', email: 'a@a.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empA] }), papel: 'cliente' };
  uB = { id: await criarUsuario(admin, { nome: 'Cliente B', email: 'b@b.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empB] }), papel: 'cliente' };
  contaA = await X.criarConta(admin, empA, { banco: 'Banrisul', conta: '123-4' });
  await K.garantirPlanoGenerico({ query } as never, empA);
  chamadas = 0; usarClienteIA(falso);
});
afterEach(() => usarClienteIA(null));
afterAll(() => getPool().end());

describe('Contvoo AI como módulo por empresa', () => {
  it('toda empresa nasce com o módulo desligado; sem o interruptor, a IA não roda e nada vai ao Claude (conciliação e assistente)', async () => {
    expect(await ativa(empA)).toBe(false); expect(await iaAtivaDaEmpresa(empA)).toBe(false);
    const id = await X.criarPrevia(uA, { empresaId: empA, contaId: contaA, competencia: '2026-10', nome: 'a.csv', dados: Buffer.from('Data;Histórico;Valor\n02/10/2026;ACERTO XPTO 8812;-230,00\n') });
    await X.confirmarImportacao(uA, id);
    await expect(sugerirComIA(uA, empA, '2026-10')).rejects.toMatchObject({ code: 'proibido', message: expect.stringMatching(/não está ativo para esta empresa/) });
    await expect(perguntarAssistente(uA, empA, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/não está ativo para esta empresa/);
    await expect(exigirIaDaEmpresa(empA)).rejects.toThrow(/Fale com o escritório/);
    expect(chamadas).toBe(0);
    // o interruptor de uma empresa não vale para as outras
    expect(await definirIaEmpresas(admin, [empA], true)).toBe(1);
    expect(await iaAtivaDaEmpresa(empA)).toBe(true); expect(await iaAtivaDaEmpresa(empB)).toBe(false);
    expect((await sugerirComIA(uA, empA, '2026-10')).analisadas).toBe(1);
    expect((await perguntarAssistente(uA, empA, [{ role: 'user', content: 'oi' }])).texto).toBe('Oi!');
    expect(chamadas).toBe(2);
    await expect(perguntarAssistente(uB, empB, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/não está ativo/);
    // desligar de novo trava de novo
    await definirIaEmpresas(admin, [empA], false);
    await expect(perguntarAssistente(uA, empA, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/não está ativo/);
  });

  it('sem a chave do Claude no Render, mesmo ativo na empresa a IA fica indisponível; CONTVOO_IA=desligada também', async () => {
    await definirIaEmpresas(admin, [empA], true); expect(await iaAtivaDaEmpresa(empA)).toBe(true);
    delete process.env.ANTHROPIC_API_KEY; expect(await iaAtivaDaEmpresa(empA)).toBe(false);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; process.env.CONTVOO_IA = 'desligada'; expect(await iaAtivaDaEmpresa(empA)).toBe(false);
    expect(await iaAtivaDaEmpresa('não-é-um-uuid')).toBe(false); expect(await iaAtivaDaEmpresa('00000000-0000-0000-0000-000000000000')).toBe(false);
  });

  it('só o escritório liga e desliga; em lote; fica na auditoria; repetir não muda nada; a data de ativação é guardada', async () => {
    await expect(definirIaEmpresas(uA, [empA], true)).rejects.toMatchObject({ code: 'proibido' });
    await expect(definirIaEmpresas(admin, [], true)).rejects.toThrow(/ao menos uma empresa/);
    await expect(definirIaEmpresas(admin, ['xyz'], true)).rejects.toThrow();
    expect(await definirIaEmpresas(admin, [empA, empB, empA], true)).toBe(2);
    expect(await definirIaEmpresas(admin, [empA, empB], true)).toBe(0); // já estavam ativas
    expect(await ativa(empC)).toBe(false);
    const em = (await query('SELECT ia_ativada_em FROM empresas WHERE id=$1', [empA])).rows[0].ia_ativada_em; expect(em).toBeTruthy();
    expect(await definirIaEmpresas(admin, [empB], false)).toBe(1);
    expect((await query('SELECT ia_ativada_em FROM empresas WHERE id=$1', [empB])).rows[0].ia_ativada_em).toBeTruthy(); // lembra quando foi ativada
    const aud = (await query(`SELECT acao, count(*)::int n FROM auditoria WHERE acao LIKE 'ia.%' GROUP BY acao ORDER BY acao`)).rows;
    expect(aud).toEqual([{ acao: 'ia.ativar', n: 2 }, { acao: 'ia.desativar', n: 1 }]);
  });

  it('lista com filtros, busca por nome e CNPJ, e o uso e o custo do mês de cada empresa (conciliação, documentos e assistente)', async () => {
    await definirIaEmpresas(admin, [empA, empB], true);
    await query(`INSERT INTO ia_uso(empresa_id,competencia,modelo,linhas,sugeridas,entrada,saida,cache_leitura,cache_escrita,origem) VALUES ($1,'2026-10','claude-opus-5-5',40,30,1000,200,5000,0,'conciliacao'), ($1,'2026-10','claude-opus-5-5',0,0,2000,400,0,0,'documento'), ($1,'2026-10','claude-opus-5-5',0,0,2000,400,0,0,'documento')`, [empA]);
    await query(`INSERT INTO assistente_uso(usuario_id,empresa_id,modelo,entrada,saida,cache_leitura) VALUES ($1,$2,'claude-opus-5-5',800,120,4000), ($1,$2,'claude-opus-5-5',800,120,4000)`, [uA.id, empA]);
    await query(`INSERT INTO ia_uso(empresa_id,competencia,modelo,linhas,sugeridas,entrada,saida) VALUES ($1,'2026-10','modelo-sem-preco',5,1,100,10)`, [empB]);
    const mesUso = (await query(`SELECT to_char(criado_em AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') m FROM ia_uso LIMIT 1`)).rows[0].m as string;
    const uso = await usoPorEmpresa(mesUso);
    const custoA = (1000 * 4 + 200 * 20 + 5000 * 0.2) / 1e6 + 2 * (2000 * 4 + 400 * 20) / 1e6 + 2 * (800 * 4 + 120 * 20 + 4000 * 0.2) / 1e6;
    expect(uso.get(empA)).toMatchObject({ linhas: 40, sugeridas: 30, documentos: 2, perguntas: 2 }); expect(uso.get(empA)!.custoUsd).toBeCloseTo(custoA, 8);
    expect(uso.get(empB)).toMatchObject({ linhas: 5, custoUsd: null }); // modelo sem preço cadastrado: custo desconhecido, não zero
    expect(uso.has(empC)).toBe(false);

    const todas = await listarIaEmpresas(admin, mesUso);
    expect(todas).toMatchObject({ totalEmpresas: 3, totalAtivas: 2, mostrando: 3, chaveLigada: true });
    expect(todas.empresas.map((e) => [e.nome, e.ativa])).toEqual([['Alfa', true], ['Oficina Beta Ltda', true], ['Gama Serviços Ltda', false]]); // ativas primeiro, depois por nome
    expect(todas.uso).toMatchObject({ linhas: 45, documentos: 2, perguntas: 2, custoUsd: null });
    expect((await listarIaEmpresas(admin, mesUso, { so: 'ativas' })).empresas.length).toBe(2);
    expect((await listarIaEmpresas(admin, mesUso, { so: 'usaram' })).empresas.map((e) => e.nome).sort()).toEqual(['Alfa', 'Oficina Beta Ltda']);
    expect((await listarIaEmpresas(admin, mesUso, { q: 'gama' })).empresas.map((e) => e.nome)).toEqual(['Gama Serviços Ltda']);
    expect((await listarIaEmpresas(admin, mesUso, { q: '45.723.174' })).empresas.map((e) => e.nome)).toEqual(['Oficina Beta Ltda']);
    expect((await listarIaEmpresas(admin, mesUso, { q: "x'; DROP TABLE empresas;--" })).empresas).toEqual([]);
    await expect(listarIaEmpresas(uA, mesUso)).rejects.toMatchObject({ code: 'proibido' });
    // empresa inativa não aparece
    await query(`UPDATE empresas SET situacao='inativa' WHERE id=$1`, [empC]);
    expect((await listarIaEmpresas(admin, mesUso)).totalEmpresas).toBe(2);
  });

  it('o resumo do mês do escritório soma conciliação, documentos e assistente, e diz quantas empresas têm o módulo', async () => {
    await definirIaEmpresas(admin, [empA], true);
    await query(`INSERT INTO ia_uso(empresa_id,competencia,modelo,linhas,sugeridas,entrada,saida) VALUES ($1,'2026-10','claude-opus-5-5',10,8,1000,200), ($1,'2026-10','claude-opus-5-5',0,0,1000,200)`, [empA]);
    await query(`UPDATE ia_uso SET origem='documento' WHERE linhas=0`);
    await query(`INSERT INTO assistente_uso(usuario_id,empresa_id,modelo,entrada,saida) VALUES ($1,$2,'claude-opus-5-5',500,100)`, [uA.id, empA]);
    const r = await usoIAdoMes(admin, mes);
    expect(r).toMatchObject({ ligada: true, linhas: 10, sugeridas: 8, documentos: 1, perguntas: 1, empresasAtivas: 1, empresasTotal: 3 });
    expect(r.custoUsd).toBeCloseTo(2 * (1000 * 4 + 200 * 20) / 1e6 + (500 * 4 + 100 * 20) / 1e6, 8);
    await expect(usoIAdoMes(uA, mes)).rejects.toMatchObject({ code: 'proibido' });
  });
});
