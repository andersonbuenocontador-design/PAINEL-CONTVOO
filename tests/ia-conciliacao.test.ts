import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { criarEmpresa } from '../src/lib/services/empresas';
import { criarUsuario } from '../src/lib/services/usuarios';
import * as X from '../src/lib/services/extratos';
import * as K from '../src/lib/services/conciliacao';
import { acharCadastro, documentoDaDescricao, iaLigada, mascararDocumentos, nomeDeParticipante, pendentesIA, sugerirComIA, usarClienteIA, usoIAdoMes, type ClienteIA } from '../src/lib/services/ia-conciliacao';
import { PLANO_GENERICO } from '../src/lib/plano-generico';
import type { Actor } from '../src/lib/errors';

const cod = (ref: string) => PLANO_GENERICO.find((c) => c.referencia === ref)!.codigo;
const C = '2026-10';
const csv = (linhas: string[]) => Buffer.from('Data;Histórico;Valor\n' + linhas.join('\n') + '\n');
let admin: Actor, ua: Actor, empA: string, contaA: string;
type Pedido = Record<string, any>;
let pedidos: Pedido[]; let responder: (p: Pedido) => any;

/** Cliente falso: guarda o pedido e devolve o que o teste mandar (no formato que o SDK entrega: parsed_output + usage). */
const falso: ClienteIA = { beta: { messages: { parse: (async (p: Pedido) => { pedidos.push(p); return responder(p); }) as never, create: (async () => { throw new Error('não usado'); }) as never } } };
const msg = (itens: unknown, extra: Partial<{ stop_reason: string; parsed: boolean }> = {}) => ({
  model: 'claude-opus-5-5', stop_reason: extra.stop_reason ?? 'end_turn', parsed_output: extra.parsed === false ? null : { itens },
  usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 },
});
/** ids dos lançamentos que estão no pedido (a 1ª coluna de cada linha) */
const idsDoPedido = (p: Pedido) => String(p.messages[0].content).split('\n').slice(1).map((l) => Number(l.split(' | ')[0]));
const textoDoPedido = (p: Pedido) => `${p.system.map((b: { text: string }) => b.text).join('\n')}\n${p.messages[0].content}`;

