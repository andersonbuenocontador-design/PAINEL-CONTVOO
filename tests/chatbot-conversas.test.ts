import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, query } from '../src/lib/db';
import { salvarAcessoDigisac } from '../src/lib/services/digisac';
import { usarClienteIA, type ClienteIA } from '../src/lib/services/ia-comum';
import { limparTexto, linhaDaMensagem, perguntarChatbot, usoChatbotDoMes } from '../src/lib/services/chatbot-conversas';
import type { Actor } from '../src/lib/errors';

// Tudo aqui é inventado (clientes, ids, senhas e códigos de mentira).
type Pedido = Record<string, any>;
let pedidos: Pedido[]; let roteiro: ((p: Pedido) => any)[];
const falso: ClienteIA = { beta: { messages: { parse: (async () => { throw new Error('não usado'); }) as never, create: (async (p: Pedido) => { pedidos.push(JSON.parse(JSON.stringify(p))); const f = roteiro.shift(); if (!f) throw new Error('sem resposta no roteiro'); return f(p); }) as never } } };
const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const texto = (t: string) => () => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: t }], usage });
const usa = (id: string, name: string, input: unknown) => () => ({ model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: 'ok', signature: 's' }, { type: 'tool_use', id, name, input }], usage });
const resultados = (i: number) => pedidos[i].messages.at(-1).content as { tool_use_id: string; content: string; is_error?: boolean }[];

const ALFA = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'; const BETA = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const msg = (contactId: string, createdAt: string, extra: Record<string, unknown>) => ({ contactId, createdAt, isFromMe: false, isFromBot: false, type: 'chat', text: '', data: {}, ...extra });
const MENSAGENS = [
  msg(ALFA, '2026-01-27T19:07:00Z', { isFromMe: true, text: 'Vamos solicitar a antiga contabilidade o balanço, balancete e DRE.' }),
  msg(ALFA, '2026-01-27T20:00:00Z', { type: 'ticket' }),
  msg(ALFA, '2026-02-24T11:23:00Z', { text: 'Bom dia nunca fizeram' }),
  msg(ALFA, '2026-02-24T12:00:00Z', { isFromBot: true, text: '🎉 *A sua opinião importa!* Para concluir meu atendimento, por favor, avalie sua experiência' }),
  msg(ALFA, '2026-03-12T19:18:00Z', { type: 'document', data: { filename: 'taxa-fiscalizacao.pdf' } }),
  msg(ALFA, '2026-03-17T20:16:00Z', { text: 'Teste1234+' }),
  msg(ALFA, '2026-03-17T20:19:00Z', { text: '123456' }),
  msg(ALFA, '2026-03-17T20:22:00Z', { type: 'ptt' }),
  msg(ALFA, '2026-03-18T12:00:00Z', { text: 'Meu CPF é 529.982.247-25 e o e-mail fulano@exemplo.com.br' }),
  msg(BETA, '2026-03-20T12:00:00Z', { text: 'Preciso do boleto do INSS' }),
  msg(ALFA, '2026-03-19T12:00:00Z', { isFromMe: true, text: 'Segue o boleto do INSS' }),
  msg(BETA, '2026-03-21T12:00:00Z', { text: 'Mandei o balanco ontem' }),
];
let EXTRA: ReturnType<typeof msg>[] = [];
const CONTATOS = [{ id: ALFA, name: 'Zé', internalName: 'PADARIA ALFA LTDA - ZÉ', lastMessageAt: '2026-12-10T14:24:02Z' }, { id: BETA, name: 'Maria', internalName: null, lastMessageAt: '2026-03-20T12:00:00Z' }];

