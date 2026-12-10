import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { criarEmpresa } from '../src/lib/services/empresas';
import { criarUsuario } from '../src/lib/services/usuarios';
import { definirIaEmpresas } from '../src/lib/services/ia-acesso';
import { CAMPANHA_PADRAO, atenderInteresse, campanhaParaEmpresa, contarInteressesPendentes, lerCampanha, listarInteresses, pedirAtivacao, salvarCampanha } from '../src/lib/services/ia-campanha';
import type { Actor } from '../src/lib/errors';

let admin: Actor, uA: Actor, uB: Actor, empA: string, empB: string;
const nova = { ligada: true, titulo: 'Contvoo AI no seu painel', texto: 'Texto de teste.', itens: 'Vantagem 1\n\n  Vantagem 2  \n', nota: 'Aviso.', preco: 'R$ 99 por mês', botao: 'Quero ativar' };

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA;
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE ia_interesse, configuracoes, usuario_empresas, empresas, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  empA = await criarEmpresa(admin, { razaoSocial: 'Padaria Alfa Ltda', nomeFantasia: 'Alfa', cnpj: '11.222.333/0001-81' });
  empB = await criarEmpresa(admin, { razaoSocial: 'Oficina Beta Ltda', cnpj: '45.723.174/0001-10' });
  uA = { id: await criarUsuario(admin, { nome: 'Cliente A', email: 'a@a.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empA] }), papel: 'cliente' };
  uB = { id: await criarUsuario(admin, { nome: 'Cliente B', email: 'b@b.com', papel: 'cliente', senhaTemporaria: 'SenhaTemp#12345', empresaIds: [empB] }), papel: 'cliente' };
});
afterAll(() => getPool().end());

describe('campanha de venda do Contvoo AI', () => {
  it('começa desligada com um texto padrão; o escritório edita (itens por linha, linhas vazias somem) e fica na auditoria; cliente não edita', async () => {
    expect(await lerCampanha()).toEqual(CAMPANHA_PADRAO); expect(CAMPANHA_PADRAO.ligada).toBe(false);
    await expect(salvarCampanha(uA, nova)).rejects.toMatchObject({ code: 'proibido' });
    await salvarCampanha(admin, nova);
    expect(await lerCampanha()).toEqual({ ligada: true, titulo: 'Contvoo AI no seu painel', texto: 'Texto de teste.', itens: ['Vantagem 1', 'Vantagem 2'], nota: 'Aviso.', preco: 'R$ 99 por mês', botao: 'Quero ativar' });
    await expect(salvarCampanha(admin, { ...nova, titulo: 'ab' })).rejects.toThrow(/título/i);
    await expect(salvarCampanha(admin, { ...nova, itens: Array.from({ length: 7 }, (_, i) => `v${i}`) })).rejects.toThrow(/No máximo 6/);
    await expect(salvarCampanha(admin, { ...nova, texto: 'x'.repeat(301) })).rejects.toThrow(/muito longo/);
    await expect(salvarCampanha(admin, { ...nova, botao: '' })).rejects.toThrow();
    await salvarCampanha(admin, { ...nova, ligada: false });
    expect((await query(`SELECT acao, count(*)::int n FROM auditoria WHERE acao LIKE 'ia.campanha%' GROUP BY acao ORDER BY acao`)).rows).toEqual([{ acao: 'ia.campanha_desligar', n: 1 }, { acao: 'ia.campanha_ligar', n: 1 }]);
    // configuração estragada no banco: volta ao padrão sem quebrar
    await query(`UPDATE configuracoes SET valor='{não é json' WHERE chave='ia_campanha'`); expect(await lerCampanha()).toEqual(CAMPANHA_PADRAO);
  });

  it('só aparece para o cliente de empresa SEM o módulo, com a campanha ligada e a chave do Claude no ar; nunca para o escritório, nem para empresa com o módulo, nem de outra empresa', async () => {
    expect(await campanhaParaEmpresa(uA, empA)).toBeNull();                                  // campanha desligada
    await salvarCampanha(admin, nova);
    expect(await campanhaParaEmpresa(uA, empA)).toMatchObject({ titulo: 'Contvoo AI no seu painel', itens: ['Vantagem 1', 'Vantagem 2'], preco: 'R$ 99 por mês', jaPediu: false });
    expect(await campanhaParaEmpresa(admin, empA)).toBeNull();                               // escritório não vê
    expect(await campanhaParaEmpresa(uA, empB)).toBeNull();                                  // empresa de outro cliente
    expect(await campanhaParaEmpresa(uA, 'não-é-um-uuid')).toBeNull();
    delete process.env.ANTHROPIC_API_KEY; expect(await campanhaParaEmpresa(uA, empA)).toBeNull(); // sem chave não dá para entregar o produto: não vende
    process.env.ANTHROPIC_API_KEY = 'sk-ant-teste';
    await definirIaEmpresas(admin, [empA], true); expect(await campanhaParaEmpresa(uA, empA)).toBeNull(); // já tem o módulo
    expect(await campanhaParaEmpresa(uB, empB)).not.toBeNull();                               // a outra empresa continua vendo
    await definirIaEmpresas(admin, [empA], false); expect(await campanhaParaEmpresa(uA, empA)).not.toBeNull(); // desativou: volta a ver
  });

  it('"Quero ativar": registra um pedido por empresa (repetir não duplica), só cliente da empresa, e a campanha passa a mostrar "pedido enviado"', async () => {
    await salvarCampanha(admin, nova);
    expect(await pedirAtivacao(uA, empA, 'painel')).toEqual({ novo: true });
    expect(await pedirAtivacao(uA, empA, 'robo')).toEqual({ novo: false });
    expect((await campanhaParaEmpresa(uA, empA))!.jaPediu).toBe(true); expect((await campanhaParaEmpresa(uB, empB))!.jaPediu).toBe(false);
    await expect(pedirAtivacao(uA, empB, 'painel')).rejects.toMatchObject({ code: 'nao_encontrado' });
    await expect(pedirAtivacao(admin, empA, 'painel')).rejects.toMatchObject({ code: 'proibido' });
    await expect(pedirAtivacao(uA, empA, 'xyz' as never)).rejects.toThrow();
    expect((await query(`SELECT count(*)::int n FROM auditoria WHERE acao='ia.interesse'`)).rows[0].n).toBe(1);
    await definirIaEmpresas(admin, [empB], true); await expect(pedirAtivacao(uB, empB, 'painel')).rejects.toThrow(/já está ativo/);
  });

  it('o escritório vê os pedidos pendentes; ativar a empresa ou "já atendi" encerra o pedido; depois a empresa pode pedir de novo', async () => {
    await pedirAtivacao(uA, empA, 'conciliacao'); await pedirAtivacao(uB, empB, 'robo');
    expect(await contarInteressesPendentes()).toBe(2);
    const l = await listarInteresses(admin);
    expect(l.map((p) => [p.empresa, p.usuario, p.email, p.origem])).toEqual([['Alfa', 'Cliente A', 'a@a.com', 'conciliacao'], ['Oficina Beta Ltda', 'Cliente B', 'b@b.com', 'robo']]);
    await expect(listarInteresses(uA)).rejects.toMatchObject({ code: 'proibido' });
    await definirIaEmpresas(admin, [empA], true);                       // ativar atende o pedido
    expect((await listarInteresses(admin)).map((p) => p.empresa)).toEqual(['Oficina Beta Ltda']);
    await expect(atenderInteresse(uA, l[1].id)).rejects.toMatchObject({ code: 'proibido' });
    await atenderInteresse(admin, l[1].id);
    await expect(atenderInteresse(admin, l[1].id)).rejects.toThrow(/já atendido/);
    expect(await contarInteressesPendentes()).toBe(0);
    expect(await pedirAtivacao(uB, empB, 'painel')).toEqual({ novo: true }); // atendido e sem ativar: pode pedir de novo
  });
});