async function importar(linhas: string[]) {
  const id = await X.criarPrevia(ua, { empresaId: empA, contaId: contaA, competencia: C, nome: 'a.csv', dados: csv(linhas) });
  await X.confirmarImportacao(ua, id);
  return K.listarConciliacao(ua, empA, C);
}
const sem = async () => (await K.listarConciliacao(ua, empA, C)).filter((l) => l.conta_codigo == null);

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA; delete process.env.CONTVOO_IA_MODELO; delete process.env.CONTVOO_IA_ESFORCO;
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE ia_uso, dicionario_classificacao, conciliacoes, plano_contas, movimentacoes, importacoes, contas_bancarias, arquivos, exigencias, modelo_itens, modelos_documento, usuario_empresas, empresas, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  empA = await criarEmpresa(admin, { razaoSocial: 'Empresa A Ltda', cnpj: '11.222.333/0001-81' });
  ua = { id: await criarUsuario(admin, { nome: 'Cliente A', email: 'a@a.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empA] }), papel: 'cliente' };
  contaA = await X.criarConta(admin, empA, { banco: 'Banrisul', conta: '123-4' });
  await K.garantirPlanoGenerico({ query } as never, empA);
  await query('UPDATE empresas SET ia_ativa=true'); // modulo vendido por empresa: nos testes ja vem ativo
  pedidos = []; responder = () => msg([]); usarClienteIA(falso);
});
afterEach(() => { usarClienteIA(null); vi.restoreAllMocks(); });
afterAll(() => getPool().end());

describe('Contvoo AI com o Claude', () => {
  it('vai para o Claude o que não veio do histórico do cliente; categoria só é trocada quando as regras não acharam ou acharam com pouca certeza; a sugestão vira "média", nunca "alta"', async () => {
    const ls = await importar(['01/10/2026;PIX RECEBIDO - MARIA SILVA;1500,00', '02/10/2026;ACERTO XPTO 8812;-230,00', '03/10/2026;TARIFA MANUTENCAO CONTA;-29,90', '04/10/2026;ACERTO LEMBRADO 31;-60,00']);
    const por = (t: string) => ls.find((l) => l.descricao_original.includes(t))!;
    expect(por('MARIA')).toMatchObject({ conta_codigo: cod('REC003'), confianca: 'B', origem: 'regra' }); // regra com pouca certeza
    expect(por('TARIFA')).toMatchObject({ confianca: 'A', origem: 'regra' });                              // regra com certeza alta
    await query(`UPDATE movimentacoes SET conta_codigo=$2, confianca='A', origem='historico' WHERE id=$1`, [por('LEMBRADO').id, cod('DES003')]); // veio do histórico do cliente
    responder = (p) => msg(idsDoPedido(p).map((id) => ({ id, codigo: id === por('MARIA').id ? cod('REC002') : id === por('XPTO').id ? cod('CMP003') : cod('CMP003'), certeza: 'alta', motivo: 'Pista na descrição.', participante: null })));
    const r = await sugerirComIA(ua, empA, C);
    expect(r).toMatchObject({ analisadas: 3, sugeridas: 2, vinculados: 0, restantes: 0 });
    expect(new Set(idsDoPedido(pedidos[0]))).toEqual(new Set([por('MARIA').id, por('XPTO').id, por('TARIFA').id])); // o do histórico NÃO foi enviado
    expect(String(pedidos[0].messages[0].content)).toContain('Recebimento de clientes (baixa)'); // o Claude vê a sugestão atual das regras
    const dep = await K.listarConciliacao(ua, empA, C); const d = (t: string) => dep.find((l) => l.descricao_original.includes(t))!;
    expect(d('MARIA')).toMatchObject({ conta_codigo: cod('REC002'), origem: 'ia', confianca: 'M', revisado: false, ia_ok: true, motivo: 'IA: Pista na descrição.' });
    expect(d('XPTO')).toMatchObject({ conta_codigo: cod('CMP003'), origem: 'ia', confianca: 'M' });
    expect(d('TARIFA')).toMatchObject({ conta_codigo: por('TARIFA').conta_codigo, origem: 'regra', confianca: 'A', ia_ok: true }); // a regra "alta" não foi trocada
    expect(d('LEMBRADO')).toMatchObject({ conta_codigo: cod('DES003'), origem: 'historico', ia_ok: false });
    expect(await pendentesIA(empA, C)).toBe(0);
  });

  it('descarta código inventado, categoria que não serve para o sentido, "Não sei identificar" e item que não pediu; "baixa" vira confiança baixa', async () => {
    const ls = await importar(['02/10/2026;ACERTO XPTO 8812;-230,00', '03/10/2026;ACERTO ZETA 5;400,00', '04/10/2026;PAGTO LOJA ABC 7;-80,00', '05/10/2026;PAGTO LOJA DEF 8;-90,00']);
    const f = (await sem()).sort((a, b) => a.id - b.id); expect(f.length).toBe(4);
    const [saida1, entrada, saida2, saida3] = [f.find((l) => l.descricao_original.includes('XPTO'))!, f.find((l) => l.descricao_original.includes('ZETA'))!, f.find((l) => l.descricao_original.includes('ABC'))!, f.find((l) => l.descricao_original.includes('DEF'))!];
    responder = () => msg([
      { id: saida1.id, codigo: 999999, certeza: 'alta', motivo: 'código que não existe' },
      { id: entrada.id, codigo: cod('CMP003'), certeza: 'alta', motivo: 'despesa numa entrada' },       // categoria de saída numa entrada
      { id: saida2.id, codigo: K.CODIGO_NAO_SEI, certeza: 'alta', motivo: 'não sei' },
      { id: 424242, codigo: cod('CMP003'), certeza: 'alta', motivo: 'lançamento que não foi pedido' },
      { id: saida3.id, codigo: cod('CMP003'), certeza: 'baixa', motivo: 'palpite' },
    ]);
    const r = await sugerirComIA(ua, empA, C);
    expect(r.sugeridas).toBe(1);
    const dep = await K.listarConciliacao(ua, empA, C);
    expect(dep.find((l) => l.id === saida3.id)).toMatchObject({ conta_codigo: cod('CMP003'), confianca: 'B', origem: 'ia' });
    for (const l of [saida1, entrada, saida2]) expect(dep.find((x) => x.id === l.id)!.conta_codigo).toBeNull();
  });

  it('CPF, CNPJ e e-mail saem trocados por marcadores; o CNPJ da própria empresa é identificado; o plano e as instruções vão no pedido com cache', async () => {
    await importar(['02/10/2026;PIX ENVIADO JOAO 123.456.789-09 joao@x.com.br;-50,00', '03/10/2026;TED 45.723.174/0001-10 FORNECEDOR;-70,00', '04/10/2026;TRANSF 11.222.333/0001-81 PROPRIA;-10,00']);
    await sugerirComIA(ua, empA, C);
    const t = textoDoPedido(pedidos[0]);
    expect(t).not.toMatch(/123\.456\.789-09|joao@x\.com\.br|45\.723\.174\/0001-10|11\.222\.333\/0001-81/);
    expect(t).toContain('[CPF]'); expect(t).toContain('[E-MAIL]'); expect(t).toContain('[CNPJ]'); expect(t).toContain('[CNPJ DA PRÓPRIA EMPRESA]');
    expect(t).toContain('Plano de categorias'); expect(t).toContain('Venda de produtos'); expect(t).not.toContain('Não sei identificar |'); // a opção "não sei" não é oferecida
    expect(pedidos[0].system.at(-1).cache_control).toEqual({ type: 'ephemeral' });
    expect(mascararDocumentos('CPF ***.456.789-** e 12345678909', null)).toBe('CPF [CPF] e [CPF]');
  });

  it('pedido ao Claude: modelo, fallback de recusa, pensamento adaptativo, saída estruturada e esforço', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    await sugerirComIA(ua, empA, C);
    expect(pedidos[0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 16000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', thinking: { type: 'adaptive' } });
    expect(pedidos[0].output_config).toMatchObject({ effort: 'medium' }); expect(pedidos[0].output_config.format.type).toBe('json_schema');
    expect(pedidos[0]).not.toHaveProperty('temperature'); expect(pedidos[0]).not.toHaveProperty('tool_choice');
    process.env.CONTVOO_IA_ESFORCO = 'high'; process.env.CONTVOO_IA_MODELO = 'claude-sonnet-5-5';
    await query('UPDATE movimentacoes SET ia_ok=false, ia_em=NULL WHERE conta_codigo IS NULL'); pedidos = [];
    await sugerirComIA(ua, empA, C);
    expect(pedidos[0]).toMatchObject({ model: 'claude-sonnet-5-5' }); expect(pedidos[0].output_config.effort).toBe('high');
  });

  it('lotes de 50, 3 de cada vez (150 por rodada): a tela chama de novo até acabar, sem repetir lançamento', async () => {
    const linhas = Array.from({ length: 180 }, (_, i) => `${String((i % 28) + 1).padStart(2, '0')}/10/2026;PAGTO FORNECEDOR ZZ${i} NF${1000 + i};-${10 + i},00`);
    await importar(linhas); const total = (await sem()).length; expect(total).toBe(180);
    const r1 = await sugerirComIA(ua, empA, C);
    expect(r1).toMatchObject({ analisadas: 150, restantes: 30 }); expect(pedidos.map((p) => idsDoPedido(p).length).sort()).toEqual([50, 50, 50]);
    const r2 = await sugerirComIA(ua, empA, C);
    expect(r2).toMatchObject({ analisadas: 30, restantes: 0 }); expect(pedidos.length).toBe(4);
    const todos = pedidos.flatMap(idsDoPedido); expect(new Set(todos).size).toBe(180); // cada lançamento foi uma vez só
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 0, sugeridas: 0, restantes: 0 }); expect(pedidos.length).toBe(4);
  });

  it('o que o cliente já respondeu não é sobrescrito; uma regra nova não apaga a sugestão da IA', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00', '03/10/2026;ACERTO ABC 17;-40,00']);
    const [a, b] = (await sem()).sort((x, y) => x.id - y.id);
    responder = (p) => msg(idsDoPedido(p).map((id) => ({ id, codigo: cod('CMP003'), certeza: 'media', motivo: 'material' })));
    // enquanto o Claude pensa, o cliente classifica o lançamento "a" na mão
    const original = falso.beta.messages.parse;
    falso.beta.messages.parse = (async (p: Pedido) => { await K.classificarEmLote(ua, [a.id], cod('DES003')); return (original as any)(p); }) as never;
    try { await sugerirComIA(ua, empA, C); } finally { falso.beta.messages.parse = original; }
    const dep = await K.listarConciliacao(ua, empA, C);
    expect(dep.find((l) => l.id === a.id)).toMatchObject({ conta_codigo: cod('DES003'), origem: 'manual', revisado: true });
    expect(dep.find((l) => l.id === b.id)).toMatchObject({ conta_codigo: cod('CMP003'), origem: 'ia' });
    // reclassificar as não revisadas (motor de regras) não apaga a sugestão da IA quando a regra não acha nada
    await K.reclassificarNaoRevisadas(admin, empA);
    expect((await K.listarConciliacao(ua, empA, C)).find((l) => l.id === b.id)).toMatchObject({ conta_codigo: cod('CMP003'), origem: 'ia' });
  });

  it('falha do Claude: devolve a reserva (pode tentar de novo), mostra mensagem clara e não marca como analisado', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    responder = () => { throw new Error('rede caiu'); };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(sugerirComIA(ua, empA, C)).rejects.toThrow(/Não foi possível pedir as sugestões ao Claude/);
    expect((await query('SELECT count(*)::int n FROM movimentacoes WHERE ia_ok OR ia_em IS NOT NULL')).rows[0].n).toBe(0);
    responder = () => msg([], { parsed: false });
    await expect(sugerirComIA(ua, empA, C)).rejects.toThrow(/não terminou a resposta/);
    const idLivre = (await sem())[0].id;
    responder = () => msg([{ id: idLivre, codigo: cod('CMP003'), certeza: 'media', motivo: 'ok' }]);
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 1, sugeridas: 1 });
  });

  it('recusa do Claude (refusal): nada é sugerido, mas o lançamento não fica preso', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    responder = () => msg([{ id: 1, codigo: 1, certeza: 'alta', motivo: 'x' }], { stop_reason: 'refusal' });
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 1, sugeridas: 0, restantes: 0 });
    expect((await sem())[0].conta_codigo).toBeNull();
  });

  it('reserva antiga sem resposta (servidor caiu) é refeita; reserva recente não é mandada duas vezes', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    await query(`UPDATE movimentacoes SET ia_em=now() WHERE conta_codigo IS NULL`);
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 0, restantes: 1 }); expect(pedidos.length).toBe(0);
    await query(`UPDATE movimentacoes SET ia_em=now() - interval '11 minutes' WHERE conta_codigo IS NULL`);
    expect(await sugerirComIA(ua, empA, C)).toMatchObject({ analisadas: 1 }); expect(pedidos.length).toBe(1);
  });

  it('acesso: cliente só da própria empresa e só enquanto a competência está com ele; sem chave ou desligada, avisa', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    const empB = await criarEmpresa(admin, { razaoSocial: 'Empresa B Ltda', cnpj: '45.723.174/0001-10' });
    await expect(sugerirComIA(ua, empB, C)).rejects.toMatchObject({ code: 'nao_encontrado' });
    await K.enviarParaConferencia(admin, empA, C).catch(() => {}); // o escritório pode enviar mesmo com pendências? (ignorado se bloquear)
    await query(`INSERT INTO conciliacoes(empresa_id,competencia,status) VALUES ($1,$2,'enviada') ON CONFLICT (empresa_id,competencia) DO UPDATE SET status='enviada'`, [empA, C]);
    await expect(sugerirComIA(ua, empA, C)).rejects.toThrow(/aguardando conferência/);
    expect(pedidos.length).toBe(0);
    await query(`UPDATE conciliacoes SET status='revisao' WHERE empresa_id=$1`, [empA]);
    delete process.env.ANTHROPIC_API_KEY; expect(iaLigada()).toBe(false);
    await expect(sugerirComIA(ua, empA, C)).rejects.toThrow(/não está ligado/);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; process.env.CONTVOO_IA = 'desligada'; expect(iaLigada()).toBe(false);
  });

  it('uso e custo: cada lote grava os tokens; o escritório vê o total do mês (só admin)', async () => {
    await importar(['02/10/2026;ACERTO XPTO 8812;-230,00']);
    await sugerirComIA(ua, empA, C);
    const mes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    const u = await usoIAdoMes(admin, mes);
    expect(u).toMatchObject({ ligada: true, modelo: 'claude-opus-5-5', linhas: 1 });
    expect(u.custoUsd).toBeCloseTo((1000 * 4 + 200 * 20 + 5000 * 0.2) / 1e6, 8);
    const gravado = (await query('SELECT * FROM ia_uso')).rows[0]; expect(Object.keys(gravado).join()).not.toMatch(/descricao|texto/); // sem o texto dos lançamentos
    await expect(usoIAdoMes(ua, mes)).rejects.toMatchObject({ code: 'proibido' });
    expect((await query(`SELECT count(*)::int n FROM auditoria WHERE acao='conciliacao.ia_sugerir'`)).rows[0].n).toBe(1);
  });

  it('cliente/fornecedor: acha o cadastro (por nome ou documento) ou cria; o CPF/CNPJ sai do extrato aqui e não vai ao Claude; transferência, nome da própria empresa e nomes genéricos não geram cadastro', async () => {
    const posto = await K.criarParticipante(ua, empA, { tipo: 'fornecedor', nome: 'Auto Posto Ipiranga Ltda' });
    const antigo = await K.criarParticipante(ua, empA, { tipo: 'fornecedor', nome: 'Distribuidora Antiga', documento: '11.444.777/0001-61' });
    const ls = await importar([
      '02/10/2026;ACERTO POSTO IPIRANGA CENTRO 77;-150,00',
      '03/10/2026;ACERTO XYZ 11.444.777/0001-61 55;-300,00',
      '04/10/2026;ACERTO MARIA 123.456.789-09 9;400,00',
      '05/10/2026;ACERTO ENTRE CONTAS 11.222.333/0001-81 3;-100,00',
      '06/10/2026;ACERTO MINHA EMPRESA 12;-20,00',
      '07/10/2026;ACERTO PIX 14;-30,00',
      '08/10/2026;ACERTO MECANICA DO ZE 88;-45,00',
    ]);
    const por = (t: string) => ls.find((l) => l.descricao_original.includes(t))!;
    const item = (t: string, codigo: number | null, participante: string | null) => ({ id: por(t).id, codigo, certeza: 'media', motivo: 'ok', participante });
    responder = () => msg([
      item('POSTO', cod('TRA001'), 'Posto Ipiranga'),          // já existe "Auto Posto Ipiranga Ltda" → usa o cadastro
      item('XYZ', cod('CMP003'), 'Nome qualquer da IA'),        // o documento acha o cadastro "Distribuidora Antiga"
      item('MARIA', cod('REC003'), 'Maria Souza'),              // entrada → cliente, com o CPF da descrição
      item('ENTRE CONTAS', cod('SOC006'), 'Empresa Teste'),     // transferência entre contas próprias → sem cadastro
      item('MINHA EMPRESA', cod('CMP003'), 'Empresa A Ltda'),   // nome da própria empresa → sem cadastro
      item('PIX 14', cod('CMP003'), 'PIX'),                     // nome genérico → sem cadastro
      item('MECANICA', cod('CMP003'), 'Mecânica do Zé'),        // novo → cria fornecedor
    ]);
    const r = await sugerirComIA(ua, empA, C);
    expect(r).toMatchObject({ analisadas: 7, vinculados: 4 });
    const pedido = textoDoPedido(pedidos[0]); expect(pedido).not.toMatch(/11\.444\.777\/0001-61|123\.456\.789-09|11444777000161|12345678909/); // documentos não saíram do painel
    const dep = await K.listarConciliacao(ua, empA, C); const d = (t: string) => dep.find((l) => l.descricao_original.includes(t))!;
    expect(d('POSTO')).toMatchObject({ participante_id: posto.id, participante_ia: true, conta_codigo: cod('TRA001') });
    expect(d('XYZ')).toMatchObject({ participante_id: antigo.id, participante_ia: true });
    expect(d('MARIA').participante_nome).toBe('Maria Souza');
    expect(d('MECANICA').participante_nome).toBe('Mecânica do Zé');
    for (const t of ['ENTRE CONTAS', 'MINHA EMPRESA', 'PIX 14']) expect(d(t)).toMatchObject({ participante_id: null, participante_ia: false });
    const todos = (await query(`SELECT tipo, nome, documento, criado_por, criado_por_ia FROM participantes WHERE empresa_id=$1 ORDER BY nome`, [empA])).rows;
    expect(todos.map((x) => [x.tipo, x.nome, x.documento, x.criado_por_ia])).toEqual([
      ['fornecedor', 'Auto Posto Ipiranga Ltda', null, false], ['fornecedor', 'Distribuidora Antiga', '11444777000161', false],
      ['cliente', 'Maria Souza', '12345678909', true], ['fornecedor', 'Mecânica do Zé', null, true]]);
    expect(todos.find((x) => x.nome === 'Maria Souza')!.criado_por).toBe(ua.id);
    expect((await query(`SELECT count(*)::int n FROM auditoria WHERE acao='participante.criar' AND detalhes->>'ia'='true'`)).rows[0].n).toBe(2);
    // o cliente decide: ao trocar na mão a marca da IA some; ao confirmar, o mês seguinte já lembra o fornecedor
    await K.definirParticipante(ua, [d('MECANICA').id], posto.id);
    expect((await K.listarConciliacao(ua, empA, C)).find((l) => l.id === d('MECANICA').id)).toMatchObject({ participante_id: posto.id, participante_ia: false });
    await K.confirmarLinhas(ua, [d('MARIA').id]);
    const dic = (await query(`SELECT participante_id FROM dicionario_classificacao WHERE empresa_id=$1 AND chave=$2`, [empA, d('MARIA').chave])).rows[0];
    expect(dic.participante_id).toBe(d('MARIA').participante_id);
  });

  it('cliente/fornecedor: não cria cadastro quando o cliente já respondeu o lançamento enquanto o Claude pensava, nem de nome inválido', async () => {
    const ls = await importar(['02/10/2026;ACERTO ALFA 1;-50,00', '03/10/2026;ACERTO BETA 2;-60,00', '04/10/2026;ACERTO GAMA 3;-70,00']);
    const por = (t: string) => ls.find((l) => l.descricao_original.includes(t))!;
    responder = () => msg([
      { id: por('ALFA').id, codigo: cod('CMP003'), certeza: 'media', motivo: 'ok', participante: 'Fornecedor Alfa' },
      { id: por('BETA').id, codigo: null, certeza: 'baixa', motivo: 'x', participante: 'Fulano [CPF]' },       // marcador no nome
      { id: por('GAMA').id, codigo: null, certeza: 'baixa', motivo: 'x', participante: 'A'.repeat(130) },       // longo demais
    ]);
    const original = falso.beta.messages.parse;
    falso.beta.messages.parse = (async (p: Pedido) => { await K.classificarEmLote(ua, [por('ALFA').id], cod('DES003')); return (original as any)(p); }) as never;
    try { await sugerirComIA(ua, empA, C); } finally { falso.beta.messages.parse = original; }
    expect((await query('SELECT count(*)::int n FROM participantes WHERE empresa_id=$1', [empA])).rows[0].n).toBe(0);
    expect((await K.listarConciliacao(ua, empA, C)).every((l) => l.participante_id == null)).toBe(true);
  });

  it('documento e nome: leitura do CPF/CNPJ da descrição e limpeza do nome', () => {
    expect(documentoDaDescricao('PIX 12.345.678/0001-96 X', '11.222.333/0001-81')).toBeNull();           // dígitos verificadores errados
    expect(documentoDaDescricao('TED 11.444.777/0001-61 LOJA', '11.222.333/0001-81')).toBe('11444777000161');
    expect(documentoDaDescricao('TED 11.222.333/0001-81 PROPRIA', '11.222.333/0001-81')).toBeNull();     // o da própria empresa não conta
    expect(documentoDaDescricao('PIX JOAO CPF 12345678909', null)).toBe('12345678909');
    expect(documentoDaDescricao('BOLETO 12345678909 NSU', null)).toBeNull();                              // 11 números soltos não são CPF
    expect(documentoDaDescricao('PIX JOAO 123.456.789-00', null)).toBeNull();
    expect(nomeDeParticipante('  Posto Ipiranga - ')).toBe('Posto Ipiranga');
    for (const ruim of [null, '', 'A', 'PIX', 'Transferência', 'Fulano [CPF]', 'Loja 123456789']) expect(nomeDeParticipante(ruim)).toBeNull();
    const lista = [{ id: '1', tipo: 'fornecedor' as const, nome: 'Auto Posto Ipiranga Ltda', documento: null }, { id: '2', tipo: 'cliente' as const, nome: 'Maria Silva', documento: '12345678909' }];
    expect(acharCadastro(lista, 'fornecedor', 'Posto Ipiranga', null)?.id).toBe('1');
    expect(acharCadastro(lista, 'cliente', 'Posto Ipiranga', null)).toBeUndefined();                      // tipo diferente
    expect(acharCadastro(lista, 'cliente', 'Outra Pessoa', '12345678909')?.id).toBe('2');                 // pelo documento
    expect(acharCadastro(lista, 'fornecedor', 'Posto', null)).toBeUndefined();                            // nome curto demais para "estar dentro"
  });
});