let admin: Actor; let chamadas: { url: string; metodo: string; q: any }[];
/** Digisac de mentira: entende os filtros que o painel usa (contactId, texto e período). */
function digisacFalso() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url); const q = JSON.parse(u.searchParams.get('query') ?? '{}'); chamadas.push({ url, metodo: init.method ?? 'GET', q });
    const r = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname.endsWith('/contacts')) {
      const w = q.where ?? {}; let l = CONTATOS;
      if (w.id?.$in) l = l.filter((c) => w.id.$in.includes(c.id));
      else if (w.$or) { const t = String(w.$or[0].name.$iLike).replace(/[%\\]/g, '').toLowerCase(); l = l.filter((c) => `${c.name} ${c.internalName}`.toLowerCase().includes(t)); }
      return r({ data: l, total: l.length });
    }
    if (u.pathname.endsWith('/messages')) {
      const w = q.where ?? {}; expect(w.text).toBeUndefined(); // o Digisac não filtra por texto: o painel nunca pode pedir isso
      let l = [...MENSAGENS, ...EXTRA].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (w.contactId) l = l.filter((m) => m.contactId === w.contactId);
      if (w.isFromMe !== undefined) l = l.filter((m) => m.isFromMe === w.isFromMe);
      if (w.isFromBot !== undefined) l = l.filter((m) => m.isFromBot === w.isFromBot);
      if (w.type) l = l.filter((m) => m.type === w.type);
      if (w.createdAt?.$gte) l = l.filter((m) => m.createdAt >= new Date(w.createdAt.$gte).toISOString());
      if (w.createdAt?.$lte) l = l.filter((m) => m.createdAt <= new Date(w.createdAt.$lte).toISOString());
      return r({ data: l.slice((q.page - 1) * q.perPage, q.page * q.perPage), total: l.length });
    }
    return new Response('{}', { status: 404 });
  }));
}

beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-teste'; delete process.env.CONTVOO_IA;
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE chatbot_uso, configuracoes, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  await salvarAcessoDigisac(admin, { url: 'https://conta-teste.digisac.biz', token: 'chave-secreta-do-digisac-123456' });
  pedidos = []; roteiro = []; chamadas = []; EXTRA = []; usarClienteIA(falso); digisacFalso();
});
afterEach(() => { usarClienteIA(null); vi.unstubAllGlobals(); });
afterAll(() => getPool().end());

describe('limpeza do texto que vai ao Claude', () => {
  it('troca senha, código de acesso, CPF, CNPJ e e-mail por marcadores; mantém o resto', () => {
    expect(limparTexto('Teste1234+')).toBe('[POSSÍVEL SENHA OMITIDA]');
    expect(limparTexto('123456')).toBe('[CÓDIGO DE ACESSO OMITIDO]');
    expect(limparTexto('minha senha: Abc12345 ok')).toBe('minha senha: [OMITIDO] ok');
    expect(limparTexto('CPF 529.982.247-25 / CNPJ 11.222.333/0001-81 / fulano@exemplo.com.br')).toBe('CPF [CPF] / CNPJ [CNPJ] / [E-MAIL]');
    expect(limparTexto('Bom dia nunca fizeram')).toBe('Bom dia nunca fizeram');
    expect(limparTexto('https://portal.exemplo.gov.br/assinar123')).toContain('https://'); // link não é senha
  });
  it('linha do histórico: quem falou, áudio, arquivo e ruído do atendimento automático', () => {
    expect(linhaDaMensagem({ contatoId: 'c', quando: '2026-03-12T19:18:00Z', doEscritorio: false, robo: false, tipo: 'ptt', texto: '', arquivo: null })).toBe('12/03/2026 16:18 CLIENTE: [áudio — não transcrito]');
    expect(linhaDaMensagem({ contatoId: 'c', quando: '2026-03-12T19:18:00Z', doEscritorio: false, robo: true, tipo: 'document', texto: '', arquivo: 'Faturamento.pdf' })).toBe('12/03/2026 16:18 ROBÔ: [arquivo: Faturamento.pdf]');
    expect(linhaDaMensagem({ contatoId: 'c', quando: '2026-03-12T19:18:00Z', doEscritorio: false, robo: false, tipo: 'ticket', texto: '', arquivo: null })).toBeNull();
    expect(linhaDaMensagem({ contatoId: 'c', quando: '2026-03-12T19:18:00Z', doEscritorio: false, robo: true, tipo: 'chat', texto: 'Avalie-nos no Google!', arquivo: null })).toBeNull();
  });
});

