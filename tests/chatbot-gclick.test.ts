import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { limparMemoriaGclick } from '../src/lib/services/gclick';
import { buscarTarefasGclick, detalharTarefaGclick } from '../src/lib/services/gclick-leitura';
import { usarClienteIA, type ClienteIA } from '../src/lib/services/ia-comum';
import { perguntarChatbot } from '../src/lib/services/chatbot-conversas';
import type { Actor } from '../src/lib/errors';

// Tudo inventado: clientes, CNPJs e tarefas de mentira.
const resp = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status });
const CLIENTES = [
  { id: 1, nome: 'PADARIA ALFA LTDA', apelido: 'Padaria Alfa', inscricao: '11222333000181', emails: [], telefones: [] },
  { id: 2, nome: 'ALFA CONSTRUTORA LTDA', apelido: 'Alfa Obras', inscricao: '45723174000110', emails: [], telefones: [] },
  { id: 3, nome: 'OFICINA BETA LTDA', apelido: 'Beta', inscricao: '11444777000161', emails: [], telefones: [] },
];
const t = (id: string, clienteId: number, nome: string, status: string, comp: string, venc: string | null, extra: Record<string, unknown> = {}) =>
  ({ id, nome, status, clienteId, clienteInscricao: CLIENTES.find((c) => c.id === clienteId)!.inscricao, dataCompetencia: `${comp}-01`, dataVencimento: venc, dataConclusao: null, obrigacao: { nome, departamento: { nome: 'Contábil' } }, ...extra });
let TAREFAS: ReturnType<typeof t>[]; let SOLIC: ReturnType<typeof t>[]; let chamadas: { url: string; metodo: string }[]; let respSemPermissao = false;

function gclickFalso() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const u = new URL(url); chamadas.push({ url, metodo: init.method ?? 'GET' });
    if (u.pathname === '/oauth/token') return resp(200, { access_token: 'tok', expires_in: 3600 });
    if (u.pathname === '/clientes') return resp(200, { content: CLIENTES, last: true, totalElements: CLIENTES.length });
    if (u.pathname === '/tarefas') {
      const q = u.searchParams; let l = q.get('categoria') === 'Solicitacao' ? SOLIC : TAREFAS;
      if (q.get('dataCompetenciaInicio')) l = l.filter((x) => `${x.dataCompetencia}` >= q.get('dataCompetenciaInicio')!);
      if (q.get('dataCompetenciaFim')) l = l.filter((x) => `${x.dataCompetencia}` <= q.get('dataCompetenciaFim')!);
      if (q.get('nome')) l = l.filter((x) => x.nome.toLowerCase().includes(q.get('nome')!.toLowerCase())); // parcial, como o G-Click
      const size = Number(q.get('size')), page = Number(q.get('page'));
      return resp(200, { content: l.slice(page * size, (page + 1) * size), last: (page + 1) * size >= l.length, totalElements: l.length });
    }
    const m = u.pathname.match(/^\/tarefas\/([\d.]+)\/(atividades|responsaveis)$/);
    if (m && m[2] === 'atividades') return resp(200, [
      { id: 'a2', nome: 'Enviar para o cliente', ordem: 2, tipo: 'AUTO', respondida: false },
      { id: 'a1', nome: 'Solicitação de Documentos Contábeis', ordem: 1, tipo: 'CHECK', respondida: true, respondidaPor: 'Ana', respondidaEm: '2026-12-02 09:30', arquivos: [{ nome: 'planilha-despesas.xlsx', url: 'https://storage.exemplo/segredo123' }], resposta: { nome: 'Enviado por e-mail' } },
    ]);
    if (m && m[2] === 'responsaveis') return respSemPermissao ? resp(403, {}) : resp(200, [{ usuario: { nome: 'Luciane Teste' } }, { nome: 'Carlos Teste' }]);
    return resp(404, {});
  }));
}

let admin: Actor; type Pedido = Record<string, any>; let pedidos: Pedido[]; let roteiro: ((p: Pedido) => any)[];
const falso: ClienteIA = { beta: { messages: { parse: (async () => { throw new Error('não usado'); }) as never, create: (async (p: Pedido) => { pedidos.push(JSON.parse(JSON.stringify(p))); const f = roteiro.shift(); if (!f) throw new Error('sem resposta'); return f(p); }) as never } } };
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const texto = (x: string) => () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: x }], usage });
const usa = (id: string, name: string, input: unknown) => () => ({ model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }], usage });
const resultados = (i: number) => pedidos[i].messages.at(-1).content as { content: string; is_error?: boolean }[];

beforeEach(async () => {
  process.env.GCLICK_CLIENT_ID = 'id-teste'; process.env.GCLICK_CLIENT_SECRET = 'segredo-teste'; process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA;
  limparMemoriaGclick(); respSemPermissao = false; chamadas = []; pedidos = []; roteiro = [];
  TAREFAS = [
    t('4.1', 1, 'Fechamento Contábil', 'C', '2026-10', '2026-11-10', { dataConclusao: '2026-11-09' }),
    t('4.2', 1, 'Fechamento Contábil', 'A', '2026-11', '2026-12-10'),
    t('4.3', 2, 'Fechamento Contábil', 'S', '2026-11', '2026-12-20'),
    t('4.4', 3, 'Fechamento Contábil', 'A', '2026-11', '2026-12-05'),
    t('4.5', 1, 'Solicitação de Documentos Contábeis', 'A', '2026-11', '2026-12-12'),
    t('4.6', 2, 'Folha de Pagamento', 'D', '2026-11', '2026-12-08'),
  ];
  SOLIC = [t('5.1', 1, 'Abertura de filial', 'S', '2026-11', null)];
  for (const x of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${x}`);
  await query('TRUNCATE chatbot_uso, configuracoes, usuarios, auditoria CASCADE');
  for (const x of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${x}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  usarClienteIA(falso); gclickFalso();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-15T15:00:00Z')); // "hoje" fixo
});
afterEach(() => { vi.useRealTimers(); usarClienteIA(null); vi.unstubAllGlobals(); delete process.env.GCLICK_CLIENT_ID; delete process.env.GCLICK_CLIENT_SECRET; });
afterAll(() => getPool().end());

describe('tarefas do G-Click (só leitura)', () => {
  it('acha as empresas do grupo pelo nome, mostra situação em português, ordena por vencimento e conta as vencidas; nunca mostra CNPJ', async () => {
    const r = await buscarTarefasGclick({ cliente: 'alfa', competenciaDesde: '2026-10-01', competenciaAte: '2026-11-30' });
    expect(r.cabecalho).toContain('Padaria Alfa; Alfa Obras'); expect(r.cabecalho).toContain('5 tarefa(s) encontradas'); expect(r.cabecalho).toContain('2 aberta, 1 aguardando, 1 concluída, 1 dispensada'.split(', ')[0]); expect(r.cabecalho).toContain('Varridas todas as');
    expect(r.cabecalho).toContain('2 aberta(s) com vencimento já passado (hoje é 15/12/2026)');
    expect(r.linhas[0]).toBe('- [tarefa 4.1] Padaria Alfa | Fechamento Contábil | Concluída | competência 01/10/2026 | vencimento 10/11/2026 | concluída em 09/11/2026 | Contábil');
    expect(r.linhas.map((l) => l.match(/tarefa ([\d.]+)/)![1])).toEqual(['4.1', '4.6', '4.2', '4.5', '4.3']); // por vencimento
    expect(r.linhas.join('\n')).toContain('Dispensada'); expect(r.linhas.join('\n')).toContain('Aguardando');
    expect(JSON.stringify(r)).not.toMatch(/11222333000181|45723174000110/); expect(r.linhas.join('')).not.toContain('Beta');
    for (const c of chamadas) expect(['GET', 'POST']).toContain(c.metodo); expect(chamadas.filter((c) => c.metodo === 'POST').map((c) => new URL(c.url).pathname)).toEqual(['/oauth/token']); // o único POST é o login
  });

  it('filtros: situação, nome da tarefa (parcial, sem acento), vencimento e solicitações; busca por CNPJ', async () => {
    let r = await buscarTarefasGclick({ cliente: 'Padaria', situacao: 'abertas', competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30' });
    expect(r.linhas.length).toBe(2); expect(r.linhas.join('\n')).not.toContain('Concluída');
    r = await buscarTarefasGclick({ tarefa: 'solicitacao de documentos', competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30' });
    expect(r.linhas.length).toBe(1); expect(r.linhas[0]).toContain('4.5');
    r = await buscarTarefasGclick({ vencimentoDesde: '2026-12-06', vencimentoAte: '2026-12-12', competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30' });
    expect(r.linhas.map((l) => l.match(/tarefa ([\d.]+)/)![1])).toEqual(['4.6', '4.2', '4.5']);
    r = await buscarTarefasGclick({ categoria: 'Solicitacao', cliente: '1122233', competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30' }); expect(r.linhas.length).toBe(0); // menos de 8 dígitos não acha
    r = await buscarTarefasGclick({ categoria: 'Solicitacao', cliente: '11222333000181', competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30' });
    expect(r.linhas[0]).toContain('Solicitada (aguardando autorização)'); expect(r.cabecalho).toContain('solicitações');
    r = await buscarTarefasGclick({ cliente: 'empresa que não existe' }); expect(r.cabecalho).toMatch(/Nenhum cliente do G-Click/);
  });

  it('sem período: janela padrão dita no cabeçalho; só a API de tarefas é chamada com a competência pedida', async () => {
    const r = await buscarTarefasGclick({ cliente: 'beta' }); expect(r.cabecalho).toContain('sem período informado: competências dos últimos 12 meses');
    const q = new URL(chamadas.find((c) => c.url.includes('/tarefas?'))!.url).searchParams; expect(q.get('categoria')).toBe('Obrigacao'); expect(q.get('size')).toBe('1000'); expect(q.get('dataCompetenciaInicio')).toMatch(/^\d{4}-\d{2}-01$/);
    chamadas = []; const g = await buscarTarefasGclick({}); expect(g.cabecalho).toContain('só a competência deste mês');
  });

  it('varredura grande: avisa BUSCA INCOMPLETA em vez de fingir que olhou tudo', async () => {
    TAREFAS = Array.from({ length: 16_000 }, (_, i) => t(`9.${i}`, 3, 'Tarefa em massa', 'A', '2026-11', '2026-12-30'));
    const r = await buscarTarefasGclick({ competenciaDesde: '2026-11-01', competenciaAte: '2026-11-30', limite: 5 });
    expect(r.cabecalho).toContain('BUSCA INCOMPLETA: varridas 15000 de 16000'); expect(r.linhas.length).toBe(5); expect(r.cabecalho).toContain('mostrando as 5');
  });

  it('detalhe da tarefa: checklist em ordem, quem respondeu e quando, nomes dos arquivos (sem links) e responsáveis; tolera falta de permissão', async () => {
    const r = await detalharTarefaGclick('4.2');
    expect(r.cabecalho).toBe('G-CLICK — tarefa 4.2: 2 atividade(s), 1 respondida(s), 1 pendente(s). Responsáveis: Luciane Teste, Carlos Teste. Dados do G-Click (somente leitura).');
    expect(r.linhas).toEqual(['1. Solicitação de Documentos Contábeis [CHECK] — respondida por Ana em 2026-12-02 09:30: "Enviado por e-mail" | arquivos: planilha-despesas.xlsx', '2. Enviar para o cliente [AUTO] — PENDENTE']);
    expect(JSON.stringify(r)).not.toContain('segredo123'); // link de arquivo não sai
    respSemPermissao = true; expect((await detalharTarefaGclick('4.2')).cabecalho).toContain('não informados pela API');
    await expect(detalharTarefaGclick('abc')).rejects.toThrow(/inválido/);
  });
});

describe('Chat Bot usa o G-Click', () => {
  it('funciona só com o G-Click ligado (sem Digisac): o Claude pede as tarefas, vê o detalhe e responde; Digisac devolve aviso de que não está configurado', async () => {
    roteiro = [usa('t1', 'tarefas_gclick', { cliente: 'padaria', situacao: 'abertas', competencia_desde: '2026-11-01', competencia_ate: '2026-11-30' }), usa('t2', 'detalhe_tarefa_gclick', { tarefa_id: '4.2' }),
      usa('t3', 'buscar_contatos', { nome: 'padaria' }), texto('A Padaria tem 2 tarefas abertas; o fechamento 4.2 está pendente de envio.')];
    const r = await perguntarChatbot(admin, [{ role: 'user', content: 'Como estão as tarefas da Padaria Alfa?' }]);
    expect(r).toEqual({ texto: 'A Padaria tem 2 tarefas abertas; o fechamento 4.2 está pendente de envio.', consultas: 3 });
    expect(pedidos[0].tools.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(['tarefas_gclick', 'detalhe_tarefa_gclick']));
    expect(pedidos[0].system[0].text).toMatch(/Tarefas do G-Click/); expect(pedidos[0].system[0].text).toMatch(/INCOMPLETA/);
    expect(resultados(1)[0].content).toContain('2 tarefa(s) encontradas'); expect(resultados(1)[0].content).toContain('[tarefa 4.2] Padaria Alfa | Fechamento Contábil | Aberta');
    expect(resultados(2)[0].content).toContain('1 pendente(s)');
    expect(resultados(3)[0].is_error).toBe(true); expect(resultados(3)[0].content).toMatch(/Digisac ainda não foi configurado/); // a ferramenta do Digisac explica o que falta
    for (const c of chamadas) expect(c.url).toMatch(/^https:\/\/api\.gclick\.com\.br\//); // nada além do G-Click
  });

  it('sem G-Click e sem Digisac: recusa com a explicação; parâmetros ruins voltam como erro da ferramenta', async () => {
    delete process.env.GCLICK_CLIENT_ID; limparMemoriaGclick();
    await expect(perguntarChatbot(admin, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/nem o G-Click/);
    process.env.GCLICK_CLIENT_ID = 'id-teste'; limparMemoriaGclick();
    roteiro = [usa('t1', 'tarefas_gclick', { competencia_desde: '01/11/2026' }), usa('t2', 'detalhe_tarefa_gclick', { tarefa_id: '../x' }), texto('ok')];
    await perguntarChatbot(admin, [{ role: 'user', content: 'tarefas' }]);
    expect(resultados(1)[0].is_error).toBe(true); expect(resultados(1)[0].content).toMatch(/AAAA-MM-DD/); expect(resultados(2)[0].is_error).toBe(true);
  });
});