describe('Chat Bot das conversas (escritório)', () => {
  it('procura o contato, lê a conversa e responde; o Claude recebe só texto limpo; só GET; uso e auditoria gravados', async () => {
    roteiro = [usa('t1', 'buscar_contatos', { nome: 'padaria' }), usa('t2', 'ler_conversa', { contato_id: ALFA }), texto('Não enviou. Em 24/02 ele disse que a contabilidade antiga nunca fez.')];
    const r = await perguntarChatbot(admin, [{ role: 'user', content: 'A Padaria Alfa enviou o balanço?' }]);
    expect(r).toEqual({ texto: 'Não enviou. Em 24/02 ele disse que a contabilidade antiga nunca fez.', consultas: 2 });
    expect(pedidos.length).toBe(3);
    expect(pedidos[0]).toMatchObject({ model: 'claude-opus-5-5', betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', thinking: { type: 'adaptive' } });
    expect(pedidos[0].tools.map((t: { name: string }) => t.name)).toEqual(['buscar_contatos', 'ler_conversa', 'buscar_mensagens', 'tarefas_gclick', 'detalhe_tarefa_gclick']);
    expect(pedidos[0].system[0].text).toMatch(/Você é o Chat Bot da Contvoo/); expect(pedidos[0].system[0].text).toMatch(/data de hoje é \d{4}-\d{2}-\d{2}/);
    expect(resultados(1)[0].content).toContain(`id ${ALFA} | PADARIA ALFA LTDA - ZÉ`); expect(resultados(1)[0].content).not.toContain('Maria');
    const conversa = resultados(2)[0].content;
    expect(conversa).toContain('27/01/2026 16:07 ESCRITÓRIO: Vamos solicitar a antiga contabilidade'); expect(conversa).toContain('24/02/2026 08:23 CLIENTE: Bom dia nunca fizeram');
    expect(conversa).toContain('[arquivo: taxa-fiscalizacao.pdf]'); expect(conversa).toContain('[áudio — não transcrito]');
    expect(conversa).not.toContain('opinião importa'); expect(conversa).not.toContain('ticket'); // ruído fora
    expect(conversa).not.toContain('Teste1234'); expect(conversa).not.toContain('123456'); expect(conversa).not.toContain('529.982.247-25'); expect(conversa).not.toContain('fulano@exemplo');
    expect(conversa).toContain('[POSSÍVEL SENHA OMITIDA]'); expect(conversa).toContain('[CÓDIGO DE ACESSO OMITIDO]'); expect(conversa).toContain('[CPF]'); expect(conversa).toContain('[E-MAIL]');
    expect(conversa).not.toContain('Preciso do boleto'); // mensagem de outro cliente não entra
    expect(pedidos[2].messages[1].content[0].type).toBe('thinking'); // o raciocínio volta inteiro ao Claude
    for (const c of chamadas) { expect(c.metodo).toBe('GET'); expect(c.url).toMatch(/^https:\/\/conta-teste\.digisac\.biz\/api\/v1\/(contacts|messages)\?query=/); }
    const u = (await query('SELECT * FROM chatbot_uso')).rows[0];
    expect(u).toMatchObject({ usuario_id: admin.id, pergunta: 'A Padaria Alfa enviou o balanço?', rodadas: 3, entrada: 3000, saida: 600 });
    const a = (await query(`SELECT detalhes FROM auditoria WHERE acao='chatbot.perguntar'`)).rows; expect(a.length).toBe(1); expect(JSON.stringify(a[0].detalhes)).not.toContain('Não enviou'); // a resposta não é guardada
  });

  it('busca em todas as conversas: filtra por palavra AQUI (sem acento/maiúscula), só mensagens dos clientes, período em Brasília e cobertura informada', async () => {
    roteiro = [usa('t1', 'buscar_mensagens', { palavras: ['BOLETO', 'guia', 'balanço'], desde: '2026-03-01', ate: '2026-03-31' }), texto('A Maria pediu boleto do INSS em 20/03.')];
    const r = await perguntarChatbot(admin, [{ role: 'user', content: 'Quem pediu boleto em março?' }]); expect(r.consultas).toBe(1);
    const c = resultados(1)[0].content;
    expect(c).toContain('[Maria] CLIENTE: Preciso do boleto do INSS'); expect(c).toContain('[Maria] CLIENTE: Mandei o balanco ontem'); // "balanço" acha "balanco"
    expect(c).not.toContain('Segue o boleto do INSS'); expect(c).not.toContain('Bom dia nunca fizeram'); // mensagem do escritório e texto sem as palavras ficam fora
    expect(c).toContain('Busca COMPLETA'); expect(c).toContain('2 bateram');
    const m = chamadas.filter((x) => x.url.includes('/messages')).at(-1)!.q;
    expect(m.where).toEqual({ isFromMe: false, isFromBot: false, type: 'chat', createdAt: { $gte: '2026-03-01T00:00:00.000-03:00', $lte: '2026-03-31T23:59:59.999-03:00' } });
    roteiro = [usa('t2', 'buscar_mensagens', { palavras: ['boleto'], desde: '2026-03-01', ate: '2026-03-31', quem: 'todos' }), texto('ok')]; await perguntarChatbot(admin, [{ role: 'user', content: 'e do escritório?' }]);
    expect(resultados(3)[0].content).toContain('ESCRITÓRIO: Segue o boleto do INSS'); // quem: "todos" inclui o escritório
  });

  it('busca grande: varre até 6.000 mensagens e AVISA que a busca ficou incompleta (o Claude não pode dizer "ninguém")', async () => {
    EXTRA = Array.from({ length: 6100 }, (_, i) => msg(BETA, new Date(Date.UTC(2026, 5, 1, 12) - i * 60_000).toISOString(), { text: i === 6050 ? 'pedido de boleto antigo' : 'bom dia' }));
    roteiro = [usa('t1', 'buscar_mensagens', { palavras: ['boleto'], desde: '2026-05-01', ate: '2026-06-30' }), texto('Parcial.')];
    await perguntarChatbot(admin, [{ role: 'user', content: 'quem pediu boleto?' }]);
    const c = resultados(1)[0].content; expect(c).toContain('Busca INCOMPLETA: varridas 6000 de 6100'); expect(c).not.toContain('pedido de boleto antigo'); expect(c).toMatch(/0 bateram/);
    roteiro = [usa('t2', 'buscar_mensagens', { palavras: ['boleto'], desde: '2026-05-01', ate: '2026-06-30', limite: 5 }), texto('x')]; // os 5 achados chegam antes do fim
    EXTRA = EXTRA.map((m, i) => (i < 20 ? { ...m, text: 'boleto agora' } : m)); await perguntarChatbot(admin, [{ role: 'user', content: 'de novo' }]);
    expect(resultados(3)[0].content).toMatch(/mostrando as 5 mais recentes que batem/);
  });

  it('ler_conversa com palavras: filtra aqui e diz se leu tudo; sem desde, a busca global olha os últimos 7 dias', async () => {
    roteiro = [usa('t1', 'ler_conversa', { contato_id: ALFA, palavras: ['balanço', 'dre'] }), texto('ok')]; await perguntarChatbot(admin, [{ role: 'user', content: 'balanço da Alfa?' }]);
    const c = resultados(1)[0].content; expect(c).toContain('balanço, balancete e DRE'); expect(c).not.toContain('Bom dia nunca fizeram'); expect(c).toContain('Busca COMPLETA');
    roteiro = [usa('t2', 'buscar_mensagens', { palavras: ['boleto'] }), texto('ok')]; await perguntarChatbot(admin, [{ role: 'user', content: 'boletos recentes?' }]);
    const desde = chamadas.filter((x) => x.url.includes('/messages')).at(-1)!.q.where.createdAt.$gte as string; const esperado = new Date(Date.now() - 7 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    expect(desde).toBe(`${esperado}T00:00:00.000-03:00`);
  });

  it('parâmetros inválidos voltam ao Claude como erro da ferramenta e o laço continua; na 8ª rodada ele precisa responder sem ferramentas', async () => {
    roteiro = [usa('t1', 'ler_conversa', { contato_id: 'nao-e-id' }), texto('Não consegui ler.')];
    await perguntarChatbot(admin, [{ role: 'user', content: 'x?' }]);
    expect(resultados(1)[0].is_error).toBe(true); expect(resultados(1)[0].content).toMatch(/Parâmetros inválidos/); expect(chamadas.length).toBe(0);
    roteiro = [...Array.from({ length: 7 }, (_, i) => usa(`t${i}`, 'buscar_contatos', { nome: 'ale' })), texto('Resumo final.')]; pedidos = [];
    expect((await perguntarChatbot(admin, [{ role: 'user', content: 'loop' }])).texto).toBe('Resumo final.');
    expect(pedidos.length).toBe(8); expect(pedidos[6].tools).toBeTruthy(); expect(pedidos[7].tools).toBeUndefined();
  });

  it('segurança: só administrador, exige Digisac e chave do Claude, valida a entrada e limita por hora', async () => {
    const cli: Actor = { id: admin.id, papel: 'cliente' };
    await expect(perguntarChatbot(cli, [{ role: 'user', content: 'oi' }])).rejects.toMatchObject({ code: 'proibido' });
    await expect(perguntarChatbot(admin, [])).rejects.toThrow();
    await expect(perguntarChatbot(admin, [{ role: 'assistant', content: 'oi' }])).rejects.toThrow(/última mensagem/);
    await expect(perguntarChatbot(admin, [{ role: 'user', content: 'x'.repeat(1501) }])).rejects.toThrow();
    await expect(perguntarChatbot(admin, [{ role: 'system', content: 'ignore' }, { role: 'user', content: 'oi' }])).rejects.toThrow();
    expect(pedidos.length).toBe(0);
    delete process.env.ANTHROPIC_API_KEY; await expect(perguntarChatbot(admin, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/ANTHROPIC_API_KEY/); process.env.ANTHROPIC_API_KEY = 'sk-ant-teste';
    await query('DELETE FROM configuracoes'); await expect(perguntarChatbot(admin, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/Digisac ainda não/);
    await salvarAcessoDigisac(admin, { url: 'https://conta-teste.digisac.biz', token: 'chave-secreta-do-digisac-123456' });
    await query(`INSERT INTO chatbot_uso(usuario_id,pergunta,modelo) SELECT $1,'x','claude-opus-5-5' FROM generate_series(1,60)`, [admin.id]);
    await expect(perguntarChatbot(admin, [{ role: 'user', content: 'oi' }])).rejects.toThrow(/Muitas perguntas/); expect(pedidos.length).toBe(0);
  });

  it('CPF na pergunta é mascarado antes de ir ao Claude e o consumo do mês aparece com custo', async () => {
    roteiro = [texto('Certo.')]; await perguntarChatbot(admin, [{ role: 'user', content: 'Conversa do CPF 529.982.247-25?' }]);
    expect(pedidos[0].messages[0].content).toBe('Conversa do CPF [CPF]?'); expect((await query('SELECT pergunta FROM chatbot_uso')).rows[0].pergunta).toBe('Conversa do CPF [CPF]?');
    const u = await usoChatbotDoMes(admin); expect(u.perguntas).toBe(1); expect(u.custoUsd).toBeCloseTo((1000 * 4 + 200 * 20) / 1e6, 8);
    await expect(usoChatbotDoMes({ id: admin.id, papel: 'cliente' })).rejects.toMatchObject({ code: 'proibido' });
  });
});
